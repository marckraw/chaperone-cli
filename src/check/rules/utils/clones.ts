/**
 * Copied code, found by tokens: the engine of no-repeats of code.
 *
 * Each file is read with Chaperone's JavaScript / TypeScript tokenizer, including what is
 * inside JSX. Identifiers, literals and punctuation are kept as they are, so renaming a
 * variable breaks a copy there; whitespace, line breaks and comments are dropped, so
 * reformatting or re-commenting does not hide one. Code between ignore-start and
 * ignore-end comments is left out.
 *
 * Every window of `minTokens` consecutive tokens is hashed with a rolling hash (Rabin–Karp)
 * and remembered by where it first appeared. When a later window was seen before, the two
 * places are compared token by token and grown for as long as they agree: that is a clone.
 * Files are read in path order, so a block copied into several files is reported once per
 * copy, each against its first appearance (a–b and a–c, never b–c), as jscpd does. The
 * result is deterministic: the same files give the same clones, in the same order.
 */

import type { Token } from "../../../utils/js-lexer.ts";
import { createLineIndex, type LineIndex } from "../../../utils/text.ts";
import { createRangeCursor, ignoredRanges, type IgnoreMarkers } from "./ignore-regions.ts";
import type { Lexed } from "./lexed.ts";

export interface CloneSource extends Lexed {
  path: string;
  content: string;
}

/** The tokens of some files, to compare with those of others. */
export interface TokenLists {
  paths: string[];
  /** Each token there is, once */
  texts: string[];
  /** How many tokens each file has. Those of all files follow one another in the lists below. */
  counts: Int32Array<ArrayBuffer>;
  /** Places in `texts`, or LEFT_OUT for a region that is left out */
  values: Int32Array<ArrayBuffer>;
}

/** The same, with where each token is in its file. Plain data, so a thread can hand it over. */
export interface FileTokens extends TokenLists {
  starts: Int32Array<ArrayBuffer>;
  ends: Int32Array<ArrayBuffer>;
}

const LEFT_OUT = -1;

export interface CloneOptions {
  /** The fewest tokens a clone has */
  minTokens: number;
  /** The fewest lines a clone spans, in either copy */
  minLines: number;
}

export interface CloneLocation {
  file: string;
  /** 1-based, inclusive */
  startLine: number;
  /** 1-based, inclusive */
  endLine: number;
}

export interface Clone {
  /** The first appearance (earlier path, or earlier in the same file) */
  first: CloneLocation;
  /** The copy */
  second: CloneLocation;
  tokens: number;
}

/** The murmur3 finalizer: a bijection on 32-bit integers that spreads small ids apart */
function mix(value: number): number {
  let hash = value | 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash | 0;
}

/**
 * If a run of contiguous single-character punctuation tokens at `index` forms one multi-character
 * operator (as in jscpd), return that operator; its length is how many tokens it spans.
 */
function joinedOperator(tokens: readonly Token[], index: number): string | null {
  const t0 = tokens[index]!;
  if (t0.value.length !== 1) return null;
  const t1 = tokens[index + 1];
  if (!t1 || t1.type !== "punct" || t1.value.length !== 1 || t1.start !== t0.end) return null;
  const c0 = t0.value.charCodeAt(0);
  const c1 = t1.value.charCodeAt(0);
  const t2 = tokens[index + 2];
  const c2 = t2 && t2.type === "punct" && t2.value.length === 1 && t2.start === t1.end ? t2.value.charCodeAt(0) : -1;

  switch (c0) {
    case 61 /* = */:
      if (c1 === 61) return c2 === 61 ? "===" : "==";
      return null;
    case 33 /* ! */:
      if (c1 === 61) return c2 === 61 ? "!==" : "!=";
      return null;
    case 62 /* > */:
      if (c1 === 62) {
        if (c2 === 62) {
          const t3 = tokens[index + 3];
          if (t3 && t3.type === "punct" && t3.value === "=" && t3.start === t2!.end) return ">>>=";
          return ">>>";
        }
        return c2 === 61 ? ">>=" : ">>";
      }
      return c1 === 61 ? ">=" : null;
    case 60 /* < */:
      if (c1 === 60) return c2 === 61 ? "<<=" : "<<";
      return c1 === 61 ? "<=" : null;
    case 42 /* * */:
      if (c1 === 42) return c2 === 61 ? "**=" : "**";
      return c1 === 61 ? "*=" : null;
    case 43 /* + */:
      return c1 === 61 ? "+=" : null;
    case 45 /* - */:
      return c1 === 61 ? "-=" : null;
    case 47 /* / */:
      return c1 === 61 ? "/=" : null;
    case 37 /* % */:
      return c1 === 61 ? "%=" : null;
    case 38 /* & */:
      return c1 === 61 ? "&=" : null;
    case 124 /* | */:
      return c1 === 61 ? "|=" : null;
    case 94 /* ^ */:
      return c1 === 61 ? "^=" : null;
    default:
      return null;
  }
}

