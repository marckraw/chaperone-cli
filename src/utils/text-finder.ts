/**
 * Finds which of many texts are in a content, reading it once however many there are (Aho-Corasick).
 * The answer has their places in `texts`.
 *
 * A state is how far into the texts the last characters have come, and `table` holds the next state
 * for every state and character: one row a state, one column a character that is in any text.
 */
export function createTextFinder(texts: readonly string[]): (content: string) => number[] {
  if (texts.length === 0) return () => [];

  let maxCode = 0;
  let totalLen = 0;
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i]!;
    totalLen += text.length;
    for (let j = 0; j < text.length; j++) {
      const code = text.charCodeAt(j);
      if (code > maxCode) maxCode = code;
    }
  }

  const asciiOnly = maxCode < 128;

  // Reuse `seen` across calls via a generation stamp instead of allocating a fresh typed array per file
  const seen = new Uint32Array(texts.length);
  let stamp = 0;

  if (asciiOnly) {
    // Direct stride-128 transition table: eliminates the columnOf[] lookup per character
    const width = 128;
    const table = new Int32Array((totalLen + 1) * width);
    const endsAt: number[][] = [[]];
    for (let which = 0; which < texts.length; which++) {
      const text = texts[which]!;
      let state = 0;
      for (let index = 0; index < text.length; index++) {
        const cell = state + text.charCodeAt(index);
        if (table[cell] === 0) {
          const added = endsAt.length * width;
          table[cell] = added;
          endsAt.push([]);
        }
        state = table[cell]!;
      }
      endsAt[state >>> 7]!.push(which);
    }

    const queue = [0];
    const fail = new Int32Array(endsAt.length);
    for (let q = 0; q < queue.length; q++) {
      const state = queue[q]!;
      const end = fail[state >>> 7]!;
      for (let column = 0; column < width; column++) {
        const next = table[state + column]!;
        const other = state === 0 ? 0 : table[end + column]!;
        if (next === 0) {
          table[state + column] = other;
        } else {
          queue.push(next);
          fail[next >>> 7] = other;
          const otherEnds = endsAt[other >>> 7]!;
          if (otherEnds.length > 0) endsAt[next >>> 7]!.push(...otherEnds);
        }
      }
    }

    const matchNextState: number[] = [];
    const singleItem: number[] = [];
    const matchItems: number[][] = [];
    const idByRow = new Int32Array(endsAt.length).fill(-1);
    for (let row = 0; row < endsAt.length; row++) {
      const items = endsAt[row]!;
      if (items.length === 0) continue;
      const id = matchNextState.length;
      idByRow[row] = id;
      matchNextState.push(row << 7);
      singleItem.push(items.length === 1 ? items[0]! : -1);
      matchItems.push(items);
    }
    const nextStateArr = Int32Array.from(matchNextState);
    const singleItemArr = Int32Array.from(singleItem);

    for (let cell = 0; cell < table.length; cell++) {
      const id = idByRow[table[cell]! >>> 7]!;
      if (id !== -1) table[cell] = ~id;
    }

    return (content) => {
      if (++stamp === 0xffffffff) {
        seen.fill(0);
        stamp = 1;
      }
      const mark = stamp;
      const found: number[] = [];
      const length = content.length;
      let state = 0;
      for (let index = 0; index < length; index++) {
        const code = content.charCodeAt(index);
        state = code < 128 ? table[state + code]! : 0;
        if (state >= 0) continue;
        const id = ~state;
        state = nextStateArr[id]!;
        const single = singleItemArr[id]!;
        if (single >= 0) {
          if (seen[single] !== mark) {
            seen[single] = mark;
            found.push(single);
          }
        } else {
          const items = matchItems[id]!;
          for (let i = 0; i < items.length; i++) {
            const which = items[i]!;
            if (seen[which] !== mark) {
              seen[which] = mark;
              found.push(which);
            }
          }
        }
      }
      return found;
    };
  }

  const columnOf = new Uint16Array(65536); // 0: a character that is in no text
  let width = 1;
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i]!;
    for (let j = 0; j < text.length; j++) {
      const code = text.charCodeAt(j);
      if (columnOf[code] === 0) columnOf[code] = width++;
    }
  }

  // A state is the place of its row in the table. First the texts themselves, as a tree from state 0.
  const table = new Int32Array((totalLen + 1) * width);
  const endsAt = new Map<number, number[]>([[0, []]]);
  for (let which = 0; which < texts.length; which++) {
    const text = texts[which]!;
    let state = 0;
    for (let index = 0; index < text.length; index++) {
      const cell = state + columnOf[text.charCodeAt(index)]!;
      if (table[cell] === 0) {
        const added = endsAt.size * width;
        table[cell] = added;
        endsAt.set(added, []);
      }
      state = table[cell]!;
    }
    endsAt.get(state)!.push(which);
  }

  // Then, where a text goes no further: on with the longest end of it that another text starts with.
  // Nearest states first, so that such an end, which is shorter, has its row filled in already.
  const shorter = new Map<number, number>([[0, 0]]);
  for (const [state, end] of shorter) {
    for (let column = 1; column < width; column++) {
      const next = table[state + column]!;
      const other = state === 0 ? 0 : table[end + column]!;
      if (next === 0) {
        table[state + column] = other;
      } else {
        shorter.set(next, other);
        const otherEnds = endsAt.get(other)!;
        if (otherEnds.length > 0) endsAt.get(next)!.push(...otherEnds);
      }
    }
  }

  const matchIdOf = new Map<number, number>();
  const matchNextState: number[] = [];
  const matchItems: number[][] = [];
  for (const [state, items] of endsAt) {
    if (items.length === 0) continue;
    const id = matchNextState.length;
    matchIdOf.set(state, id);
    matchNextState.push(state);
    matchItems.push(items);
  }
  const nextStateArr = Int32Array.from(matchNextState);

  for (let cell = 0; cell < table.length; cell++) {
    const id = matchIdOf.get(table[cell]!);
    if (id !== undefined) table[cell] = ~id;
  }

  return (content) => {
    if (++stamp === 0xffffffff) {
      seen.fill(0);
      stamp = 1;
    }
    const mark = stamp;
    const found: number[] = [];
    const length = content.length;
    let state = 0;
    for (let index = 0; index < length; index++) {
      state = table[state + columnOf[content.charCodeAt(index)]!]!;
      if (state >= 0) continue;
      const id = ~state;
      state = nextStateArr[id]!;
      const items = matchItems[id]!;
      for (let i = 0; i < items.length; i++) {
        const which = items[i]!;
        if (seen[which] !== mark) {
          seen[which] = mark;
          found.push(which);
        }
      }
    }
    return found;
  };
}
