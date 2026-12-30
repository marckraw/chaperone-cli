import { type Comment, jsxEnabledFor, type Token, tokenize } from "../../../utils/js-lexer.ts";

/** A file as tokens, with what is inside JSX, and the comments between them. */
export interface Lexed {
  tokens: readonly Token[];
  comments: readonly Comment[];
}

export function lex(content: string, path: string): Lexed {
  const comments: Comment[] = [];
  return { tokens: tokenize(content, { jsx: jsxEnabledFor(path), jsxContents: true, comments }), comments };
}
