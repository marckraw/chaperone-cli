/**
 * The texts a regex can't match without: `\bfetch\s*\(` can only match where "fetch" is. A search for
 * those is much cheaper than the regex, and most regexes find nothing in most files.
 *
 * A text named here by mistake hides a match, so whatever isn't certain is left out.
 */

/** What is known about a part of a regex. */
interface Part {
  /** Every text the part can be, or null when there are too many, or when it isn't known */
  texts: readonly string[] | null;
  /** Lists of texts beside those: one of each list has to be in the content */
  needs: readonly (readonly string[])[];
}

const ANYTHING: Part = { texts: null, needs: [] };
const NOTHING: Part = { texts: [""], needs: [] };

/** Texts are joined to what is around them up to this many. */
const MAX_TEXTS = 128;

/** A set with more characters than this, such as `[a-z0-9]`, is anything: a character more says little. */
const MAX_CHARACTERS = 32;

/** How many times a repeated part is written out. */
const MAX_COPIES = 8;

const ASCII = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code));

/** A single character is in nearly every file, so looking for it says nothing. */
const MIN_LENGTH = 2;

/**
 * Lists of texts: a content the regex matches has at least one text of every list. No lists when
 * nothing is certain. Texts are ASCII, and never shorter than two characters.
 */
export function neededTexts(regex: RegExp): string[][] {
  // `i` also matches other letters, and `v` has a grammar of its own
  if (/[iv]/.test(regex.flags)) return [];
  const whole = readRegex(regex.source, regex.unicode);
  return whole ? settle(whole).map((texts) => [...new Set(texts)]) : [];
}

/** The needs of a part once nothing can be joined to its texts any more. */
function settle({ texts, needs }: Part): readonly (readonly string[])[] {
  const useful = texts?.every((text) => text.length >= MIN_LENGTH) ? [texts] : [];
  return [...needs, ...useful];
}

const shortest = (texts: readonly string[]): number => Math.min(...texts.map((text) => text.length));

/** One part after the other: "ab" then "c" is "abc". */
function sequence(parts: readonly Part[]): Part {
  let texts: readonly string[] = [""];
  let whole = true;
  const needs: (readonly string[])[] = [];
  for (const part of parts) {
    needs.push(...part.needs);
    if (part.texts && part.texts.length * texts.length <= MAX_TEXTS) {
      const next = part.texts;
      texts = texts.flatMap((before) => next.map((after) => before + after));
      continue;
    }
    needs.push(...settle({ texts, needs: [] }));
    texts = part.texts ?? [""];
    whole = false;
  }
  if (whole) return { texts, needs };
  return { texts: null, needs: [...needs, ...settle({ texts, needs: [] })] };
}

/** One of the parts. What each of them needs on its own, one of them needs together. */
function either(arms: readonly Part[]): Part {
  const [only] = arms;
  if (only && arms.length === 1) return only;
  const texts = arms.flatMap((arm) => arm.texts ?? []);
  if (arms.every((arm) => arm.texts) && texts.length <= MAX_TEXTS) return { texts, needs: [] };
  const best = arms.map((arm) => settle(arm).toSorted((a, b) => shortest(b) - shortest(a))[0]);
  return { texts: null, needs: best.every((one) => one !== undefined) ? [best.flat()] : [] };
}

/** "a{2}" is "a" and "a"; "a{2,}" is that, and then anything. */
function repeated(part: Part, min: number, max: number): Part[] {
  if (min === 0) return [max === 1 && part.texts ? { texts: ["", ...part.texts], needs: [] } : ANYTHING];
  const copies = Array.from({ length: Math.min(min, MAX_COPIES) }, () => part);
  return copies.length === max ? copies : [...copies, ANYTHING];
}

/** The characters of a set such as `[a-f]` or `\d`, as the regex engine reads it. */
function charactersOf(set: string): Part {
  // Only a set that can't have a character beyond ASCII: `[^a]` and `[\s]` do
  if (!/^(?:\\d|\[(?!\^)(?:[\0-\x5b\x5d-\x7f]|\\[dwnt]|\\[^\w\x80-\uffff])*\])$/.test(set)) return ANYTHING;
  const regex = new RegExp(set);
  const texts = ASCII.filter((character) => regex.test(character));
  return texts.length <= MAX_CHARACTERS ? { texts, needs: [] } : ANYTHING;
}

/** Reads the source of a valid regex. Null for one with something in it that this doesn't know. */
function readRegex(source: string, unicode: boolean): Part | null {
  let at = 0;
  let known = true;

  const giveUp = (): Part => {
    known = false;
    at = source.length;
    return ANYTHING;
  };

  /** Moves past the text when it's next. */
  const take = (text: string): boolean => {
    if (!source.startsWith(text, at)) return false;
    at += text.length;
    return true;
  };

  /** Moves past what the sticky regex finds here. */
  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const found = pattern.exec(source);
    if (found) at = pattern.lastIndex;
    return found;
  };

  const readAlternatives = (): Part => {
    const arms = [readSequence()];
    while (take("|")) arms.push(readSequence());
    return either(arms);
  };

  const readSequence = (): Part => {
    const parts: Part[] = [];
    while (at < source.length && source[at] !== "|" && source[at] !== ")") {
      const part = readOne();
      const times = match(/([*+?])|\{(\d+)(?:(,)(\d*))?\}/y);
      if (!times) {
        parts.push(part);
        continue;
      }
      take("?"); // As few as possible: the same texts
      const [, sign, least, comma, most] = times;
      const min = least === undefined ? (sign === "+" ? 1 : 0) : Number(least);
      const max = least === undefined ? (sign === "?" ? 1 : Infinity) : comma ? Number(most || Infinity) : min;
      parts.push(...repeated(part, min, max));
    }
    return sequence(parts);
  };

  const readOne = (): Part => {
    if (take("(")) return readGroup();
    const set = match(/\[(?:\\.|[^\]\\])*\]|\\d/sy);
    if (set) return charactersOf(set[0]);
    if (take(".")) return ANYTHING;
    if (take("^") || take("$")) return NOTHING;
    if (take("\\")) return readEscape();
    return readCharacter();
  };

  const readGroup = (): Part => {
    const looks = match(/\?<?([=!])/y);
    if (!looks && !match(/\?:|\?<[^>]+>/y) && source[at] === "?") return giveUp();
    const inside = readAlternatives();
    if (!take(")")) return giveUp();
    if (!looks) return inside;
    // A lookahead or a lookbehind takes no text of its own. What it asks for is still in the content.
    return { texts: [""], needs: looks[1] === "=" ? settle(inside) : [] };
  };

  const readEscape = (): Part => {
    if (match(/[bB]/y)) return NOTHING;
    if (take("n")) return { texts: ["\n"], needs: [] };
    if (take("t")) return { texts: ["\t"], needs: [] };
    if (match(/[DwWsSrfv]|\d+|x[\da-fA-F]{2}|u[\da-fA-F]{4}/y)) return ANYTHING;
    if (unicode && match(/u\{[\da-fA-F]+\}|[pP]\{[^}]*\}/y)) return ANYTHING;
    return /[A-Za-z]/.test(source[at] ?? "") ? giveUp() : readCharacter();
  };

  const readCharacter = (): Part => {
    const character = source[at] ?? "";
    at++;
    return /^[\0-\x7f]$/.test(character) ? { texts: [character], needs: [] } : ANYTHING;
  };

  const whole = readAlternatives();
  return known && at === source.length ? whole : null;
}
