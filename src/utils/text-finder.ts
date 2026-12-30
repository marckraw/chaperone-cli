/**
 * Finds which of many texts are in a content, reading it once however many there are (Aho-Corasick).
 * The answer has their places in `texts`.
 *
 * A state is how far into the texts the last characters have come, and `table` holds the next state
 * for every state and character: one row a state, one column a character that is in any text.
 */
export function createTextFinder(texts: readonly string[]): (content: string) => number[] {
  const columnOf = new Uint16Array(65536); // 0: a character that is in no text
  let width = 1;
  for (const character of new Set(texts.flatMap((text) => text.split("")))) columnOf[character.charCodeAt(0)] = width++;

  // A state is the place of its row in the table. First the texts themselves, as a tree from state 0.
  const table = new Int32Array((texts.reduce((sum, text) => sum + text.length, 0) + 1) * width);
  const endsAt = new Map<number, number[]>([[0, []]]);
  for (const [which, text] of texts.entries()) {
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
        endsAt.get(next)!.push(...endsAt.get(other)!);
      }
    }
  }

  // A state where a text ends is stored negative, so that the loop below asks one thing a character
  for (let cell = 0; cell < table.length; cell++) {
    if (endsAt.get(table[cell]!)!.length > 0) table[cell] = ~table[cell]!;
  }

  return (content) => {
    const found: number[] = [];
    const seen = new Uint8Array(texts.length);
    let state = 0;
    for (let index = 0; index < content.length; index++) {
      state = table[state + columnOf[content.charCodeAt(index)]!]!;
      if (state >= 0) continue;
      state = ~state;
      for (const which of endsAt.get(state)!) {
        if (seen[which] === 0) found.push(which);
        seen[which] = 1;
      }
    }
    return found;
  };
}
