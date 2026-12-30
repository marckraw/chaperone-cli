/**
 * String literals in JavaScript / TypeScript source, for no-repeats of strings.
 *
 * A literal is a quoted string, a JSX attribute string (`className="..."`) or a template
 * literal without `${...}` (what one with substitutions holds is not known until it runs).
 * Module specifiers (`from "x"`, `import "x"`, `import("x")`, `require("x")`,
 * `declare module "x"`), directives (`"use client"`) and literals between
 * `chaperone-ignore-start` / `chaperone-ignore-end` comments never count.
 *
 * A context pattern narrows which literals count. It is matched against the code with every
 * comment, every literal's text and all JSX text blanked out, so it only ever finds code.
 * A match that ends with `(`, `[` or `{`, or is followed by one, opens a context that lasts
 * until the matching bracket: every literal inside counts (`cn(...)`, `className={...}`).
 * Any other match counts the literal right after it (`className="..."`).
 */

import { analyzeBrackets, type Token } from "../../../utils/js-lexer.ts";
import { regexMatches } from "../../../utils/text.ts";
import { CHAPERONE_IGNORE, createRangeCursor, ignoredRanges } from "./ignore-regions.ts";
import { type Lexed, lex } from "./lexed.ts";

export interface LiteralOccurrence {
  /** The literal's text, without its quotes */
  value: string;
  /** Offset of the opening quote */
  offset: number;
}

export interface LiteralScanOptions {
  /** Used to decide whether `<` can start JSX (not in .ts files) */
  path: string;
  /** The file's tokens, when they are there already */
  lexed?: Lexed;
  /** A global regex: only literals in its contexts count. Omit to count every literal. */
  context?: RegExp;
  /** Whether zero-length context matches count (lookarounds such as `(?<=className=)`) */
  includeEmptyContextMatches?: boolean;
}

export interface LiteralScan {
  literals: LiteralOccurrence[];
  /** How many times the context pattern matched (0 without one) */
  contextMatches: number;
}

function isLiteral(token: Token): boolean {
  return token.type === "string" || (token.type === "template" && !token.hasSubstitutions);
}

/** `from "x"`, `import "x"`, `import("x")`, `require("x")`, `declare module "x"` */
function isModuleSpecifier(tokens: readonly Token[], index: number): boolean {
  const previous = tokens[index - 1];
  if (previous?.type === "name") {
    return previous.value === "from" || previous.value === "import" || previous.value === "module";
  }
  if (previous?.type === "punct" && previous.value === "(") {
    const callee = tokens[index - 2];
    return callee?.type === "name" && (callee.value === "import" || callee.value === "require");
  }
  return false;
}

/** How many leading tokens form the directive prologue (`"use client";`, `'use strict'`) */
function directivePrologueLength(content: string, tokens: readonly Token[]): number {
  let index = 0;
  while (tokens[index]?.type === "string") {
    const next = tokens[index + 1];
    if (next === undefined) return index + 1;
    if (next.type === "punct" && next.value === ";") {
      index += 2;
      continue;
    }
    // ASI: a directive ends at a line break before the next statement
    const onNextLine = content.slice(tokens[index]!.end, next.start).includes("\n");
    if (onNextLine && (next.type === "name" || next.type === "string")) {
      index += 1;
      continue;
    }
    break;
  }
  return index;
}

const SPACE_BLOCK = " ".repeat(1024);

function repeatSpaces(length: number): string {
  return length <= SPACE_BLOCK.length ? SPACE_BLOCK.slice(0, length) : " ".repeat(length);
}

/** Replace every character in `content[from..to)` except `\n` with a space. */
function blankSpan(content: string, from: number, to: number): string {
  if (from >= to) return "";
  let nl = content.indexOf("\n", from);
  if (nl === -1 || nl >= to) return repeatSpaces(to - from);
  let out = "";
  let cursor = from;
  while (nl !== -1 && nl < to) {
    if (nl > cursor) out += repeatSpaces(nl - cursor);
    out += "\n";
    cursor = nl + 1;
    nl = content.indexOf("\n", cursor);
  }
  if (cursor < to) out += repeatSpaces(to - cursor);
  return out;
}

