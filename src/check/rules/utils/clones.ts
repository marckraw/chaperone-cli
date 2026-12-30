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

/** The tokens of some files, to compare with those of others. Plain data, so a thread can hand it over. */
export interface FileTokens {
  paths: string[];
  /** Each token there is, once */
  texts: string[];
  /** How many tokens each file has. Those of all files follow one another in the lists below. */
  counts: Int32Array<ArrayBuffer>;
  /** Places in `texts`, or LEFT_OUT for a region that is left out */
  values: Int32Array<ArrayBuffer>;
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

/** Operators that are one token, as in jscpd (the tokenizer emits most as single characters) */
const OPERATORS = new Set([
  ">>>=", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
  "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>",
]);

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

/**
 * The tokens as clones count them, matching jscpd's granularity so `minTokens` means the
 * same in both: adjacent operator characters joined (`===`, `+=`), a template literal's
 * text parts as tokens of their own, and JSX's `</` and `/>` and dotted tag names
 * (`motion.div`) split. `tokens` must be in source order.
 */
function cloneTokens(tokens: readonly Token[], content: string): Token[] {
  const out: Token[] = [];
  let reorder = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.type === "template" && token.hasSubstitutions) {
      let last = index + 1;
      while (last < tokens.length && tokens[last]!.start < token.end) last++;
      out.push(...templateParts(token, tokens.slice(index + 1, last), content));
      reorder = true;
      continue;
    }
    if (token.type === "punct") {
      if (token.value === "</" || token.value === "/>") {
        out.push({ ...token, value: token.value[0]!, end: token.start + 1 });
        out.push({ ...token, value: token.value[1]!, start: token.start + 1 });
        continue;
      }
      let joined = token;
      for (let length = 4; length >= 2; length--) {
        const run = tokens.slice(index, index + length);
        if (run.length !== length) continue;
        const contiguous = run.every(
          (part, at) => part.type === "punct" && part.value.length === 1 && (at === 0 || run[at - 1]!.end === part.start)
        );
        const value = run.map((part) => part.value).join("");
        if (contiguous && OPERATORS.has(value)) {
          joined = { ...token, value, end: run[length - 1]!.end };
          index += length - 1;
          break;
        }
      }
      out.push(joined);
      continue;
    }
    if (token.type === "name" && token.value.includes(".")) {
      let offset = token.start;
      token.value.split(".").forEach((part, at) => {
        if (at > 0) {
          out.push({ type: "punct", value: ".", start: offset, end: offset + 1 });
          offset++;
        }
        if (part) out.push({ type: "name", value: part, start: offset, end: offset + part.length });
        offset += part.length;
      });
      continue;
    }
    out.push(token);
  }
  // A template's later parts sit between the code of its substitutions
  return reorder ? out.sort((a, b) => a.start - b.start) : out;
}

/** The text a token is compared by: its kind and value */
function tokenText(token: Token): string {
  switch (token.type) {
    case "name":
      return `n${token.value}`;
    case "punct":
      return `p${token.value}`;
    case "string":
      return `s${token.value}`;
    case "template":
      return `t${token.value}`;
    case "jsx-text":
      return `x${token.value}`;
    default:
      return `${token.type}:${token.value}`;
  }
}

