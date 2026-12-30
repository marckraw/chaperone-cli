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

import { jsxEnabledFor, tokenize, type Comment, type Token } from "../../../utils/js-lexer.ts";
import { createLineIndex, type LineIndex } from "../../../utils/text.ts";
import { createRangeCursor, ignoredRanges, type IgnoreMarkers } from "./ignore-regions.ts";

export interface CloneSource {
  path: string;
  content: string;
}

export interface CloneOptions {
  /** The fewest tokens a clone has */
  minTokens: number;
  /** The fewest lines a clone spans, in either copy */
  minLines: number;
  /** Comments that start and end a region to leave out */
  ignoreMarkers: readonly IgnoreMarkers[];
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

interface TokenizedFile {
  path: string;
  content: string;
  /** One 32-bit value per token; equal values mean equal tokens */
  values: Int32Array;
  starts: Int32Array;
  ends: Int32Array;
  lines?: LineIndex;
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
        out.push({ type: "punct", value: token.value[0]!, start: token.start, end: token.start + 1 });
        out.push({ type: "punct", value: token.value[1]!, start: token.start + 1, end: token.end });
        continue;
      }
      const op = joinedOperator(tokens, index);
      if (op !== null) {
        out.push({ type: "punct", value: op, start: token.start, end: tokens[index + op.length - 1]!.end });
        index += op.length - 1;
        continue;
      }
      out.push(token);
      continue;
    }
    if (token.type === "name" && token.value.includes(".")) {
      let offset = token.start;
      const parts = token.value.split(".");
      for (let at = 0; at < parts.length; at++) {
        if (at > 0) {
          out.push({ type: "punct", value: ".", start: offset, end: offset + 1 });
          offset++;
        }
        const part = parts[at]!;
        if (part) out.push({ type: "name", value: part, start: offset, end: offset + part.length });
        offset += part.length;
      }
      continue;
    }
    out.push(token);
  }
  // A template's later parts sit between the code of its substitutions
  return reorder ? out.sort((a, b) => a.start - b.start) : out;
}

/**
 * Tokenize every source and give equal tokens equal values. Left-out regions become one
 * value each that matches nothing, so no clone runs across them.
 */