/** Whether every character in `content[from..to)` is already space (32) or newline (10). */
function isOnlySpacesAndNewlines(content: string, from: number, to: number): boolean {
  for (let index = from; index < to; index++) {
    const code = content.charCodeAt(index);
    if (code !== 32 && code !== 10) return false;
  }
  return true;
}

/**
 * The code with comments, literal text, regex bodies and JSX text blanked to spaces
 * (line breaks kept), so offsets still line up with `content`.
 */
function codeOnly(content: string, tokens: readonly Token[], hasOutOfOrder: boolean): string {
  if (content.length === 0) return "";
  const chunks: string[] = [];
  let runStart = 0;
  let prevEnd = 0;

  const keepSpan = (start: number, end: number): void => {
    if (start < prevEnd) return;
    if (start > prevEnd && !isOnlySpacesAndNewlines(content, prevEnd, start)) {
      if (prevEnd > runStart) chunks.push(content.slice(runStart, prevEnd));
      chunks.push(blankSpan(content, prevEnd, start));
      runStart = start;
    }
    prevEnd = end;
  };

  if (!hasOutOfOrder) {
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!;
      switch (token.type) {
        case "name":
        case "punct":
        case "number":
          keepSpan(token.start, token.end);
          break;
        case "string":
        case "template":
          // Keep the delimiters so a pattern can anchor on them
          keepSpan(token.start, token.start + 1);
          if (token.end - 1 > token.start) keepSpan(token.end - 1, token.end);
          break;
        default:
          break;
      }
    }
  } else {
    // Only template literals with `${...}` have an opening backtick earlier than preceding tokens.
    // Collect and sort just those opening offsets, then merge them in one linear pass.
    const openTicks: number[] = [];
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!;
      if (token.type === "template" && token.hasSubstitutions) openTicks.push(token.start);
    }
    openTicks.sort((a, b) => a - b);
    let tickIndex = 0;
    const flushTicksBefore = (limit: number): void => {
      while (tickIndex < openTicks.length && openTicks[tickIndex]! < limit) {
        const tick = openTicks[tickIndex++]!;
        keepSpan(tick, tick + 1);
      }
    };

    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!;
      switch (token.type) {
        case "name":
        case "punct":
        case "number":
          flushTicksBefore(token.start);
          keepSpan(token.start, token.end);
          break;
        case "string":
          flushTicksBefore(token.start);
          keepSpan(token.start, token.start + 1);
          if (token.end - 1 > token.start) keepSpan(token.end - 1, token.end);
          break;
        case "template":
          if (token.hasSubstitutions) {
            if (token.end - 1 > token.start) {
              flushTicksBefore(token.end - 1);
              keepSpan(token.end - 1, token.end);
            }
          } else {
            flushTicksBefore(token.start);
            keepSpan(token.start, token.start + 1);
            if (token.end - 1 > token.start) keepSpan(token.end - 1, token.end);
          }
          break;
        default:
          break;
      }
    }
    flushTicksBefore(content.length);
  }

  if (prevEnd < content.length && !isOnlySpacesAndNewlines(content, prevEnd, content.length)) {
    if (prevEnd > runStart) chunks.push(content.slice(runStart, prevEnd));
    chunks.push(blankSpan(content, prevEnd, content.length));
  } else if (runStart < content.length) {
    if (chunks.length === 0 && runStart === 0) return content;
    chunks.push(content.slice(runStart));
  }

  return chunks.join("");
}

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isOpenerCode(code: number): boolean {
  return code === 40 /* ( */ || code === 91 /* [ */ || code === 123 /* { */;
}

/** First non-jsx-text token starting at `offset` when `tokens` is in ascending start order. */
function findTokenAtSorted(tokens: readonly Token[], offset: number): number | undefined {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (tokens[mid]!.start < offset) low = mid + 1;
    else high = mid;
  }
  while (low < tokens.length && tokens[low]!.start === offset) {
    if (tokens[low]!.type !== "jsx-text") return low;
    low++;
  }
  return undefined;
}

/**
 * Which tokens are inside a context of `pattern`: a Uint8Array with 1 for every token index
 * that counts, or null when `pattern` matched nowhere.
 */
