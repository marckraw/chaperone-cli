import type { Comment } from "../../../utils/js-lexer.ts";

/** A comment as people read it: lines of `//` under each other are one. */
export interface CommentText {
  start: number;
  /** Its lines, without the comment signs. Never empty. */
  lines: string[];
}

function withoutSigns(raw: string, block: boolean): string[] {
  if (!block) return [raw.slice(2).trim()];
  const lines = raw
    .replace(/^\/\*\*?|\*+\/$/g, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*+/, "").trim())
    .filter((line) => line !== "");
  return lines.length > 0 ? lines : [""];
}

export function commentTexts(content: string, comments: readonly Comment[]): CommentText[] {
  const texts: CommentText[] = [];
  let previousEnd: number | null = null;
  for (const comment of comments) {
    const lines = withoutSigns(content.slice(comment.start, comment.end), comment.block);
    const last = texts.at(-1);
    if (!comment.block && last && previousEnd !== null && /^\r?\n?[ \t]*$/.test(content.slice(previousEnd, comment.start))) {
      last.lines.push(...lines);
    } else {
      texts.push({ start: comment.start, lines });
    }
    const lineStart = content.lastIndexOf("\n", comment.start - 1) + 1;
    const aloneOnItsLine = content.slice(lineStart, comment.start).trim() === "";
    previousEnd = !comment.block && aloneOnItsLine ? comment.end : null;
  }
  return texts;
}

/**
 * Whether a comment is one of those `allowed` names. What it says before that isn't: in
 * "// Sorts the list.\n// @ts-expect-error old types" the first line is a comment of its own.
 */
export function isAllowedComment({ lines }: CommentText, allowed: readonly RegExp[]): boolean {
  return allowed.some((regex) => regex.test(lines[0] ?? ""));
}
