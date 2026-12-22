import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import type { CheckResult, CheckSummary } from "../types.ts";
import { format, formatAI, formatJson, formatText } from "./index.ts";

function result(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    file: "src/a.ts",
    line: 3,
    column: 5,
    rule: "only-in/no-console",
    message: "No console.log",
    severity: "error",
    source: "custom",
    context: { matchedText: "console.log(", expectedValue: "no console", actualValue: "console.log" },
    ...overrides,
  };
}

function summary(overrides: Partial<CheckSummary> = {}): CheckSummary {
  const results = overrides.results ?? [];
  return {
    totalFiles: 10,
    totalErrors: results.filter((entry) => entry.severity === "error").length,
    totalWarnings: results.filter((entry) => entry.severity === "warning").length,
    duration: 1234,
    success: results.every((entry) => entry.severity !== "error"),
    results,
    bySource: {},
    rules: [
      { id: "no-console", type: "only-in", status: "passed", filesChecked: 4, errors: 0, warnings: 0, notices: [] },
      {
        id: "vue-only",
        type: "only-in",
        status: "no-files",
        filesChecked: 0,
        errors: 0,
        warnings: 0,
        notices: ['"files" glob "src/**/*.vue" matched no files, so it checked nothing'],
      },
    ],
    disabledRules: [{ id: "preset/no-legacy-dirs", source: ".chaperone.json" }],
    diagnostics: [
      { level: "warning", source: ".chaperone.json", path: "rules.custom[0].mustmatch", ruleId: "no-console", message: 'unknown field "mustmatch" is ignored' },
    ],
    ...overrides,
  };
}

describe("status line", () => {
  test("PASSED is qualified when rules matched no files", () => {
    const text = formatText(summary());
    assert.ok(text.includes("PASSED, but not everything was checked: 1 rule matched no files (vue-only)"));
    assert.ok(formatAI(summary()).includes("**Status:** PASSED, but not everything was checked"));

    const json = JSON.parse(formatJson(summary()));
    assert.strictEqual(json.status, "passed-with-gaps");
    assert.deepStrictEqual(json.gaps, ["1 rule matched no files (vue-only)"]);
  });

  test("a complete pass is plain PASSED", () => {
    const complete = summary({
      rules: [{ id: "no-console", type: "only-in", status: "passed", filesChecked: 4, errors: 0, warnings: 0, notices: [] }],
      disabledRules: [],
      diagnostics: [],
    });
    assert.ok(formatText(complete).includes("Chaperone Check - PASSED\n"));
    assert.strictEqual(JSON.parse(formatJson(complete)).status, "passed");
  });

  test("a pass without rules says nothing was checked", () => {
    const json = JSON.parse(formatJson(summary({ rules: [], disabledRules: [], diagnostics: [] })));
    assert.strictEqual(json.status, "passed-with-gaps");
    assert.deepStrictEqual(json.gaps, ["no rules ran, so nothing was checked"]);
  });
});

describe("every format reports zero-match rules, disabled rules and config warnings", () => {
  for (const outputFormat of ["text", "json", "ai"] as const) {
    test(`${outputFormat}`, () => {
      const output = format(summary(), outputFormat);
      assert.ok(output.includes("matched no files"));
      assert.ok(output.includes("preset/no-legacy-dirs"));
      assert.ok(output.includes("mustmatch"));
    });
  }
});

describe("formatAI", () => {
  test("includes each result's context", () => {
    const output = formatAI(summary({ results: [result()] }));
    assert.ok(output.includes("- **src/a.ts:3:5** — ERROR: No console.log"));
    assert.ok(output.includes("  - Found: `console.log(`"));
    assert.ok(output.includes("  - Expected: no console; actual: console.log"));
  });

  test("leaves out the side of expected and actual that isn't there", () => {
    const only = (context: CheckResult["context"]) => formatAI(summary({ results: [result({ context })] })).split("\n");
    assert.ok(only({ expectedValue: "only in src/api/**" }).includes("  - Expected: only in src/api/**"));
    assert.ok(only({ actualValue: "missing" }).includes("  - Actual: missing"));
  });

  test("caps results per rule and says how many were omitted", () => {
    const many = Array.from({ length: 25 }, (_, index) => result({ file: `src/f${String(index).padStart(2, "0")}.ts` }));
    const output = formatAI(summary({ results: many }), { maxPerRule: 20 });
    assert.strictEqual(output.match(/— ERROR: No console\.log/g)!.length, 20);
    assert.ok(output.includes("… and 5 more for `only-in/no-console`"));
    assert.ok(output.includes("5 result(s) were omitted above"));
  });

  test("--quiet lists only errors", () => {
    const output = formatAI(
      summary({ results: [result(), result({ rule: "only-in/no-todo", severity: "warning", message: "No TODO" })] }),
      { quiet: true }
    );
    assert.ok(output.includes("only-in/no-console"));
    assert.ok(!output.includes("only-in/no-todo"));
  });
});

describe("formatJson", () => {
  test("includes rules, disabled rules and diagnostics", () => {
    const json = JSON.parse(formatJson(summary({ results: [result()] })));
    assert.strictEqual(json.success, false);
    assertMatchObject(json.rules[1], { id: "vue-only", status: "no-files", filesChecked: 0 });
    assert.deepStrictEqual(json.disabledRules, [{ id: "preset/no-legacy-dirs", source: ".chaperone.json" }]);
    assert.strictEqual(json.diagnostics[0].message, 'unknown field "mustmatch" is ignored');
    assert.strictEqual(json.results[0].context.matchedText, "console.log(");
  });
});

