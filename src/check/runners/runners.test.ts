import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import type { ExecResult } from "../../utils/process.ts";
import { DEFAULT_CONFIG } from "../types.ts";
import { interpretESLintRun, parseESLintOutput } from "./eslint.ts";
import { runAllTools } from "./index.ts";
import { interpretPrettierRun, parsePrettierOutput } from "./prettier.ts";
import { checksNothing, interpretTypeScriptRun, parseTypeScriptOutput } from "./typescript.ts";

afterEach(cleanupProjects);

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "__fixtures__", name), "utf-8");

const exec = (partial: Partial<ExecResult>): ExecResult => ({ stdout: "", stderr: "", exitCode: 0, ...partial });

describe("typescript runner", () => {
  test("parses located diagnostics and appends continuation lines", () => {
    const results = parseTypeScriptOutput(fixture("tsc-errors.txt"));
    assert.strictEqual(results.length, 3);
    assertMatchObject(results[0], {
      file: "src/a.ts",
      line: 1,
      column: 14,
      rule: "typescript/TS2322",
      severity: "error",
    });
    assert.ok(results[2]!.message.includes("The types of 'x.y' are incompatible"));
    assert.ok(results[2]!.message.includes("Type 'string' is not assignable to type 'number'."));
  });

  test("parses global diagnostics such as TS18003", () => {
    const run = interpretTypeScriptRun(exec({ stdout: fixture("tsc-no-inputs.txt"), exitCode: 2 }), "tsc --noEmit");
    assert.strictEqual(run.success, false);
    assert.strictEqual(run.results.length, 1);
    assertMatchObject(run.results[0], { rule: "typescript/TS18003", severity: "error", file: "tsconfig.json" });
  });

  test("fails closed when tsc exits non-zero without diagnostics", () => {
    const run = interpretTypeScriptRun(
      exec({ stderr: "RangeError: Maximum call stack size exceeded", exitCode: 1 }),
      "tsc --noEmit"
    );
    assert.strictEqual(run.success, false);
    assert.ok(run.error!.includes("exited with code 1 without reporting any diagnostics"));
    assertMatchObject(run.results[0], { rule: "typescript/runner-error", severity: "error" });
    assert.ok(run.results[0]!.context?.commandOutput!.includes("Maximum call stack"));
  });

  test("passes on a clean exit", () => {
    assert.strictEqual(interpretTypeScriptRun(exec({}), "tsc").success, true);
  });
});

describe("eslint runner", () => {
  test("parses JSON output, including fatal parse errors", () => {
    const issues = parseESLintOutput(fixture("eslint-issues.json"), "/project");
    assert.deepStrictEqual(issues?.map((result) => [result.file, result.rule, result.severity]), [
      ["src/a.js", "eslint/no-unused-vars", "error"],
      ["src/a.js", "eslint/no-console", "warning"],
    ]);

    const withParseError = parseESLintOutput(fixture("eslint-parse-error.json"), "/project");
    assert.strictEqual(withParseError?.some((result) => result.rule === "eslint/parse-error" && result.severity === "error"), true);
  });

  test("reads its output as ESLint's, field by field, as it always has", () => {
    const warning = '[{ "filePath": "/project/src/a.js", "messages": [{ "ruleId": "example", "severity": 1 }] }]';
    const results = parseESLintOutput(warning, "/project");
    assert.strictEqual(results!.length, 1);
    assertMatchObject(results?.[0], { file: "src/a.js", rule: "eslint/example", severity: "warning" });
    const run = interpretESLintRun(exec({ stdout: warning }), "/project", "eslint --format json .");
    assert.deepStrictEqual(run.results.map((result) => [result.rule, result.severity]), [["eslint/example", "warning"]]);
    assert.deepStrictEqual(parseESLintOutput('[{ "filePath": "/project/a.js" }]', "/project"), []);
    assert.throws(() => parseESLintOutput("[{}]", "/project"));
  });

  test("fails closed on a configuration crash (exit code 2)", () => {
    const run = interpretESLintRun(
      exec({ stderr: fixture("eslint-config-crash.stderr.txt"), exitCode: 2 }),
      "/project",
      "eslint --format json ."
    );
    assert.strictEqual(run.success, false);
    assert.ok(run.error!.includes("exited with code 2"));
    assert.ok(run.results[0]!.context?.commandOutput!.includes("Cannot find package 'eslint-plugin-does-not-exist'"));
  });

  test("fails closed on unparseable output", () => {
    const run = interpretESLintRun(exec({ stdout: "not json", exitCode: 1 }), "/project", "eslint");
    assert.ok(run.error!.includes("could not be parsed"));
  });

  test("reports issues on exit code 1", () => {
    const run = interpretESLintRun(exec({ stdout: fixture("eslint-issues.json"), exitCode: 1 }), "/project", "eslint");
    assert.strictEqual(run.error, undefined);
    assert.strictEqual(run.results.length, 2);
    assert.strictEqual(run.success, false);
  });
});

