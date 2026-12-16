import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assertMatchObject } from "../testing/assert.ts";
import { VALID_RULES } from "../testing/rule-fixtures.ts";
import { REMOVED_RULE_TYPES, RULE_TYPES, validateConfigShape, validateRule } from "./config-schema.ts";

const PATH = ["rules", "custom", 0];

function errorsOf(raw: unknown) {
  return validateRule(raw, ".chaperone.json", PATH).diagnostics.filter((d) => d.level === "error");
}

function warningsOf(raw: unknown) {
  return validateRule(raw, ".chaperone.json", PATH).diagnostics.filter((d) => d.level === "warning");
}

describe("validateRule", () => {
  for (const type of RULE_TYPES) {
    test(`accepts a valid ${type} rule`, () => {
      const result = validateRule(VALID_RULES[type], ".chaperone.json", PATH);
      assert.deepStrictEqual(result.diagnostics, []);
      assert.notStrictEqual(result.rule, null);
    });
  }

  test("rejects an unknown rule type with a suggestion", () => {
    const errors = errorsOf({ ...VALID_RULES.regex, type: "regexp" });
    assert.strictEqual(errors.length, 1);
    assert.ok(errors[0]!.message.includes('unknown rule type "regexp"'));
    assert.ok(errors[0]!.message.includes('did you mean "regex"'));
    assert.strictEqual(errors[0]!.ruleId, "no-console");
  });

  for (const type of Object.keys(REMOVED_RULE_TYPES)) {
    test(`explains how to migrate the removed ${type} type`, () => {
      const errors = errorsOf({ type, id: "old", severity: "error" });
      assert.strictEqual(errors.length, 1);
      assert.ok(errors[0]!.message.includes("removed in chaperone 0.5.0"));
    });
  }

  test("points relationship rules at file-pairing and file-contract", () => {
    const [error] = errorsOf({
      type: "relationship",
      id: "pure-files-need-sibling-tests",
      severity: "error",
      when: { files: "src/**/*.pure.ts" },
      then: [],
    });
    assert.ok(error!.message.includes("file-pairing"));
    assert.ok(error!.message.includes("file-contract"));
  });

  test("rejects an invalid severity and suggests the right one", () => {
    const errors = errorsOf({ ...VALID_RULES.regex, severity: "eror" });
    assert.strictEqual(errors.length, 1);
    assert.ok(errors[0]!.message.includes('"severity" must be one of "error", "warning"'));
    assert.ok(errors[0]!.message.includes('did you mean "error"'));
  });

  test("names a missing required field and the rule it belongs to", () => {
    const { files: _files, ...withoutFiles } = VALID_RULES.regex;
    const errors = errorsOf(withoutFiles);
    assert.strictEqual(errors.length, 1);
    assert.strictEqual(errors[0]!.message, 'missing required field "files"');
    assert.strictEqual(errors[0]!.ruleId, "no-console");
    assert.strictEqual(errors[0]!.path, "rules.custom[0].files");
  });

  test("requires severity, id and type", () => {
    assert.strictEqual(errorsOf({ ...VALID_RULES.regex, severity: undefined })[0]!.message, 'missing required field "severity"');
    assert.strictEqual(errorsOf({ ...VALID_RULES.regex, id: undefined })[0]!.message, 'missing required field "id"');
    assert.strictEqual(errorsOf({ id: "x", severity: "error" })[0]!.message, 'missing required field "type"');
  });

  test("reports nested missing fields", () => {
    const errors = errorsOf({ ...VALID_RULES["file-pairing"], pair: { to: ".test.ts" } });
    assert.ok(errors.map((error) => error.message).includes('missing required field "pair.from"'));
  });

  test("warns about unknown fields with a suggestion but does not fail", () => {
    const result = validateRule({ ...VALID_RULES.regex, mustmatch: true }, ".chaperone.json", PATH);
    assert.notStrictEqual(result.rule, null);
    assert.strictEqual(result.diagnostics.length, 1);
    assert.strictEqual(result.diagnostics[0]!.level, "warning");
    assert.ok(result.diagnostics[0]!.message.includes('unknown field "mustmatch"'));
    assert.ok(result.diagnostics[0]!.message.includes('did you mean "mustMatch"'));
  });

  test("warns about unknown nested fields", () => {
    const warnings = warningsOf({
      ...VALID_RULES["import-boundary"],
      layers: { shared: { files: "src/**", allowImportsFrom: [], allowImports: [] } },
    });
    assert.ok(warnings[0]!.message.includes('unknown field "layers.shared.allowImports"'));
  });

  test("accepts forbidden as a deprecated alias of mustMatch: false", () => {
    const result = validateRule({ ...VALID_RULES.regex, forbidden: true }, ".chaperone.json", PATH);
    assertMatchObject(result.rule, { mustMatch: false });
    assert.ok(!("forbidden" in result.rule!));
    assert.strictEqual(result.diagnostics.length, 1);
    assert.strictEqual(result.diagnostics[0]!.level, "warning");
    assert.ok(result.diagnostics[0]!.message.includes('"forbidden" is deprecated'));
  });

  test("forbidden: false means the pattern is required", () => {
    const result = validateRule({ ...VALID_RULES.regex, forbidden: false }, ".chaperone.json", PATH);
    assertMatchObject(result.rule, { mustMatch: true });
  });

  test("rejects forbidden contradicting mustMatch", () => {
    const errors = errorsOf({ ...VALID_RULES.regex, forbidden: true, mustMatch: true });
    assert.ok(errors[0]!.message.includes("contradicts"));
  });

  test("rejects invalid regular expressions", () => {
    const errors = errorsOf({ ...VALID_RULES.regex, pattern: "(unclosed" });
    assert.ok(errors[0]!.message.includes('"pattern" is not a valid regular expression'));
  });

  test("rejects invalid globs", () => {
    const errors = errorsOf({ ...VALID_RULES.regex, files: "src/**/*.{ts,tsx" });
    assert.ok(errors[0]!.message.includes('"files" is not a valid glob'));
  });

  test("rejects layers that allow imports from unknown layers", () => {
    const errors = errorsOf({
      ...VALID_RULES["import-boundary"],
      layers: { shared: { files: "src/shared/**", allowImportsFrom: ["shraed"] } },
    });
    assert.ok(errors[0]!.message.includes('unknown layer "shraed"'));
  });

  test("rejects rules that define nothing to check", () => {
    assert.ok(errorsOf({ type: "file-contract", id: "x", severity: "error", files: "a" })[0]!.message.includes("defines nothing to check"));
    assert.ok(errorsOf({ type: "forbidden-import", id: "x", severity: "error", files: "a", restrictions: [] })[0]!.message.includes("defines nothing to check"));
  });

  test("accepts the 0.12 options: exceptionsFile, capture transforms and command result lists", () => {
    const valid = [
      { ...VALID_RULES["registered-in-map"], exceptionsFile: "src/components/component-map.exceptions.json" },
      { ...VALID_RULES["file-contract"], captureFromPath: { pattern: "([^/]+)\\.ts$", transform: "pascal" } },
      { ...VALID_RULES["file-pairing"], pair: { from: "(a)(?<b>b)", to: "$1$<b>", transform: { "1": "pascal", b: "kebab" } } },
      { ...VALID_RULES["file-pairing"], pair: { from: "(a)", to: "$1", transform: "snake" } },
      { ...VALID_RULES.command, output: "results" },
    ];
    for (const rule of valid) assert.deepStrictEqual(validateRule(rule, ".chaperone.json", PATH).diagnostics, []);
  });

  test("rejects an unknown case transform with a suggestion", () => {
    const errors = errorsOf({ ...VALID_RULES["file-contract"], captureFromPath: { pattern: "(a)", transform: "Pascal" } });
    assert.ok(errors[0]!.message.includes('must be one of "pascal", "camel", "kebab", "snake"'));
    assert.ok(errors[0]!.message.includes('did you mean "pascal"'));
  });

  test("rejects a pair.transform naming a group pair.from does not have", () => {
    const errors = errorsOf({ ...VALID_RULES["file-pairing"], pair: { from: "(a)(?<b>b)", to: "$1", transform: { "3": "pascal", c: "kebab" } } });
    assert.strictEqual(errors.length, 2);
    assert.ok(errors[0]!.message.includes('"pair.transform" names group "3", which "pair.from" does not have'));
    assert.ok(errors[1]!.message.includes('"pair.transform" names group "c", which "pair.from" does not have'));
  });

  test("rejects stdoutPattern and stderrPattern with output: results", () => {
    const errors = errorsOf({ ...VALID_RULES.command, output: "results", stdoutPattern: "ok", stderrPattern: "^$" });
    assert.strictEqual(errors.length, 2);
    assert.ok(errors[0]!.message.includes('"stdoutPattern" cannot be combined with "output": "results"'));
    assert.ok(errors[1]!.message.includes('"stderrPattern" cannot be combined with "output": "results"'));
  });

  test("rejects a command output other than results", () => {
    assert.ok(errorsOf({ ...VALID_RULES.command, output: "json" })[0]!.message.includes('"output" must be "results"'));
  });

  test("rejects maxComponents below 1", () => {
    assert.ok(errorsOf({ ...VALID_RULES["react-component-count"], maxComponents: 0 })[0]!.message.includes("at least 1"));
  });

  test("a disabled entry only needs an id", () => {
    const result = validateRule({ id: "preset/no-legacy-dirs", disabled: true }, ".chaperone.json", PATH);
    assert.deepStrictEqual(result.diagnostics, []);
    assertMatchObject(result.rule, { id: "preset/no-legacy-dirs", disabled: true });
  });

  test("a disabled entry is returned as written: the same object, its prototype included", () => {
    const entry = Object.assign(Object.create({ toJSON: () => ({ id: "off", disabled: true, from: "prototype" }) }), {
      id: "off",
      disabled: true,
    });
    const rule = validateRule(entry, ".chaperone.json", PATH).rule;
    assert.strictEqual(rule, entry);
    assert.strictEqual(JSON.stringify(rule), '{"id":"off","disabled":true,"from":"prototype"}');
  });

  test("rejects non-object entries", () => {
    assert.ok(errorsOf("regex")[0]!.message.includes("rule must be an object"));
  });
});