function tokenizeAll(sources: readonly CloneSource[], markers: readonly IgnoreMarkers[]): TokenizedFile[] {
  const nameIds = new Map<string, number>();
  const punctIds = new Map<string, number>();
  const asciiPunctMixed = new Int32Array(128);
  const asciiPunctSeen = new Uint8Array(128);
  const stringIds = new Map<string, number>();
  const templateIds = new Map<string, number>();
  const jsxTextIds = new Map<string, number>();
  const regexIds = new Map<string, number>();
  const numberIds = new Map<string, number>();
  const otherIds = new Map<string, number>();
  // Interned ids count up from 0 and gaps count down from -1: mix() is a bijection, so the
  // two never meet
  let nextId = 0;
  let gaps = 0;

  const intern = (table: Map<string, number>, value: string): number => {
    let mixed = table.get(value);
    if (mixed === undefined) {
      mixed = mix(nextId++);
      table.set(value, mixed);
    }
    return mixed;
  };

  const internPunct = (value: string): number => {
    if (value.length === 1) {
      const code = value.charCodeAt(0);
      if (code < 128) {
        if (asciiPunctSeen[code] === 0) {
          asciiPunctSeen[code] = 1;
          asciiPunctMixed[code] = mix(nextId++);
        }
        return asciiPunctMixed[code]!;
      }
    }
    return intern(punctIds, value);
  };

  const internToken = (token: Token): number => {
    switch (token.type) {
      case "name":
        return intern(nameIds, token.value);
      case "punct":
        return internPunct(token.value);
      case "string":
        return intern(stringIds, token.value);
      case "template":
        return intern(templateIds, token.value);
      case "jsx-text":
        return intern(jsxTextIds, token.value);
      case "regex":
        return intern(regexIds, token.value);
      case "number":
        return intern(numberIds, token.value);
      default:
        return intern(otherIds, `${token.type}:${token.value}`);
    }
  };

  return sources.map(({ path, content }) => {
    const comments: Comment[] = [];
    const lexed = tokenize(content, { jsx: jsxEnabledFor(path), jsxContents: true, comments });
    let hasTemplateSubs = false;
    let outOfOrder = false;
    let prevStart = -1;
    for (let index = 0; index < lexed.length; index++) {
      const token = lexed[index]!;
      if (token.start < prevStart) outOfOrder = true;
      prevStart = token.start;
      if (token.type === "template" && token.hasSubstitutions) hasTemplateSubs = true;
    }

    const ranges = markers.length > 0 ? ignoredRanges(content, comments, markers) : [];
    const hasIgnored = ranges.length > 0;
    const ignored = hasIgnored ? createRangeCursor(ranges) : null;

    if (outOfOrder || hasTemplateSubs) {
      if (outOfOrder) lexed.sort((a, b) => a.start - b.start);
      const tokens = cloneTokens(lexed, content);
      const values = new Int32Array(tokens.length);
      const starts = new Int32Array(tokens.length);
      const ends = new Int32Array(tokens.length);
      let count = 0;
      let inGap = false;
      for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index]!;
        if (ignored && ignored(token.start)) {
          if (!inGap) {
            values[count] = mix(--gaps);
            starts[count] = token.start;
            ends[count] = token.start;
            count++;
            inGap = true;
          }
          continue;
        }
        inGap = false;
        values[count] = internToken(token);
        starts[count] = token.start;
        ends[count] = token.end;
        count++;
      }
      return {
        path,
        content,
        values: values.subarray(0, count),
        starts: starts.subarray(0, count),
        ends: ends.subarray(0, count),
      };
    }

    // Fast path: no template substitutions and already in source order — emit straight into typed arrays
    let capacity = Math.max(16, lexed.length + 16);
    let values = new Int32Array(capacity);
    let starts = new Int32Array(capacity);
    let ends = new Int32Array(capacity);
    let count = 0;

    const grow = (): void => {
      capacity *= 2;
      const nextValues = new Int32Array(capacity);
      const nextStarts = new Int32Array(capacity);
      const nextEnds = new Int32Array(capacity);
      nextValues.set(values);
      nextStarts.set(starts);
      nextEnds.set(ends);
      values = nextValues;
      starts = nextStarts;
      ends = nextEnds;
    };

    const dotMixed = internPunct(".");
    const ltMixed = internPunct("<");
    const gtMixed = internPunct(">");
    const slashMixed = internPunct("/");

    if (!hasIgnored) {
      for (let index = 0; index < lexed.length; index++) {
        const token = lexed[index]!;
        const type = token.type;
        if (type === "punct") {
          const val = token.value;
          if (val === "</") {
            if (count + 2 > capacity) grow();
            values[count] = ltMixed;
            starts[count] = token.start;
            ends[count] = token.start + 1;
            count++;
            values[count] = slashMixed;
            starts[count] = token.start + 1;
            ends[count] = token.end;
            count++;
            continue;
          }
          if (val === "/>") {
            if (count + 2 > capacity) grow();
            values[count] = slashMixed;
            starts[count] = token.start;
            ends[count] = token.start + 1;
            count++;
            values[count] = gtMixed;
            starts[count] = token.start + 1;
            ends[count] = token.end;
            count++;
            continue;
          }
          const op = joinedOperator(lexed, index);
          if (op !== null) {
            if (count >= capacity) grow();
            values[count] = intern(punctIds, op);
            starts[count] = token.start;
            ends[count] = lexed[index + op.length - 1]!.end;
            count++;
            index += op.length - 1;
            continue;
          }
          if (count >= capacity) grow();
          values[count] = internPunct(val);
          starts[count] = token.start;
          ends[count] = token.end;
          count++;
          continue;
        }
        if (type === "name") {
          const val = token.value;
          if (val.includes(".")) {
            let offset = token.start;
            const parts = val.split(".");
            for (let at = 0; at < parts.length; at++) {
              if (at > 0) {
                if (count >= capacity) grow();
                values[count] = dotMixed;
                starts[count] = offset;
                ends[count] = offset + 1;
                count++;
                offset++;
              }
              const part = parts[at]!;
              if (part) {
                if (count >= capacity) grow();
                values[count] = intern(nameIds, part);
                starts[count] = offset;
                ends[count] = offset + part.length;
                count++;
              }
              offset += part.length;
            }
            continue;
          }
          if (count >= capacity) grow();
          let mixed = nameIds.get(val);
          if (mixed === undefined) {
            mixed = mix(nextId++);
            nameIds.set(val, mixed);
          }
          values[count] = mixed;
          starts[count] = token.start;
          ends[count] = token.end;
          count++;
          continue;
        }
        if (count >= capacity) grow();
        values[count] = internToken(token);
        starts[count] = token.start;
        ends[count] = token.end;
        count++;
      }
    } else {
      let inGap = false;
      const emit = (mixed: number, start: number, end: number): void => {
        if (ignored!(start)) {
          if (!inGap) {
            if (count >= capacity) grow();
            values[count] = mix(--gaps);
            starts[count] = start;
            ends[count] = start;
            count++;
            inGap = true;
          }
          return;
        }
        inGap = false;
        if (count >= capacity) grow();
        values[count] = mixed;
        starts[count] = start;
        ends[count] = end;
        count++;
      };

      for (let index = 0; index < lexed.length; index++) {
        const token = lexed[index]!;
        if (token.type === "punct") {
          if (token.value === "</") {
            emit(ltMixed, token.start, token.start + 1);
            emit(slashMixed, token.start + 1, token.end);
            continue;
          }
          if (token.value === "/>") {
            emit(slashMixed, token.start, token.start + 1);
            emit(gtMixed, token.start + 1, token.end);
            continue;
          }
          const op = joinedOperator(lexed, index);
          if (op !== null) {
            emit(intern(punctIds, op), token.start, lexed[index + op.length - 1]!.end);
            index += op.length - 1;
            continue;
          }
          emit(internPunct(token.value), token.start, token.end);
          continue;
        }
        if (token.type === "name" && token.value.includes(".")) {
          let offset = token.start;
          const parts = token.value.split(".");
          for (let at = 0; at < parts.length; at++) {
            if (at > 0) {
              emit(dotMixed, offset, offset + 1);
              offset++;
            }
            const part = parts[at]!;
            if (part) emit(intern(nameIds, part), offset, offset + part.length);
            offset += part.length;
          }
          continue;
        }
        emit(internToken(token), token.start, token.end);
      }
    }

    return {
      path,
      content,
      values: values.subarray(0, count),
      starts: starts.subarray(0, count),
      ends: ends.subarray(0, count),
    };
  });
}