describe("prettier runner", () => {
  test("reads Prettier 3 [warn] lines from stderr", () => {
    const cwd = makeProject({ "src/ugly.ts": "const   a =1\n" });
    const run = interpretPrettierRun(
      exec({ stdout: "Checking formatting...\n", stderr: fixture("prettier-unformatted.stderr.txt"), exitCode: 1 }),
      cwd,
      "prettier --check ."
    );
    assert.deepStrictEqual(run.results, [
      {
        file: "src/ugly.ts",
        rule: "prettier/format",
        message: "File is not formatted according to Prettier rules",
        severity: "warning",
        source: "prettier",
        fixable: true,
      },
    ]);
  });

  test("reports syntax errors as errors", () => {
    const cwd = makeProject({ "src/broken.ts": "const = ;\n", "src/ugly.ts": "const   a =1\n" });
    const run = interpretPrettierRun(
      exec({
        stdout: fixture("prettier-syntax-error.stdout.txt"),
        stderr: fixture("prettier-syntax-error.stderr.txt"),
        exitCode: 2,
      }),
      cwd,
      "prettier --check ."
    );
    assert.deepStrictEqual(run.results.map((result) => [result.file, result.rule, result.severity]), [
      ["src/broken.ts", "prettier/syntax-error", "error"],
      ["src/ugly.ts", "prettier/format", "warning"],
    ]);
  });

  test("reads coloured output, as Prettier prints it in CI, like plain output", () => {
    const cwd = makeProject({ "src/broken.ts": "const = ;\n", "src/ugly.ts": "const   a =1\n" });
    const plain = fixture("prettier-syntax-error.stderr.txt");
    const coloured = plain
      .replaceAll("[warn]", "[\x1b[33mwarn\x1b[39m]")
      .replaceAll("[error]", "[\x1b[31merror\x1b[39m]");
    assert.notStrictEqual(coloured, plain);
    assert.strictEqual(parsePrettierOutput(plain, cwd).length, 2);
    assert.deepStrictEqual(parsePrettierOutput(coloured, cwd), parsePrettierOutput(plain, cwd));
  });

  test("fails closed when Prettier exits 2 without naming a file", () => {
    const cwd = makeProject();
    const run = interpretPrettierRun(
      exec({ stderr: fixture("prettier-no-match.stderr.txt"), exitCode: 2 }),
      cwd,
      "prettier --check ."
    );
    assert.strictEqual(run.success, false);
    assert.strictEqual(run.results[0]!.rule, "prettier/runner-error");
  });

  test("still understands bare paths from older Prettier versions", () => {
    const cwd = makeProject({ "a.ts": "" });
    assert.strictEqual(parsePrettierOutput("Checking formatting...\na.ts\n", cwd).length, 1);
  });
});

describe("runAllTools", () => {
  test("reports why each runner was skipped", async () => {
    const cwd = makeProject({ "src/a.ts": "" });
    const config = {
      ...DEFAULT_CONFIG,
      rules: { ...DEFAULT_CONFIG.rules, prettier: { enabled: false } },
    };
    const { summaries, results } = await runAllTools(config, { cwd });

    assert.deepStrictEqual(results, []);
    assert.deepStrictEqual(summaries.map((runner) => [runner.name, runner.status]), [
      ["typescript", "skipped"],
      ["eslint", "skipped"],
      ["prettier", "skipped"],
    ]);
    assert.ok(summaries[0]!.reason!.includes("no tsconfig.json"));
    assert.ok(summaries[1]!.reason!.includes("no ESLint config"));
    assert.ok(summaries[2]!.reason!.includes("disabled in config"));
  });

  test("detects TypeScript ESLint configs (eslint.config.ts/.mts/.cts)", async () => {
    for (const name of ["eslint.config.ts", "eslint.config.mts", "eslint.config.cts"]) {
      const cwd = makeProject({ [name]: "export default [];\n" });
      const { summaries } = await runAllTools(DEFAULT_CONFIG, { cwd });
      const eslint = summaries.find((runner) => runner.name === "eslint")!;
      assert.ok(!(eslint.reason ?? "").includes("no ESLint config"));
    }
  });
});