describe("validateConfigShape", () => {
  test("accepts a typical config", () => {
    assert.deepStrictEqual(validateConfigShape(
        {
          version: "1.0.0",
          extends: ["chaperone/pure-functions"],
          rules: { typescript: { enabled: true }, custom: [] },
          include: ["src/**/*"],
          exclude: ["dist"],
          integrations: { useTypescriptPaths: true },
        },
        ".chaperone.json"
      ), []);
  });

  test("warns about unknown top-level fields with suggestions", () => {
    const [warning] = validateConfigShape({ excludes: ["dist"] }, ".chaperone.json");
    assert.strictEqual(warning!.level, "warning");
    assert.ok(warning!.message.includes('did you mean "exclude"'));
  });

  test("rejects mistyped fields", () => {
    const [error] = validateConfigShape({ exclude: "dist" }, ".chaperone.json");
    assert.strictEqual(error!.level, "error");
    assert.ok(error!.message.includes('"exclude" must be an array'));
  });

  test("rejects non-object configs", () => {
    assert.ok(validateConfigShape([], ".chaperone.json")[0]!.message.includes("must be a JSON object"));
  });
});

describe("validateConfigShape: chaperoneVersion", () => {
  test("accepts an exact version, with or without a v", () => {
    assert.deepStrictEqual(validateConfigShape({ chaperoneVersion: "0.10.0", version: "1.0.0" }, ".chaperone.json"), []);
    assert.deepStrictEqual(validateConfigShape({ chaperoneVersion: "v0.10.0" }, ".chaperone.json"), []);
  });

  test("anything else is an error at the field, with a suggestion", () => {
    assert.deepStrictEqual(validateConfigShape({ chaperoneVersion: "0.10" }, ".chaperone.json"), [
      {
        level: "error",
        source: ".chaperone.json",
        path: "chaperoneVersion",
        message: '"chaperoneVersion" must be an exact version, such as "0.10.0" (got "0.10") (did you mean "0.10.0"?)',
      },
    ]);
    assert.strictEqual(validateConfigShape({ chaperoneVersion: 10 }, ".chaperone.json")[0]!.level, "error");
  });

  test("a misspelled field is an error, not a warning: it would pin nothing", () => {
    assert.deepStrictEqual(validateConfigShape({ chaperone_version: "0.10.0" }, ".chaperone.json"), [
      {
        level: "error",
        source: ".chaperone.json",
        path: "chaperone_version",
        message: 'unknown field "chaperone_version" (did you mean "chaperoneVersion"?): a misspelled version pin pins nothing',
      },
    ]);
  });
});