/**
 * A template literal with `${...}` as its text parts: "`a ${", "} b ${", "} c`". The code
 * inside the substitutions is tokenized already (`inner`, in source order).
 */
function templateParts(template: Token, inner: readonly Token[], content: string): Token[] {
  const parts: Token[] = [];
  const push = (start: number, end: number) =>
    parts.push({ type: "template", value: content.slice(start, end), start, end });
  let partStart = template.start;
  let cursor = template.start + 1;
  let next = 0;
  let inSubstitution = false;

  while (cursor < template.end - 1) {
    if (!inSubstitution) {
      if (content.charCodeAt(cursor) === 92 /* \ */) {
        cursor += 2;
      } else if (content.startsWith("${", cursor)) {
        push(partStart, cursor + 2);
        cursor += 2;
        inSubstitution = true;
      } else {
        cursor++;
      }
      continue;
    }
    while (next < inner.length && inner[next]!.end <= cursor) next++;
    const token = inner[next];
    if (token && token.start <= cursor) {
      cursor = token.end; // skip code, including nested templates and their own code
    } else if (content.charCodeAt(cursor) === 125 /* } */) {
      partStart = cursor;
      cursor++;
      inSubstitution = false;
    } else {
      cursor++;
    }
  }
  push(partStart, template.end);
  return parts;
}

/** The tokens in source order, each template literal with `${...}` as its text parts and the code between them. */
function inOrder(tokens: readonly Token[], content: string): readonly Token[] {
  const ordered = tokens.some((token, index) => index > 0 && token.start < tokens[index - 1]!.start)
    ? // A template with ${...} comes after the code inside it
      tokens.toSorted((a, b) => a.start - b.start)
    : tokens;
  if (!ordered.some((token) => token.hasSubstitutions)) return ordered;

  return ordered
    .flatMap((token, index) => {
      if (!token.hasSubstitutions) return token;
      let last = index + 1;
      while (last < ordered.length && ordered[last]!.start < token.end) last++;
      return templateParts(token, ordered.slice(index + 1, last), content);
    })
    .sort((a, b) => a.start - b.start);
}

function twiceAsLong(list: Int32Array<ArrayBuffer>): Int32Array<ArrayBuffer> {
  const longer = new Int32Array(list.length * 2);
  longer.set(list);
  return longer;
}

/** One letter for each kind of token, so that the string "a" and the name a differ. */
const KINDS = { name: "n", punct: "p", string: "s", template: "t", "jsx-text": "x", regex: "r", number: "d", jsx: "j" } as const;

/**
 * The tokens of these files, matching jscpd's granularity so `minTokens` means the same in both:
 * adjacent operator characters joined (`===`, `+=`), a template literal's text parts as tokens of
 * their own, and JSX's `</` and `/>` and dotted tag names (`motion.div`) split. A region between
 * ignore markers counts as one token that matches nothing.
 *
 * There are tens of millions of them in a large project, so each goes straight into the lists of
 * numbers, without an object or a text of its own.
 */
