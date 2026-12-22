import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { validateRule } from "./config-schema.ts";
import { check, format } from "./index.ts";
import type { CustomRule, RuleExamples } from "./types.ts";

afterEach(cleanupProjects);

const BAD = { file: "src/query.ts", code: "console.log(name);\n" };
const GOOD = { file: "src/query.ts", code: "return name;\n" };

const noConsole = (examples?: RuleExamples, overrides: object = {}) => ({
  type: "regex",
  id: "no-console",
  severity: "error",
  files: "src/**/*.ts",
  exclude: ["src/cli.ts"],
  pattern: "\\bconsole\\.",
  message: "Return the text",
  ...(examples && { examples }),
  ...overrides,
});

async function run(rules: object[], files: Record<string, string> = { "src/ok.ts": "" }, config: object = {}) {
  const cwd = makeProject({ ".chaperone.json": JSON.stringify({ version: "1.0.0", rules: { custom: rules }, ...config }), ...files });
  return check({ cwd, format: "json" });
}

const messages = async (...args: Parameters<typeof run>) => (await run(...args)).results.map((result) => result.message);

describe("a rule's examples", () => {
  test("pass when the rule flags every bad one and no good one", async () => {
    const summary = await run([noConsole({ bad: [BAD], good: [GOOD, { file: "src/cli.ts", code: BAD.code }] })]);
    assert.deepEqual(summary.results, []);
    assert.equal(summary.success, true);
  });

  test("fail the check when a bad one is missed, even if the rule is a warning", async () => {
    const summary = await run([noConsole({ bad: [BAD, BAD] }, { pattern: "^print", severity: "warning" })]);
    assert.equal(summary.success, false);
    assert.deepEqual(summary.results.map((result) => [result.rule, result.ruleError, result.message]), [
      ["regex/no-console", true, "Bad example 1 (src/query.ts) is not flagged: the rule doesn't catch it. Fix the rule, or the example."],
      ["regex/no-console", true, "Bad example 2 (src/query.ts) is not flagged: the rule doesn't catch it. Fix the rule, or the example."],
    ]);
  });

  test("say so when the rule's globs don't reach a bad one", async () => {
    assert.deepEqual(await messages([noConsole({ bad: [{ file: "lib/query.ts", code: BAD.code }] })]), [
      "Bad example 1 (lib/query.ts) is not flagged: the rule's globs don't match the file. Fix the rule, or the example.",
    ]);
  });

  test("fail the check when a good one is flagged", async () => {
    assert.deepEqual(await messages([noConsole({ bad: [BAD], good: [GOOD, { file: "src/query.ts", code: "console.table;" }] })]), [
      'Good example 2 (src/query.ts) is flagged for "console.": the rule is too strict. Fix the rule, or the example.',
    ]);
  });

  test("are a project of their own: what is on disk and the config's exclude don't count", async () => {
    const pairing = (examples: RuleExamples) => ({
      type: "file-pairing",
      id: "tests",
      severity: "error",
      files: "src/**/*.pure.ts",
      pair: { from: "\\.pure\\.ts$", to: ".pure.test.ts" },
      examples,
    });
    const alone = { file: "src/tax.pure.ts", code: "" };
    const files = { "src/tax.pure.ts": "", "src/tax.pure.test.ts": "" };
    const examples = { bad: [alone], good: [{ ...alone, with: { "src/tax.pure.test.ts": "" } }] };
    assert.deepEqual(await messages([pairing(examples)], files), []);
    assert.deepEqual(await messages([pairing(examples)], files, { exclude: ["src/**"] }), []);
  });

  test("work for package.json", async () => {
    const rule = {
      type: "package-fields",
      id: "scripts",
      severity: "error",
      requiredFields: ["scripts.test"],
      examples: { bad: [{ file: "package.json", code: "{}" }], good: [{ file: "package.json", code: '{"scripts":{"test":"x"}}' }] },
    };
    assert.deepEqual(await messages([rule], { "package.json": '{"scripts":{"test":"y"}}' }), []);
  });
});

describe("examples in the config", () => {
  const problems = (rule: object) => validateRule(rule, "c", []).diagnostics.map((one) => `${one.level}: ${one.message}`);

  test("need a bad one", () => {
    assert.equal(problems(noConsole({ bad: [] })).length, 1);
    assert.equal(problems(noConsole({ bad: [BAD] })).length, 0);
  });

  test("stay inside the project", () => {
    for (const file of ["/etc/x.ts", "../x.ts", "src/../../x.ts", "C:\\x.ts"]) {
      assert.deepEqual(problems(noConsole({ bad: [{ file, code: "" }] })), [`error: "${file}" must be a path inside the project`]);
      assert.equal(problems(noConsole({ bad: [{ ...BAD, with: { [file]: "" } }] })).length, 1, file);
    }
    assert.deepEqual(problems(noConsole({ bad: [{ file: "src/..name.ts", code: "" }] })), []);
  });

  test("are refused for a type that can't have them", () => {
    const rule = { type: "command", id: "lint", severity: "error", command: "true", examples: { bad: [BAD] } };
    assert.deepEqual(problems(rule), [`error: "command" rules can't have examples: they need more than the example's own files`]);
  });
});

describe("examples in the reports", () => {
  const rules = [noConsole({ bad: [BAD], good: [GOOD] }), noConsole(undefined, { id: "other", pattern: "nothing" })];
  const files = { "src/a.ts": "console.log(1);\nconsole.log(2);\n" };

  test("text and ai show them once per rule, and count the rules without", async () => {
    const summary = await run(rules, files);
    for (const kind of ["text", "ai"] as const) {
      const output = format(summary, kind);
      assert.equal(output.split("console.log(name);").length - 1, 1, kind);
      assert.equal(output.split("return name;").length - 1, 1, kind);
      assert.match(output, /1 without examples/, kind);
    }
  });

  test("json has them on the rules that found something", async () => {
    const report: { rules: Array<{ id: string; hasExamples?: boolean; examples?: unknown }> } = JSON.parse(format(await run(rules, files), "json"));
    assert.deepEqual(report.rules.map((rule) => [rule.id, rule.hasExamples, rule.examples]), [
      ["no-console", true, { bad: [BAD], good: [GOOD] }],
      ["other", false, undefined],
    ]);
  });

  test("a rule that is wrong itself shows none", async () => {
    const output = format(await run([noConsole({ bad: [BAD] }, { pattern: "^print" })]), "text");
    assert.doesNotMatch(output, /Wrong \(/);
  });

  test("an example with a code fence in it can't break out of the ai report", async () => {
    const fenced: CustomRule[] = [noConsole({ bad: [{ file: "src/query.ts", code: "```\nconsole.log(1);\n```" }] }) as CustomRule];
    assert.match(format(await run(fenced, files), "ai"), /````\n```\nconsole\.log\(1\);\n```\n````/);
  });
});