const BASE = 0x01000193;

function power(base: number, exponent: number): number {
  let result = 1;
  for (let index = 0; index < exponent; index++) result = Math.imul(result, base);
  return result;
}

function windowHash(values: Int32Array, from: number, length: number): number {
  let hash = 0;
  for (let index = from; index < from + length; index++) {
    hash = (Math.imul(hash, BASE) + values[index]!) | 0;
  }
  return hash;
}

function sameTokens(allValues: Int32Array, firstFrom: number, secondFrom: number, length: number): boolean {
  for (let index = 0; index < length; index++) {
    if (allValues[firstFrom + index] !== allValues[secondFrom + index]) return false;
  }
  return true;
}

function locate(file: TokenizedFile, from: number, to: number): CloneLocation {
  file.lines ??= createLineIndex(file.content);
  return {
    file: file.path,
    startLine: file.lines.lineAt(file.starts[from]!),
    endLine: file.lines.lineAt(Math.max(file.starts[to]!, file.ends[to]! - 1)),
  };
}

/** Find which file owns `globalPos` in the concatenated `allValues` array. */
function fileIndexAt(fileStarts: Int32Array, globalPos: number): number {
  let low = 0;
  let high = fileStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (fileStarts[mid]! <= globalPos) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * Every clone of at least `minTokens` tokens and `minLines` lines across `sources`.
 * Sources are read in the order given; pass them sorted by path for stable results.
 */
export function findClones(sources: readonly CloneSource[], options: CloneOptions): Clone[] {
  const window = Math.max(1, Math.floor(options.minTokens));
  const files = tokenizeAll(sources, options.ignoreMarkers);

  let totalTokens = 0;
  let totalWindows = 0;
  const fileStarts = new Int32Array(files.length);
  for (let index = 0; index < files.length; index++) {
    fileStarts[index] = totalTokens;
    const len = files[index]!.values.length;
    totalTokens += len;
    if (len >= window) totalWindows += len - window + 1;
  }
  if (totalWindows === 0) return [];

  // Concatenate token values so every (file, position) is a single 32-bit global offset
  const allValues = new Int32Array(totalTokens);
  for (let index = 0; index < files.length; index++) {
    allValues.set(files[index]!.values, fileStarts[index]);
  }

  // Compact open-addressed table: 2 Int32s per slot [hash, globalPos + 1] (8 bytes/slot).
  // Linear probing verifies exact token equality on hash match, so 32-bit collisions never miss
  // or corrupt a clone.
  let capacity = 16;
  const target = Math.ceil(totalWindows * 1.4);
  while (capacity < target) capacity *= 2;
  const mask = capacity - 1;
  const table = new Int32Array(capacity * 2);

  const clones: Clone[] = [];
  const drop = power(BASE, window - 1);

  for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
    const file = files[fileIndex]!;
    const fileLen = file.values.length;
    const last = fileLen - window;
    if (last < 0) continue;

    const fileBase = fileStarts[fileIndex]!;
    const fileEnd = fileBase + fileLen;
    let hash = windowHash(allValues, fileBase, window);
    let position = 0;

    while (position <= last) {
      const globalPos = fileBase + position;
      let slot = (hash ^ (hash >>> 16)) & mask;
      let otherGlobal = -1;
      let foundNonOverlapping = false;

      while (true) {
        const base = slot * 2;
        const storedPos = table[base + 1]!;
        if (storedPos === 0) {
          table[base] = hash;
          table[base + 1] = globalPos + 1;
          break;
        }
        if (table[base] === hash) {
          const candidateGlobal = storedPos - 1;
          if (sameTokens(allValues, candidateGlobal, globalPos, window)) {
            otherGlobal = candidateGlobal;
            foundNonOverlapping = !(candidateGlobal >= fileBase && candidateGlobal + window > globalPos);
            break;
          }
        }
        slot = (slot + 1) & mask;
      }

      if (otherGlobal !== -1 && foundNonOverlapping) {
        const sameFile = otherGlobal >= fileBase;
        const otherIndex = sameFile ? fileIndex : fileIndexAt(fileStarts, otherGlobal);
        const other = files[otherIndex]!;
        const otherAt = otherGlobal - fileStarts[otherIndex]!;
        const otherEnd = fileStarts[otherIndex]! + other.values.length;

        let length = window;
        while (
          globalPos + length < fileEnd &&
          otherGlobal + length < otherEnd &&
          allValues[otherGlobal + length] === allValues[globalPos + length] &&
          !(sameFile && otherGlobal + length >= globalPos)
        ) {
          length++;
        }

        const first = locate(other, otherAt, otherAt + length - 1);
        const second = locate(file, position, position + length - 1);
        const lines = Math.max(first.endLine - first.startLine, second.endLine - second.startLine) + 1;
        if (lines >= options.minLines) {
          clones.push({ first, second, tokens: length });
        }
        // Carry on after the copy: no stretch of a file is reported as a copy twice, and a
        // long repeating run (a table of zeros) gives a few reports, not one per offset
        position += length;
        if (position <= last) hash = windowHash(allValues, fileBase + position, window);
        continue;
      }

      if (position < last) {
        const outgoing = allValues[globalPos]!;
        const incoming = allValues[globalPos + window]!;
        hash = (Math.imul((hash - Math.imul(outgoing, drop)) | 0, BASE) + incoming) | 0;
      }
      position++;
    }
  }

  return clones;
}