/** The tokens of these files. A region between ignore markers counts as one token that matches nothing. */
export function readTokens(sources: Iterable<CloneSource>, markers: readonly IgnoreMarkers[]): FileTokens {
  const places = new Map<string, number>();
  const paths: string[] = [];
  const counts: number[] = [];
  const files: Int32Array[][] = [];

  for (const { path, content, tokens: lexed, comments } of sources) {
    // Templates with ${...} are emitted after the code inside them: restore source order
    const ordered = lexed.some((token, index) => index > 0 && token.start < lexed[index - 1]!.start)
      ? lexed.toSorted((a, b) => a.start - b.start)
      : lexed;
    const tokens = cloneTokens(ordered, content);
    const ignored = createRangeCursor(markers.length > 0 ? ignoredRanges(content, comments, markers) : []);

    const values = new Int32Array(tokens.length);
    const starts = new Int32Array(tokens.length);
    const ends = new Int32Array(tokens.length);
    let count = 0;
    let inGap = false;
    for (const token of tokens) {
      if (ignored(token.start)) {
        if (!inGap) {
          values[count] = LEFT_OUT;
          starts[count] = token.start;
          ends[count] = token.start;
          count++;
          inGap = true;
        }
        continue;
      }
      inGap = false;
      const text = tokenText(token);
      let place = places.get(text);
      if (place === undefined) {
        place = places.size;
        places.set(text, place);
      }
      values[count] = place;
      starts[count] = token.start;
      ends[count] = token.end;
      count++;
    }
    paths.push(path);
    counts.push(count);
    files.push([values, starts, ends].map((list) => list.subarray(0, count)));
  }

  const total = counts.reduce((sum, count) => sum + count, 0);
  const [values, starts, ends] = [0, 1, 2].map((which) => {
    const joined = new Int32Array(total);
    let at = 0;
    for (const lists of files) {
      joined.set(lists[which]!, at);
      at += lists[which]!.length;
    }
    return joined;
  });
  return { paths, texts: [...places.keys()], counts: Int32Array.from(counts), values: values!, starts: starts!, ends: ends! };
}

/** The files of all parts, one after the other. */
interface AllTokens {
  /** One 32-bit value per token; equal values mean equal tokens */
  values: Int32Array;
  files: TokenizedFile[];
}

interface TokenizedFile {
  path: string;
  /** Where its tokens start in `values`, and where they end */
  from: number;
  to: number;
  starts: Int32Array;
  ends: Int32Array;
  lines?: LineIndex;
}

/** Puts the parts together, with equal values for equal tokens. A left-out region gets one that nothing else has. */
function joinParts(parts: readonly FileTokens[]): AllTokens {
  const values = new Int32Array(parts.reduce((sum, part) => sum + part.values.length, 0));
  const files: TokenizedFile[] = [];
  const ids = new Map<string, number>();
  // Ids count up from 0 and gaps count down from -1: mix() is a bijection, so the two never meet
  let gaps = 0;
  let at = 0;
  for (const part of parts) {
    const valueOf = Int32Array.from(part.texts, (text) => {
      let id = ids.get(text);
      if (id === undefined) {
        id = ids.size;
        ids.set(text, id);
      }
      return mix(id);
    });
    let from = 0;
    for (const [index, path] of part.paths.entries()) {
      const to = from + part.counts[index]!;
      files.push({ path, from: at + from, to: at + to, starts: part.starts.subarray(from, to), ends: part.ends.subarray(from, to) });
      from = to;
    }
    for (const place of part.values) values[at++] = place === LEFT_OUT ? mix(--gaps) : valueOf[place]!;
  }
  return { values, files };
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

function locate(file: TokenizedFile, from: number, to: number, read: (path: string) => string): CloneLocation {
  file.lines ??= createLineIndex(read(file.path));
  return {
    file: file.path,
    startLine: file.lines.lineAt(file.starts[from - file.from]!),
    endLine: file.lines.lineAt(Math.max(file.starts[to - file.from]!, file.ends[to - file.from]! - 1)),
  };
}

/**
 * Every clone of at least `minTokens` tokens and `minLines` lines across the files of all parts.
 * They are compared in the order given; pass them sorted by path for stable results. `read` gives
 * the content of a file that has a clone, to say on which lines.
 */
export function findClones(parts: readonly FileTokens[], options: CloneOptions, read: (path: string) => string): Clone[] {
  const window = Math.max(1, Math.floor(options.minTokens));
  const { values, files } = joinParts(parts);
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

        const first = locate(other, seen, seen + length - 1, read);
        const second = locate(file, position, position + length - 1, read);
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