describe("typescript runner: solution-style configs", () => {
  test("a tsconfig with only references is skipped with the reason instead of passing", async () => {
    const cwd = makeProject({
      "tsconfig.json": '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
    });
    const { summaries } = await runAllTools(DEFAULT_CONFIG, { cwd });
    assert.strictEqual(summaries[0]!.status, "skipped");
    assert.ok(summaries[0]!.reason!.includes("would check nothing"));
  });

  test("checksNothing respects an explicit -p argument", () => {
    const solution = '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }';
    assert.strictEqual(checksNothing(solution), true);
    assert.strictEqual(checksNothing(solution, ["-p", "tsconfig.app.json"]), false);
    assert.strictEqual(checksNothing('{ "include": ["src"] }'), false);
    assert.strictEqual(checksNothing('{ "extends": "./base.json", "files": [], "references": [{ "path": "./a" }] }'), false);
  });

  test("a tsconfig.json holding null fails the check, even where tsc would not run", () => {
    assert.throws(() => checksNothing("null"));
    assert.strictEqual(checksNothing("[]"), false);
    assert.strictEqual(checksNothing('"text"'), false);
  });
});

describe("eslint runner: exit code 1 with only warnings", () => {
  test("fails the check (e.g. --max-warnings 0)", () => {
    const warningsOnly = JSON.stringify([
      { filePath: "/project/src/a.js", messages: [{ ruleId: "no-console", severity: 1, message: "x", line: 1, column: 1 }] },
    ]);
    const run = interpretESLintRun(exec({ stdout: warningsOnly, exitCode: 1 }), "/project", "eslint --max-warnings 0");
    assert.deepStrictEqual(run.results.map((result) => [result.rule, result.severity]), [
      ["eslint/no-console", "warning"],
      ["eslint/max-warnings", "error"],
    ]);
    assert.strictEqual(run.success, false);
  });
});

describe("runAllTools ordering", () => {
  function projectWithFakeTools(): string {
    const script = (name: string, output: string) =>
      `#!/bin/sh\necho "${name} start" >> "$(dirname "$0")/../../tools.log"\nsleep 0.2\necho "${name} end" >> "$(dirname "$0")/../../tools.log"\nprintf '%s' '${output}'\n`;
    const cwd = makeProject({
      "tsconfig.json": '{ "include": ["src"] }',
      "eslint.config.js": "export default [];\n",
      ".prettierrc": "{}\n",
      "node_modules/.bin/tsc": script("tsc", ""),
      "node_modules/.bin/eslint": script("eslint", "[]"),
      "node_modules/.bin/prettier": script("prettier", ""),
    });
    for (const tool of ["tsc", "eslint", "prettier"]) {
      chmodSync(join(cwd, "node_modules/.bin", tool), 0o755);
    }
    return cwd;
  }

  test("--fix runs ESLint, then Prettier, then TypeScript, one at a time", async () => {
    const cwd = projectWithFakeTools();
    const { summaries } = await runAllTools(DEFAULT_CONFIG, { cwd, fix: true, sequential: true });
    assert.deepStrictEqual(summaries.map((runner) => [runner.name, runner.status]), [
      ["typescript", "passed"],
      ["eslint", "passed"],
      ["prettier", "passed"],
    ]);
    assert.deepStrictEqual(readFileSync(join(cwd, "tools.log"), "utf-8").trim().split("\n"), [
      "eslint start",
      "eslint end",
      "prettier start",
      "prettier end",
      "tsc start",
      "tsc end",
    ]);
  });

  test("without --fix the tools run concurrently", async () => {
    const cwd = projectWithFakeTools();
    await runAllTools(DEFAULT_CONFIG, { cwd });
    const log = readFileSync(join(cwd, "tools.log"), "utf-8").trim().split("\n");
    assert.strictEqual(log.slice(0, 3).every((line) => line.endsWith("start")), true);
  });
});
