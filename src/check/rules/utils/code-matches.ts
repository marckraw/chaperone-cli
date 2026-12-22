import { type Comment, jsxEnabledFor, tokenize } from "../../../utils/js-lexer.ts";
import { regexMatches } from "../../../utils/text.ts";

/** Where a rule's pattern looks: outside comments (the default), or in the whole file. */
export type PatternScope = "code" | "file";

const JAVASCRIPT = /\.[cm]?[jt]sx?$/i;

/** Whether comments can be found in this file: in JavaScript and TypeScript. */
export function hasReadableComments(filePath: string): boolean {
  return JAVASCRIPT.test(filePath);
}

/** The comments of a JavaScript or TypeScript file, in order. None for any other language. */
export function commentsOf(content: string, filePath: string): Comment[] {
  const comments: Comment[] = [];
  if (JAVASCRIPT.test(filePath)) tokenize(content, { jsx: jsxEnabledFor(filePath), comments });
  return comments;
}

/** Where a match is reported: its first character that isn't whitespace, as `^\s*` can start lines above. */
export function matchOffset(match: RegExpExecArray): number {
  const text = match[0];
  const leading = text.length - text.trimStart().length;
  return leading < text.length ? match.index + leading : match.index;
}

/**
 * The matches of a global regex that are not in a comment. The regex sees the whole file, so a
 * lookbehind can still ask for a comment. `comments` is called only once something matched: most
 * rules match nothing in most files, and those need no tokenizing.
 *
 * A match counts as in a comment when it starts in one, unless it runs past the end of a block
 * comment: code can follow on the same line. The search then goes on right after the comment, so
 * a match that began in a comment never hides one in the code below.
 */
export function* codeMatches(
  content: string,
  regex: RegExp,
  comments: () => readonly Comment[],
  options: { includeEmpty?: boolean } = {}
): Generator<RegExpExecArray> {
  let next = 0;
  for (const match of regexMatches(content, regex, options)) {
    const all = comments();
    const offset = matchOffset(match);
    while (next < all.length && (all[next]?.end ?? 0) <= offset) next++;
    const comment = all[next];
    const inComment =
      comment !== undefined && comment.start <= offset && (!comment.block || match.index + match[0].length <= comment.end);
    if (inComment) regex.lastIndex = comment.end;
    else yield match;
  }
}