describe("formatText", () => {
  test("no ANSI codes unless colour is requested", () => {
    assert.ok(!formatText(summary({ results: [result()] })).includes("\x1b["));
    assert.ok(formatText(summary({ results: [result()] }), { color: true }).includes("\x1b["));
  });
});

describe("partly checked rules", () => {
  test("rules with scope notices qualify PASSED", () => {
    const json = JSON.parse(
      formatJson(
        summary({
          disabledRules: [],
          rules: [
            {
              id: "layers",
              type: "layers",
              status: "passed",
              filesChecked: 10,
              errors: 0,
              warnings: 0,
              notices: ["layers with no matching files: widgets (src/widgets/**)"],
            },
          ],
        })
      )
    );
    assert.strictEqual(json.status, "passed-with-gaps");
    assert.deepStrictEqual(json.gaps, ["1 rule only partly checked (layers; see the notices)"]);
  });
});

describe("locations", () => {
  test("every place of a repeated literal or a copy is listed in text and ai output, and kept in json", () => {
    const repeated = result({
      rule: "no-repeats/classes",
      message: '"a b c d" appears 3 times; at most 2 allowed',
      context: { matchedText: "a b c d", locations: ["src/a.tsx:1:42", "src/b.tsx:4:9", "src/c.tsx:7:3"] },
    });
    const text = formatText(summary({ results: [repeated] }));
    assert.ok(text.includes("    Locations:\n      src/a.tsx:1:42\n      src/b.tsx:4:9\n      src/c.tsx:7:3"));
    assert.ok(formatAI(summary({ results: [repeated] })).includes("  - Locations: `src/a.tsx:1:42`, `src/b.tsx:4:9`, `src/c.tsx:7:3`"));
    assert.strictEqual(JSON.parse(formatJson(summary({ results: [repeated] }))).results[0].context.locations.length, 3);
  });
});

describe("baseline", () => {
  const legacy = result({ file: "src/legacy.ts", line: 9 });
  const fresh = result({ file: "src/new.ts", line: 2 });
  const withBaseline = summary({
    results: [fresh],
    baseline: {
      file: ".chaperone-baseline.json",
      baselined: [legacy],
      stale: [{ rule: "only-in/no-console", file: "src/fixed.ts", fingerprint: "abc", message: "No console.log" }],
      unverified: [],
    },
  });

  for (const outputFormat of ["text", "json", "ai"] as const) {
    test(`${outputFormat} separates new from baselined, and reports stale entries`, () => {
      const output = format(withBaseline, outputFormat);
      assert.ok(output.includes("src/new.ts"));
      assert.ok(output.includes("src/fixed.ts"));
      if (outputFormat === "json") {
        const json = JSON.parse(output);
        assert.deepStrictEqual(json.results.map((entry: { file: string }) => entry.file), ["src/new.ts"]);
        assertMatchObject(json.baseline.baselined, { errors: 1, warnings: 0 });
        assert.strictEqual(json.baseline.baselined.results[0].file, "src/legacy.ts");
      } else {
        // Legacy violations are counted per rule, never listed with the new ones
        assert.ok(!output.includes("src/legacy.ts"));
        assert.match(output, /only-in\/no-console`?: 1( baselined)?/);
      }
    });
  }

  test("every format lists the entries that do not record their count", () => {
    const unsized = { rule: "files/short", file: "src/legacy.ts", fingerprint: "abc", message: "Split this file" };
    const withUnsized = summary({ baseline: { ...withBaseline.baseline!, stale: [], unsized: [unsized] } });
    assert.deepStrictEqual(JSON.parse(formatJson(withUnsized)).baseline.unsized, [unsized]);
    assert.deepStrictEqual(JSON.parse(formatJson(withBaseline)).baseline.unsized, []);
    for (const output of [formatText(withUnsized), formatAI(withUnsized)]) {
      assert.ok(output.includes("1 entry was written by Chaperone 0.14.2 or older without its count, so it covers any count"));
      assert.ok(output.includes("files/short  src/legacy.ts  Split this file"));
    }
  });

  test("text heads the listed violations as new", () => {
    assert.ok(formatText(withBaseline).includes("New violations (not in .chaperone-baseline.json):"));
  });

  test("without a baseline nothing changes", () => {
    const plain = summary({ results: [fresh] });
    assert.ok(!formatText(plain).includes("Baseline"));
    assert.ok(!formatAI(plain).includes("Baseline"));
    assert.strictEqual(JSON.parse(formatJson(plain)).baseline, undefined);
  });
});

describe("baseline entries of the tools Chaperone no longer runs", () => {
  const entry = (rule: string) => ({ rule, file: "src/a.ts", fingerprint: "x", message: "old" });
  const withStale = summary({
    baseline: {
      file: ".chaperone-baseline.json",
      baselined: [],
      stale: [entry("prettier/format"), entry("eslint/no-console"), entry("only-in/no-todo")],
      unverified: [],
    },
  });

  for (const outputFormat of ["text", "ai"] as const) {
    test(`${outputFormat} counts them apart and lists only the rest`, () => {
      const output = format(withStale, outputFormat);
      assert.ok(output.includes("2 entries are from TypeScript, ESLint or Prettier, which Chaperone no longer runs"));
      assert.ok(output.includes("1 stale entry no longer occurs"));
      assert.ok(output.includes("only-in/no-todo  src/a.ts"));
      assert.ok(!output.includes("prettier/format"));
    });
  }

  test("json lists every stale entry", () => {
    assert.strictEqual(JSON.parse(formatJson(withStale)).baseline.stale.length, 3);
  });
});
