import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import { validateRule } from "../config-schema.ts";
import type { RegexRule } from "../types.ts";
import { resolveRegexFlags, runRegexRule } from "./regex.ts";

afterEach(cleanupProjects);

const OPTIONS = { include: [], exclude: [] };

function rule(overrides: Partial<RegexRule>): RegexRule {
  return {
    type: "regex",
    id: "test",
    severity: "error",
    files: "src/**/*.ts",
    pattern: "TODO", in: "file",
    message: "No TODOs",
    ...overrides,
  };
}

describe("runRegexRule", () => {
  test("mustMatch does not produce false positives across multi-file globs", async () => {
    const cwd = makeProject();
    const files = [
      ["apps/api/src/modules/a/a.route.ts", "operationId\noperationId\noperationId\n"],
      ["apps/api/src/modules/b/b.route.ts", "operationId\noperationId\noperationId\noperationId\n"],
      ["apps/api/src/modules/c/c.route.ts", "operationId\noperationId\noperationId\noperationId\noperationId\n"],
      ["apps/api/src/modules/d/d.route.ts", "operationId\noperationId\noperationId\n"],
      ["apps/api/src/modules/e/e.route.ts", "operationId\noperationId\noperationId\noperationId\n"],
      ["apps/api/src/modules/me/me.route.ts", "operationId\n"],
      ["apps/api/src/modules/task-activity/task-activity.route.ts", "operationId\n"],
    ] as const;

    for (const [file, content] of files) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), content);
    }

    const result = await runRegexRule(
      rule({ files: "apps/api/src/modules/*/*.route.ts", pattern: "operationId", mustMatch: true }),
      { cwd, ...OPTIONS }
    );

    assert.strictEqual(result.results.length, 0);
  });

  test("^ and $ match per line by default", async () => {
    const cwd = makeProject({
      "src/a.ts": 'import { x } from "./x";\n\nexport default function A() {}\n',
    });

    const result = await runRegexRule(rule({ pattern: "^\\s*export\\s+default\\b" }), { cwd, ...OPTIONS });

    assert.strictEqual(result.results.length, 1);
    assertMatchObject(result.results[0], { line: 3, column: 1 });
    assert.strictEqual(result.results[0]!.context?.matchedText, "export default");
  });

  test("flags replace the default, so an empty string anchors ^ to the start of the file", async () => {
    const cwd = makeProject({ "src/a.ts": "const a = 1;\nexport default a;\n" });

    const result = await runRegexRule(rule({ pattern: "^export default", flags: "" }), { cwd, ...OPTIONS });
    assert.strictEqual(result.results.length, 0);
  });

  test("custom flags such as i are honoured", async () => {
    const cwd = makeProject({ "src/a.ts": "// todo: later\n" });
    const result = await runRegexRule(rule({ flags: "im" }), { cwd, ...OPTIONS });
    assert.strictEqual(result.results.length, 1);
  });

  test("a pattern that matches the empty string terminates and reports only real matches", async () => {
    const cwd = makeProject({ "src/a.ts": "const a = 1; // TODO fix\nconst b = 2;\n" });

    const result = await runRegexRule(rule({ pattern: "TODO|", in: "file" }), { cwd, ...OPTIONS });

    assert.strictEqual(result.results.length, 1);
    assert.strictEqual(result.results[0]!.context?.matchedText, "TODO");
  });

  test("zero-length matches do not satisfy mustMatch", async () => {
    const cwd = makeProject({ "src/a.ts": "const a = 1;\n" });
    const result = await runRegexRule(rule({ pattern: "TODO|", in: "file", mustMatch: true }), { cwd, ...OPTIONS });
    assert.strictEqual(result.results.length, 1);
    assertMatchObject(result.results[0]!.context, { actualValue: "no match" });
  });

  test("reports every match with line, column and surrounding lines", async () => {
    const cwd = makeProject({ "src/a.ts": "one\r\n// TODO a\r\nthree TODO\r\n" });
    const result = await runRegexRule(rule({}), { cwd, ...OPTIONS });

    assert.deepStrictEqual(result.results.map((entry) => [entry.line, entry.column]), [
      [2, 4],
      [3, 7],
    ]);
    assert.deepStrictEqual(result.results[0]!.context?.surroundingLines, ["  1 | one", "> 2 | // TODO a", "  3 | three TODO"]);
  });

  test("reportOnce reports the first match per file", async () => {
    const cwd = makeProject({ "src/a.ts": "TODO\nTODO\n" });
    const result = await runRegexRule(rule({ reportOnce: true }), { cwd, ...OPTIONS });
    assert.strictEqual(result.results.length, 1);
  });

  test("forbidden: true behaves like mustMatch: false", async () => {
    const cwd = makeProject({ "src/a.ts": "TODO\n" });
    const result = await runRegexRule(rule({ forbidden: true }), { cwd, ...OPTIONS });
    assert.strictEqual(result.results.length, 1);
  });

  test("reports how many files the glob selected", async () => {
    const cwd = makeProject({ "src/a.ts": "", "src/b.ts": "", "lib/c.ts": "" });
    assert.strictEqual((await runRegexRule(rule({}), { cwd, ...OPTIONS })).filesChecked, 2);
  });
});

