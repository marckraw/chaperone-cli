/**
 * comment-integrity: block comments a merge broke, in JavaScript and TypeScript files.
 *
 * A conflict between two changes that each add a documented declaration next to the other's is
 * easy to resolve into a broken comment: the resolution keeps both sides' text but loses one `/**`
 * or one `*\/`. Without its opener the rest of the comment is code, and the compiler stops at a
 * syntax error far from the cause. Without the first comment's `*\/` it is worse: the second
 * comment opens inside the first, the two read as one, and whatever lay between them disappears
 * into it with no error at all. This rule names each case at its line.
 */

import type { CheckResult, CommentIntegrityRule } from "../types.ts";
import type { RuleResult, RuleRunnerOptions } from "./types.ts";
import { type Comment, jsxEnabledFor, tokenize, type Token } from "../../utils/js-lexer.ts";
import { createLineIndex } from "../../utils/text.ts";
import { hasReadableComments } from "./utils/code-matches.ts";
import { findingMessage } from "./utils/findings.ts";
import { getRuleContext } from "./utils/rule-context.ts";

export interface CommentProblem {
  line: number;
  message: string;
  /** A comment that opens inside another: the line where the outer one opened */
  openedAt?: number;
}

/**
 * Every broken comment in a file's text. Strings, template literals, regular expressions and JSX
 * text may hold `/*` or a line starting with `*` without it meaning anything.
 */
export function findCommentProblems(
  content: string,
  filePath: string,
  knownComments?: readonly Comment[]
): CommentProblem[] {
  if (!content.includes("*")) return [];

  let comments: readonly Comment[];
  let lexedTokens: Token[] | null = null;
  if (knownComments !== undefined) {
    comments = knownComments;
  } else {
    const collected: Comment[] = [];
    lexedTokens = tokenize(content, { jsx: jsxEnabledFor(filePath), comments: collected });
    comments = collected;
  }

  const lines = createLineIndex(content);
  const problems: CommentProblem[] = [];

  for (let index = 0; index < comments.length; index++) {
    const comment = comments[index]!;
    if (!comment.block) continue;
    if (!comment.closed) {
      problems.push({
        line: lines.lineAt(comment.start),
        message: "a comment that never closes: a merge may have dropped its */",
      });
      continue;
    }
    // Fast skip: a nested opener requires another `/*` inside the comment body
    const firstNested = content.indexOf("/*", comment.start + 2);
    if (firstNested === -1 || firstNested >= comment.end) continue;

    // A line inside the comment that opens another one: the first comment's */ was lost.
    let nl = content.indexOf("\n", comment.start);
    while (nl !== -1 && nl < comment.end) {
      let at = nl + 1;
      while (at < comment.end) {
        const ch = content.charCodeAt(at);
        if (ch !== 32 && ch !== 9) break;
        at++;
      }
      if (at + 1 < comment.end && content.charCodeAt(at) === 47 /* / */ && content.charCodeAt(at + 1) === 42 /* * */) {
        const openedAt = lines.lineAt(comment.start);
        problems.push({
          line: lines.lineAt(nl + 1),
          message: `a comment opens inside the comment from line ${openedAt}: a merge may have dropped that one's */`,
          openedAt,
        });
      }
      nl = content.indexOf("\n", nl + 1);
    }
  }

  // Lines that read like a comment's middle but sit in code: its /** was lost. One problem per run.
  let nonCode: Array<readonly [number, number]> | null = null;
  const isCoveredByToken = (offset: number): boolean => {
    if (nonCode === null) {
      const tokens = lexedTokens ?? tokenize(content, { jsx: jsxEnabledFor(filePath) });
      nonCode = [];
      for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index]!;
        if (token.type !== "name" && token.type !== "punct" && token.type !== "number") {
          nonCode.push([token.start, token.end]);
        }
      }
      nonCode.sort((a, b) => a[0] - b[0]);
    }
    let low = 0;
    let high = nonCode.length - 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const [start, end] = nonCode[middle]!;
      if (offset < start) high = middle - 1;
      else if (offset >= end) low = middle + 1;
      else return true;
    }
    return false;
  };

  const length = content.length;
  let lineStart = 0;
  let line = 1;
  let commentCursor = 0;
  let previousWasOrphan = false;

  while (lineStart <= length) {
    let at = lineStart;
    while (at < length) {
      const ch = content.charCodeAt(at);
      if (ch !== 32 && ch !== 9) break;
      at++;
    }

    let orphan = false;
    if (at < length && content.charCodeAt(at) === 42 /* * */) {
      const next = at + 1 < length ? content.charCodeAt(at + 1) : 10;
      if (next === 32 || next === 9 || next === 47 /* / */ || next === 10 /* \n */) {
        while (commentCursor < comments.length && comments[commentCursor]!.end <= at) commentCursor++;
        const inComment = commentCursor < comments.length && comments[commentCursor]!.start <= at;
        if (!inComment && !isCoveredByToken(at)) {
          orphan = true;
        }
      }
    }

    if (orphan && !previousWasOrphan) {
      problems.push({
        line,
        message: "a comment's line with no comment open: a merge may have dropped the /** above it",
      });
    }
    previousWasOrphan = orphan;

    const lineEnd = content.indexOf("\n", at);
    if (lineEnd === -1) break;
    lineStart = lineEnd + 1;
    line += 1;
  }

  return problems.sort((a, b) => a.line - b.line);
}

export async function runCommentIntegrityRule(
  rule: CommentIntegrityRule,
  options: RuleRunnerOptions
): Promise<RuleResult> {
  const context = getRuleContext(options);
  const files = context.index.glob(rule.files, rule.exclude ?? []);
  const results: CheckResult[] = [];

  const inScope = context.inScope(files);
  await context.index.readAhead(inScope);
  for (const file of inScope) {
    const content = context.index.read(file);
    if (content === null || !content.includes("*")) continue;
    const knownComments = hasReadableComments(file) ? context.comments(file) : undefined;
    for (const problem of findCommentProblems(content, file, knownComments)) {
      results.push({
        file,
        line: problem.line,
        rule: `comment-integrity/${rule.id}`,
        message: findingMessage(rule.message, problem.message),
        severity: rule.severity,
        source: "custom",
        suggestion: "Compare the comment with both sides of the merge and restore the lost /** or */",
        ...(problem.openedAt === undefined
          ? {}
          : { context: { locations: [`${file}:${problem.openedAt}`, `${file}:${problem.line}`] } }),
      });
    }
  }

  return { ruleId: rule.id, results, filesChecked: files.length };
}

export function isCommentIntegrityRule(rule: unknown): rule is CommentIntegrityRule {
  // SAFETY: reads `type` of the non-null object checked just before, to compare it; a missing
  // `type` is undefined, which fails the comparison.
  return (
    typeof rule === "object" &&
    rule !== null &&
    (rule as CommentIntegrityRule).type === "comment-integrity"
  );
}
