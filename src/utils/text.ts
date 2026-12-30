/**
 * Text helpers: fast offset → line/column lookups and safe regex iteration.
 */

export interface LineIndex {
  /** 1-based line number of a character offset */
  lineAt(offset: number): number;
  /** 1-based column of a character offset */
  columnAt(offset: number): number;
  /** Text of a 1-based line (without the line break) */
  line(lineNumber: number): string;
  readonly lineCount: number;
}

/** The line breaks are found on the first question: most rules find nothing in most files, and never ask. */
export function createLineIndex(content: string): LineIndex {
  let found: number[] | undefined;
  const lineStarts = (): number[] => (found ??= findLineStarts(content));

  const lineAt = (offset: number): number => {
    const starts = lineStarts();
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >>> 1;
      if (starts[middle]! <= offset) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return low + 1;
  };

  return {
    lineAt,
    columnAt: (offset) => offset - lineStarts()[lineAt(offset) - 1]! + 1,
    line: (lineNumber) => {
      const starts = lineStarts();
      const start = starts[lineNumber - 1];
      if (start === undefined) return "";
      const end = starts[lineNumber] ?? content.length + 1;
      return content.slice(start, end - 1).replace(/\r$/, "");
    },
    get lineCount() {
      return lineStarts().length;
    },
  };
}

function findLineStarts(content: string): number[] {
  const starts = [0];
  let nl = content.indexOf("\n");
  while (nl !== -1) {
    starts.push(nl + 1);
    nl = content.indexOf("\n", nl + 1);
  }
  return starts;
}

/**
 * Number of lines in a file: a trailing newline does not start a new line,
 * and an empty file has zero lines.
 */
export function countLines(content: string): number {
  const length = content.length;
  if (length === 0) return 0;
  let lines = 1;
  const last = length - 1;
  let nl = content.indexOf("\n");
  while (nl !== -1 && nl < last) {
    lines++;
    nl = content.indexOf("\n", nl + 1);
  }
  return lines;
}

/**
 * Iterate the matches of a global regex without ever looping forever on a
 * zero-length match. Zero-length matches are skipped unless `includeEmpty` is set.
 */
export function* regexMatches(
  content: string,
  regex: RegExp,
  options: { includeEmpty?: boolean } = {}
): Generator<RegExpExecArray> {
  if (!regex.global) {
    throw new Error("regexMatches requires a global regex");
  }
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    if (match[0] === "") {
      regex.lastIndex = advanceIndex(content, regex.lastIndex, regex.unicode || regex.flags.includes("v"));
      if (!options.includeEmpty) continue;
    }
    yield match;
  }
}

/**
 * Iterate the non-empty matches of a global regex.
 * Zero-length matches are skipped (and never cause an infinite loop).
 */
export function nonEmptyMatches(content: string, regex: RegExp): Generator<RegExpExecArray> {
  return regexMatches(content, regex, { includeEmpty: false });
}

/**
 * Whether a pattern can match the empty string (e.g. "TODO|"): it would match at
 * every position, so its zero-length matches are noise.
 */
export function matchesEmptyString(regex: RegExp): boolean {
  return new RegExp(regex.source, regex.flags.replace(/[gy]/g, "")).test("");
}

function advanceIndex(content: string, index: number, unicode: boolean): number {
  if (!unicode || index + 1 >= content.length) return index + 1;
  const code = content.charCodeAt(index);
  if (code >= 0xd800 && code <= 0xdbff) {
    const next = content.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) return index + 2;
  }
  return index + 1;
}

/**
 * Shorten long text for display.
 */
export function truncate(text: string, maxLength = 200): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}

/** The regex in a text that is one, between slashes: "/^a/". Null for any other text. */
export function slashedRegex(text: string): string | null {
  return text.length > 2 && text.startsWith("/") && text.endsWith("/") ? text.slice(1, -1) : null;
}