describe("regex rule validation", () => {
  const base = { type: "regex", id: "r", severity: "error", files: "src/**", pattern: "x", message: "m" };

  test("resolveRegexFlags adds g, strips y and defaults to m", () => {
    assert.strictEqual(resolveRegexFlags(undefined), "mg");
    assert.strictEqual(resolveRegexFlags(""), "g");
    assert.strictEqual(resolveRegexFlags("iy"), "ig");
  });

  test("rejects unsupported flags", () => {
    const [error] = validateRule({ ...base, flags: "mx" }, "c", []).diagnostics;
    assert.strictEqual(error!.level, "error");
    assert.ok(error!.message.includes("unsupported flag"));
  });

  test("warns when a pattern can match the empty string", () => {
    const [warning] = validateRule({ ...base, pattern: "TODO|", in: "file" }, "c", []).diagnostics;
    assert.strictEqual(warning!.level, "warning");
    assert.ok(warning!.message.includes("can match an empty string"));
  });

  test("validates the pattern with the rule's flags", () => {
    const [error] = validateRule({ ...base, pattern: "\\p{L", flags: "u" }, "c", []).diagnostics;
    assert.ok(error!.message.includes("not a valid regular expression"));
  });
});

describe("runRegexRule: zero-length matches", () => {
  test("lookahead-only patterns report their matches", async () => {
    const cwd = makeProject({ "src/a.ts": "const a = 1;\nconsole.log(a);\n" });
    const result = await runRegexRule(rule({ pattern: "(?=console\\.log)" }), { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results.map((entry) => [entry.line, entry.context?.matchedText]), [[2, "console.log(a);"]]);

    const required = await runRegexRule(rule({ pattern: "(?=console\\.log)", mustMatch: true }), { cwd, ...OPTIONS });
    assert.deepStrictEqual(required.results, []);
  });
});

describe("comments", () => {
  const CALL = { pattern: "\\bfetch\\s*\\(", message: "No fetch", in: undefined };

  async function linesOf(file: string, content: string, overrides: Partial<RegexRule> = {}): Promise<(number | undefined)[]> {
    const cwd = makeProject({ [file]: content });
    const result = await runRegexRule(rule({ files: "src/**/*", ...CALL, ...overrides }), { cwd, ...OPTIONS });
    return result.results.map((one) => one.line);
  }

  test("skips line, block, doc and JSX comments, and a comment after code", async () => {
    const content = [
      "// fetch(1)",
      "/* fetch(2) */",
      "/**",
      " * fetch(4)",
      " */",
      "const a = 1; // fetch(6)",
      "export const App = () => <div>{/* fetch(7) */}</div>;",
      "fetch(8);",
    ].join("\n");
    assert.deepEqual(await linesOf("src/a.tsx", content), [8]);
  });

  test("still finds code after a comment, and next to // in a string", async () => {
    const content = ["/* fetch(1) */ fetch(1);", "const url = 'https://x.test'; fetch(url);", "`// ${fetch(3)}`;"].join("\n");
    assert.deepEqual(await linesOf("src/a.ts", content), [1, 2, 3]);
  });

  test("a match that starts in a line comment does not hide the code below", async () => {
    const content = ["// invoke this with care", "invoke(token);"].join("\n");
    assert.deepEqual(await linesOf("src/a.ts", content, { pattern: "\\binvoke\\b[^;]*token" }), [2]);
  });

  test("reports a match that runs out of a block comment into code", async () => {
    assert.deepEqual(await linesOf("src/a.ts", "/* why */ fetch(1);", { pattern: "^.*fetch\\(" }), [1]);
  });

  test("a lookbehind can still ask for a comment", async () => {
    const content = ["// raw: a form needs it", "raw();", "raw();"].join("\n");
    assert.deepEqual(await linesOf("src/a.ts", content, { pattern: "(?<!// raw: [^\\n]*\\n)\\braw\\(" }), [3]);
  });

  test('"in": "file" looks in comments too', async () => {
    assert.deepEqual(await linesOf("src/a.ts", "// fetch(1)\nfetch(2);", { in: "file" }), [1, 2]);
  });

  test("a commented-out line does not satisfy mustMatch", async () => {
    assert.equal((await linesOf("src/a.ts", "// fetch(1)", { mustMatch: true })).length, 1);
    assert.equal((await linesOf("src/a.ts", "// fetch(1)\nfetch(2);", { mustMatch: true })).length, 0);
    assert.equal((await linesOf("src/a.ts", "// fetch(1)", { mustMatch: true, in: "file" })).length, 0);
  });

  test("files in other languages are matched whole", async () => {
    assert.deepEqual(await linesOf("src/a.css", "/* fetch(1) */"), [1]);
  });

  test("warns about a pattern that only a comment can match, unless in is set", () => {
    const warnings = (pattern: string, scope?: "code" | "file") =>
      validateRule(rule({ pattern, in: scope }), "c", []).diagnostics.filter((one) => one.message.includes("looks for a comment"));
    for (const pattern of ["TODO", "\\b(?:TODO|FIXME)\\b", "//\\s*eslint", "\\/\\/ x", "/\\*", "@ts-ignore", "^\\s*biome-ignore"]) {
      assert.equal(warnings(pattern).length, 1, pattern);
      assert.equal(warnings(pattern, "file").length, 0, pattern);
    }
    for (const pattern of ["\\bfetch\\(", "TODOS_TABLE", "https://", "(?<!//[^\\n]*)fetch"]) assert.equal(warnings(pattern).length, 0, pattern);
  });
});