function contextMask(
  content: string,
  tokens: readonly Token[],
  pattern: RegExp,
  includeEmpty: boolean
): { mask: Uint8Array | null; matches: number } {
  let hasOutOfOrder = false;
  for (let index = 1; index < tokens.length; index++) {
    if (tokens[index]!.start < tokens[index - 1]!.start) {
      hasOutOfOrder = true;
      break;
    }
  }

  const code = codeOnly(content, tokens, hasOutOfOrder);
  let mask: Uint8Array | null = null;
  let partner: Int32Array | null = null;
  let depth: Int32Array | null = null;
  let tokenAtMap: Map<number, number> | null = null;
  let matches = 0;

  const lookupToken = (offset: number): number | undefined => {
    if (!hasOutOfOrder) return findTokenAtSorted(tokens, offset);
    if (!tokenAtMap) {
      tokenAtMap = new Map<number, number>();
      for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index]!;
        if (token.type !== "jsx-text" && !tokenAtMap.has(token.start)) tokenAtMap.set(token.start, index);
      }
    }
    return tokenAtMap.get(offset);
  };

  for (const match of regexMatches(code, pattern, { includeEmpty })) {
    matches++;
    mask ??= new Uint8Array(tokens.length);
    const end = match.index + match[0].length;
    let opener = -1;
    if (match[0].length > 0 && isOpenerCode(code.charCodeAt(end - 1))) {
      opener = end - 1;
    } else {
      let at = end;
      while (at < code.length && isSpace(code.charCodeAt(at))) at++;
      if (at < code.length && isOpenerCode(code.charCodeAt(at))) {
        opener = at;
      } else {
        const index = lookupToken(at);
        if (index !== undefined) mask[index] = 1;
        continue;
      }
    }

    const open = lookupToken(opener);
    if (open === undefined) continue;
    if (!partner) {
      partner = analyzeBrackets(tokens).partner;
      depth = new Int32Array(tokens.length + 1);
    }
    const close = partner[open]! === -1 ? tokens.length : partner[open]!;
    depth![open + 1]! += 1;
    depth![close]! -= 1;
  }

  if (mask && depth) {
    let inside = 0;
    for (let index = 0; index < tokens.length; index++) {
      inside += depth[index]!;
      if (inside > 0) mask[index] = 1;
    }
  }
  return { mask, matches };
}

/**
 * The literals in one file that count, in source order.
 */
export function findLiterals(content: string, options: LiteralScanOptions): LiteralScan {
  const { tokens, comments } = options.lexed ?? lex(content, options.path);

  let mask: Uint8Array | null = null;
  let contextMatches = 0;
  if (options.context) {
    const result = contextMask(content, tokens, options.context, options.includeEmptyContextMatches ?? true);
    mask = result.mask;
    contextMatches = result.matches;
    if (contextMatches === 0) return { literals: [], contextMatches: 0 };
  }

  const ranges = ignoredRanges(content, comments, [CHAPERONE_IGNORE]);
  const ignored = ranges.length > 0 ? createRangeCursor(ranges) : null;
  const prologue = directivePrologueLength(content, tokens);

  const literals: LiteralOccurrence[] = [];
  for (let index = prologue; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (!isLiteral(token)) continue;
    if (mask && mask[index] !== 1) continue;
    if (isModuleSpecifier(tokens, index)) continue;
    if (ignored && ignored(token.start)) continue;
    literals.push({ value: token.value, offset: token.start });
  }
  return { literals, contextMatches };
}

/**
 * A literal as it is compared: trimmed, whitespace collapsed to single spaces.
 */
export function normalizeLiteral(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/**
 * The key two literals share when they are the same: the normalized text, or with
 * `ignoreOrder` its distinct whitespace-separated tokens, sorted. `tokens` is how many
 * tokens the key has.
 */
export function literalKey(normalized: string, ignoreOrder: boolean): { key: string; tokens: number } {
  if (normalized === "") return { key: "", tokens: 0 };
  const parts = normalized.split(" ");
  if (!ignoreOrder) return { key: normalized, tokens: parts.length };
  const distinct = [...new Set(parts)].sort();
  return { key: distinct.join(" "), tokens: distinct.length };
}
