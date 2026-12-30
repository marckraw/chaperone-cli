import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import type { CommentIntegrityRule } from "../types.ts";
import { findCommentProblems, runCommentIntegrityRule } from "./comment-integrity.ts";

afterEach(cleanupProjects);

const lines = (content: string, file = "a.ts") =>
  findCommentProblems(content, file).map((problem) => problem.line);

describe("findCommentProblems", () => {
  test("passes documented code, plain comments and comment-like text in literals", () => {
    const content = [
      "/** A server event, by name. */",
      "export type Events = {",
      "  /**",
      "   * Someone posted a message. `/auth/*` is public.",
      "   */",
      '  "message.posted": { id: string };',
      "};",
      'const glob = "apps/web/src/**";',
      "const t = `",
      " * a markdown list in a template",
      "`;",
      "const re = /\\/\\*|[/*]/g;",
      "const area = width",
      "  *height;",
      "function* gen() {}",
    ].join("\n");
    assert.deepStrictEqual(findCommentProblems(content, "a.ts"), []);
  });

  test("names the first line of a comment whose /** a merge dropped, once", () => {
    const content = [
      "export type Events = {",
      "  /**",
      "   * A member set a channel's Meet room.",
      "   */",
      '  "channel.meet-room-set": { channelId: string };',
      "   * Someone added a reaction to a message.",
      "   */",
      '  "reaction.changed": { messageId: string };',
      "};",
    ].join("\n");
    assert.deepStrictEqual(findCommentProblems(content, "server-events.ts"), [
      {
        line: 6,
        message: "a comment's line with no comment open: a merge may have dropped the /** above it",
      },
    ]);
  });

  test("names a comment opening inside another, when a merge dropped the first one's */", () => {
    const content = [
      "/**",
      ' * "All files", a quiet row.',
      'export const allFilesLink = "mt-1";',
      "/**",
      " * The mark for unread mentions.",
      " */",
      'export const mentionMark = "size-5";',
    ].join("\n");
    const problems = findCommentProblems(content, "sidebar.styles.ts");
    assert.deepStrictEqual(problems.map((problem) => problem.line), [4]);
    assert.ok(problems[0]!.message.includes("inside the comment from line 1"));
  });

  test("names a comment that never closes", () => {
    assert.deepStrictEqual(lines("const a = 1;\n/**\n * Lost.\n"), [2]);
  });

  test("reads JSX: text, self-closing tags and comments in braces", () => {
    const content = [
      "export const Row = () => (",
      '  <p className="x">',
      "    It's here <Dot size=\"md\" /> {/* a note */}",
      "  </p>",
      ");",
      "/**",
      " * The next one.",
      " */",
      "export const Next = () => <Other value={x} />;",
    ].join("\n");
    assert.deepStrictEqual(lines(content, "row.tsx"), []);
  });

  test("handles orphan star at EOF and ignores star lines in template literals when given cached comments", () => {
    assert.deepStrictEqual(lines("const a = 1;\n *"), [2]);
    assert.deepStrictEqual(findCommentProblems("const t = `\n * item\n`;\n", "a.ts", []), []);
    assert.deepStrictEqual(findCommentProblems("const a = 1;\n * orphan\n", "a.ts", []).map((p) => p.line), [2]);
  });
});

describe("runCommentIntegrityRule", () => {
  test("reports each broken comment at its file and line", async () => {
    const RULE: CommentIntegrityRule = {
      type: "comment-integrity",
      id: "comments",
      severity: "error",
      files: "src/**/*.{ts,tsx}",
    };
    const cwd = makeProject({
      "src/ok.ts": "/** Fine. */\nexport const ok = 1;\n",
      "src/broken.ts": "export const a = 1;\n * lost opener\n */\nexport const b = 2;\n",
    });
    const result = await runCommentIntegrityRule(RULE, { cwd, include: [], exclude: [] });
    assert.strictEqual(result.filesChecked, 2);
    assert.deepStrictEqual(result.results.map(({ file, line, rule, message }) => ({ file, line, rule, message })), [
      {
        file: "src/broken.ts",
        line: 2,
        rule: "comment-integrity/comments",
        message: "A comment's line with no comment open: a merge may have dropped the /** above it",
      },
    ]);
  });

  test("a comment opened inside another lists both lines, and a custom message comes first", async () => {
    const RULE: CommentIntegrityRule = {
      type: "comment-integrity",
      id: "comments",
      severity: "error",
      files: "src/**/*.ts",
      message: "A merge broke a comment",
    };
    const cwd = makeProject({
      "src/a.ts": "/**\n * First.\n\nexport const a = 1;\n/**\n * Second.\n */\nexport const b = 2;\n",
    });
    const [problem] = (await runCommentIntegrityRule(RULE, { cwd, include: [], exclude: [] })).results;
    assertMatchObject(problem, { file: "src/a.ts", line: 5 });
    assert.strictEqual(problem!.message, "A merge broke a comment (a comment opens inside the comment from line 1: a merge may have dropped that one's */)");
    assert.deepStrictEqual(problem!.context?.locations, ["src/a.ts:1", "src/a.ts:5"]);
  });
});