export function readTokens(sources: Iterable<CloneSource>, markers: readonly IgnoreMarkers[]): FileTokens {
  const paths: string[] = [];
  const counts: number[] = [];
  const texts: string[] = [];
  const names = new Map<string, number>();
  const puncts = new Map<string, number>();
  const others = new Map<string, number>();
  let values = new Int32Array(1024);
  let starts = new Int32Array(1024);
  let ends = new Int32Array(1024);
  let count = 0;

  const placeOf = (table: Map<string, number>, key: string, kind: string, value: string): number => {
    let place = table.get(key);
    if (place === undefined) {
      place = texts.length;
      texts.push(kind + value);
      table.set(key, place);
    }
    return place;
  };
  const nameOf = (value: string): number => placeOf(names, value, KINDS.name, value);
  const punctOf = (value: string): number => placeOf(puncts, value, KINDS.punct, value);
  const add = (value: number, start: number, end: number): void => {
    if (count === values.length) {
      values = twiceAsLong(values);
      starts = twiceAsLong(starts);
      ends = twiceAsLong(ends);
    }
    values[count] = value;
    starts[count] = start;
    ends[count] = end;
    count++;
  };

  for (const { path, content, tokens: lexed, comments } of sources) {
    const tokens = inOrder(lexed, content);
    const ranges = markers.length > 0 ? ignoredRanges(content, comments, markers) : [];
    const ignored = ranges.length > 0 ? createRangeCursor(ranges) : null;
    const before = count;
    let inGap = false;
    const emit = (value: number, start: number, end: number): void => {
      if (ignored?.(start)) {
        if (!inGap) add(LEFT_OUT, start, start);
        inGap = true;
        return;
      }
      inGap = false;
      add(value, start, end);
    };

    for (let index = 0; index < tokens.length; index++) {
      const { type, value, start, end } = tokens[index]!;
      if (type === "punct") {
        if (value === "</" || value === "/>") {
          emit(punctOf(value[0]!), start, start + 1);
          emit(punctOf(value[1]!), start + 1, end);
          continue;
        }
        const operator = joinedOperator(tokens, index);
        if (operator === null) {
          emit(punctOf(value), start, end);
        } else {
          index += operator.length - 1;
          emit(punctOf(operator), start, tokens[index]!.end);
        }
      } else if (type !== "name") {
        const key = KINDS[type] + value;
        emit(placeOf(others, key, "", key), start, end);
      } else if (value.includes(".")) {
        let at = start;
        for (const [which, part] of value.split(".").entries()) {
          if (which > 0) emit(punctOf("."), at, ++at);
          if (part) emit(nameOf(part), at, at + part.length);
          at += part.length;
        }
      } else {
        emit(nameOf(value), start, end);
      }
    }
    paths.push(path);
    counts.push(count - before);
  }

  return { paths, texts, counts: Int32Array.from(counts), values: values.slice(0, count), starts: starts.slice(0, count), ends: ends.slice(0, count) };
}

/** The tokens of all parts, in the order of the files' paths. */
export interface AllTokens extends TokenLists {
  /** Where the tokens of a file are in it, for the parts that say so */
  places: ReadonlyMap<string, Pick<FileTokens, "starts" | "ends">>;
}

/** Puts the parts together. Texts that no file has any more are left out. */
export function joinTokens(parts: readonly (TokenLists | FileTokens)[]): AllTokens {
  const places = new Map<string, Pick<FileTokens, "starts" | "ends">>();
  const files = parts.flatMap((part) => {
    // Where each of the part's texts is in the texts of all
    const idOf = new Int32Array(part.texts.length).fill(-1);
    let to = 0;
    return part.paths.map((path, index) => {
      const from = to;
      to += part.counts[index]!;
      if ("starts" in part) places.set(path, { starts: part.starts.subarray(from, to), ends: part.ends.subarray(from, to) });
      return { path, part, idOf, from, to };
    });
  });
  files.sort((a, b) => (a.path < b.path ? -1 : 1));

  const values = new Int32Array(parts.reduce((sum, part) => sum + part.values.length, 0));
  const texts: string[] = [];
  const ids = new Map<string, number>();
  const idFor = (text: string): number => {
    let id = ids.get(text);
    if (id === undefined) {
      id = texts.length;
      texts.push(text);
      ids.set(text, id);
    }
    return id;
  };
  let at = 0;
  for (const { part, idOf, from, to } of files) {
    for (let index = from; index < to; index++) {
      const place = part.values[index]!;
      if (place !== LEFT_OUT && idOf[place] === -1) idOf[place] = idFor(part.texts[place]!);
      values[at++] = place === LEFT_OUT ? LEFT_OUT : idOf[place]!;
    }
  }
  return { paths: files.map(({ path }) => path), texts, counts: Int32Array.from(files, ({ from, to }) => to - from), values, places };
}

/** Only the tokens of the files that are wanted. */
export function tokensOf(tokens: TokenLists, isWanted: (path: string) => boolean): TokenLists {
  const paths: string[] = [];
  const counts: number[] = [];
  const values = new Int32Array(tokens.values.length);
  let from = 0;
  let count = 0;
  for (const [index, path] of tokens.paths.entries()) {
    const to = from + tokens.counts[index]!;
    if (isWanted(path)) {
      paths.push(path);
      counts.push(to - from);
      values.set(tokens.values.subarray(from, to), count);
      count += to - from;
    }
    from = to;
  }
  return { paths, texts: tokens.texts, counts: Int32Array.from(counts), values: values.subarray(0, count) };
}

interface TokenizedFile {
  path: string;
  /** Where its tokens start in `values`, and where they end */
  from: number;
  to: number;
  places?: Pick<FileTokens, "starts" | "ends">;
  lines?: LineIndex;
}

const BASE = 0x01000193;

function power(base: number, exponent: number): number {
  let result = 1;
  for (let index = 0; index < exponent; index++) result = Math.imul(result, base);
  return result;
}

function windowHash(values: Int32Array, from: number, length: number): number {
  let hash = 0;
  for (let index = from; index < from + length; index++) hash = (Math.imul(hash, BASE) + values[index]!) | 0;
  return hash;
}

function sameTokens(values: Int32Array, first: number, second: number, length: number): boolean {
  for (let index = 0; index < length; index++) {
    if (values[first + index] !== values[second + index]) return false;
  }
  return true;
}

/**
 * Remembers where each window of tokens was seen first. One number for each: a Map takes several
 * times the time and the memory, and can't hold more than 16.7 million.
 */
function createFirstSeen(values: Int32Array, window: number): (position: number, hash: number) => number {
  // A third stays free, so that a free slot is near. A place counts from 1, as 0 is a free slot
  const slots = new Int32Array(Math.ceil(values.length * 1.5) + 1);
  const scale = slots.length / 2 ** 32;

  /** The first place of the window at `position`: -1 when this is it. */
  return (position, hash) => {
    // The low bits of the hash say little: multiplied, the high ones have it all
    let slot = Math.floor((Math.imul(hash, 0x9e3779b1) >>> 0) * scale);
    for (;;) {
      const seen = slots[slot]! - 1;
      if (seen === -1) {
        slots[slot] = position + 1;
        return -1;
      }
      if (sameTokens(values, seen, position, window)) return seen;
      slot = slot + 1 === slots.length ? 0 : slot + 1;
    }
  };
}

/** Gives the content of a file, and its tokens with where they are, for a file that has a clone. */
export interface CloneReader {
  read(path: string): string;
  tokens(path: string): FileTokens;
}

function locate(file: TokenizedFile, from: number, to: number, reader: CloneReader): CloneLocation {
  const lines = (file.lines ??= createLineIndex(reader.read(file.path)));
  const { starts, ends } = (file.places ??= reader.tokens(file.path));
  return {
    file: file.path,
    startLine: lines.lineAt(starts[from - file.from]!),
    endLine: lines.lineAt(Math.max(starts[to - file.from]!, ends[to - file.from]! - 1)),
  };
}

/** Every clone of at least `minTokens` tokens and `minLines` lines across the files, compared in their order. */
export function findClones(tokens: AllTokens, options: CloneOptions, reader: CloneReader): Clone[] {
  const window = Math.max(1, Math.floor(options.minTokens));
  const files: TokenizedFile[] = [];
  let end = 0;
  for (const [index, path] of tokens.paths.entries()) {
    const from = end;
    end += tokens.counts[index]!;
    files.push({ path, from, to: end, places: tokens.places.get(path) });
  }
  // One 32-bit value per token; equal values mean equal tokens. A left-out region gets one that nothing else has:
  // the places count up from 0 and the gaps down from -1, and mix() is a bijection, so the two never meet
  let gaps = 0;
  const values = tokens.values.map((place) => mix(place === LEFT_OUT ? --gaps : place));
  const firstSeen = createFirstSeen(values, window);
  const clones: Clone[] = [];
  const drop = power(BASE, window - 1);

  for (const file of files) {
    const last = file.to - window;
    let position = file.from;
    if (position > last) continue;

    let hash = windowHash(values, position, window);
    while (position <= last) {
      const seen = firstSeen(position, hash);
      const other = seen === -1 ? undefined : seen >= file.from ? file : fileAt(files, seen);

      // A window that overlaps its first place is one run of the same tokens, not a copy
      if (other && !(other === file && seen + window > position)) {
        let length = window;
        while (
          position + length < file.to &&
          seen + length < other.to &&
          values[seen + length] === values[position + length] &&
          !(other === file && seen + length >= position)
        ) {
          length++;
        }

        const first = locate(other, seen, seen + length - 1, reader);
        const second = locate(file, position, position + length - 1, reader);
        const lines = Math.max(first.endLine - first.startLine, second.endLine - second.startLine) + 1;
        if (lines >= options.minLines) {
          clones.push({ first, second, tokens: length });
        }
        // Carry on after the copy: no stretch of a file is reported as a copy twice, and a
        // long repeating run (a table of zeros) gives a few reports, not one per offset
        position += length;
        if (position <= last) hash = windowHash(values, position, window);
        continue;
      }
      if (position < last) {
        const outgoing = values[position]!;
        const incoming = values[position + window]!;
        hash = (Math.imul((hash - Math.imul(outgoing, drop)) | 0, BASE) + incoming) | 0;
      }
      position++;
    }
  }

  return clones;
}

/** The file whose tokens include the one at `position`. */
function fileAt(files: readonly TokenizedFile[], position: number): TokenizedFile {
  let low = 0;
  let high = files.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (files[middle]!.to > position) high = middle;
    else low = middle + 1;
  }
  return files[low]!;
}
