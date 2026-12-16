import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import { check } from "../index.ts";
import { ruleError } from "../rule-error.ts";
import type { CheckResult, RunnerSummary } from "../types.ts";
import {
  BaselineError,
  entriesFor,
  fingerprintResult,
  fingerprintResults,
  matchBaseline,
  normalizeMessage,
  parseBaseline,
  serializeBaseline,
  updateBaseline,
  verifiableIn,
  type Baseline,
  type BaselineEntry,
} from "./baseline.ts";
import { readBaselineFile, writeBaselineFile } from "./file.ts";

afterEach(cleanupProjects);

function result(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    file: "src/a.ts",
    line: 1,
    rule: "eslint/no-console",
    message: "Unexpected console statement.",
    severity: "error",
    source: "eslint",
    ...overrides,
  };
}

function fingerprinted(results: CheckResult[], files: Record<string, string> = {}) {
  return fingerprintResults(results, (file) => files[file] ?? null);
}

const SOURCE = "export const a = 1;\nconsole.log(a);\n";

describe("fingerprints", () => {
  test("survive the violation moving down ten lines", () => {
    const moved = `${"\n".repeat(10)}${SOURCE}`;
    const before = fingerprinted([result({ line: 2 })], { "src/a.ts": SOURCE });
    const after = fingerprinted([result({ line: 12 })], { "src/a.ts": moved });
    assert.strictEqual(after[0]!.fingerprint, before[0]!.fingerprint);
    assert.deepStrictEqual(matchBaseline(after, entriesFor(before)).fresh, []);
  });

  test("survive re-indenting, and line references in the message", () => {
    const a = fingerprintResult(result({ message: "Exported function at line 12 must have JSDoc" }), "  foo( a,  b )");
    const b = fingerprintResult(result({ message: "Exported function at line 40 must have JSDoc" }), "\tfoo( a, b )");
    assert.strictEqual(a, b);
  });

  test("a fingerprint the rule gives replaces the computed one: message and line no longer count", () => {
    const given = (overrides: Partial<CheckResult>) => fingerprintResult(result({ fingerprint: "placeable:FanStack", ...overrides }), "a");
    assert.strictEqual(given({ message: "FanStack has no slot", line: 9 }), given({}));
    assert.notStrictEqual(given({ fingerprint: "placeable:Hero" }), given({}));
    assert.notStrictEqual(given({}), fingerprintResult(result(), "a"));
  });

  test("change when the offending line changes", () => {
    assert.notStrictEqual(fingerprintResult(result(), "console.log(a);"), fingerprintResult(result(), "console.log(b);"));
  });

  test("two matches of one pattern are told apart by their lines", () => {
    const match = result({ context: { matchedText: "console.log" } });
    assert.notStrictEqual(fingerprintResult(match, "console.log(a);"), fingerprintResult(match, "console.log(secretToken);"));
  });
});

describe("normalizeMessage", () => {
  test("drops line references", () => {
    assert.strictEqual(normalizeMessage("lines 12-19 repeat src/a.ts:3-10, 45 tokens"), "lines # repeat src/a.ts:#, 45 tokens");
    assert.strictEqual(normalizeMessage("a comment opens inside the comment from line 7"), "a comment opens inside the comment from line #");
    assert.strictEqual(normalizeMessage("see src/a.ts:4:2"), "see src/a.ts:#");
  });

  test("keeps counts, so a count that changes is a new violation", () => {
    assert.strictEqual(normalizeMessage("File has 4 components, maximum is 3"), "File has 4 components, maximum is 3");
    assert.notStrictEqual(normalizeMessage("File exceeds maximum of 300 lines (has 312)"), normalizeMessage("File exceeds maximum of 300 lines (has 340)"));
  });
});

describe("matchBaseline", () => {
  const files = { "src/a.ts": SOURCE, "src/b.ts": SOURCE };
  const legacy = fingerprinted([result({ line: 2 }), result({ file: "src/b.ts", line: 2 })], files);
  const entries = entriesFor(legacy);

  test("baselined results do not count; new ones do", () => {
    const now = fingerprinted(
      [result({ line: 2 }), result({ file: "src/b.ts", line: 2 }), result({ file: "src/c.ts", line: 2 })],
      { ...files, "src/c.ts": SOURCE }
    );
    const match = matchBaseline(now, entries);
    assert.deepStrictEqual(match.fresh.map((r) => r.file), ["src/c.ts"]);
    assert.deepStrictEqual(match.baselined.map((r) => r.file), ["src/a.ts", "src/b.ts"]);
    assert.deepStrictEqual(match.stale, []);
  });

  test("entries that no longer occur are stale", () => {
    const match = matchBaseline(fingerprinted([result({ line: 2 })], files), entries);
    assert.deepStrictEqual(match.fresh, []);
    assert.deepStrictEqual(match.stale.map((entry) => entry.file), ["src/b.ts"]);
  });

  test("identical violations are counted: one more than recorded is new", () => {
    const twice = "console.log(a);\nconsole.log(a);\nconsole.log(a);\n";
    const recorded = entriesFor(fingerprinted([result({ line: 1 }), result({ line: 2 })], { "src/a.ts": twice }));
    assert.strictEqual(recorded.length, 1);
    assert.strictEqual(recorded[0]!.count, 2);

    const now = fingerprinted([result({ line: 1 }), result({ line: 2 }), result({ line: 3 })], { "src/a.ts": twice });
    const match = matchBaseline(now, recorded);
    assert.strictEqual(match.baselined.length, 2);
    assert.deepStrictEqual(match.fresh.map((r) => r.line), [3]);

    const one = matchBaseline(fingerprinted([result({ line: 1 })], { "src/a.ts": twice }), recorded);
    assert.strictEqual(one.stale[0]!.count, undefined); // one of the two is gone
  });

  test("a rule-level error is never baselined, and its rule's entries are unverified", () => {
    const broken = ruleError(result({ file: ".chaperone.json", line: undefined, message: "Rule crashed: boom" }));
    const now = fingerprinted([broken], files);
    const recorded = entriesFor([...legacy, ...now]);
    assert.deepStrictEqual(recorded, entries); // the error is left out

    // The rule's violations are gone only because it could not check: not stale
    const match = matchBaseline(now, entries);
    assert.deepStrictEqual(match.fresh, [broken]);
    assert.deepStrictEqual(match.stale, []);
    assert.deepStrictEqual(match.unverified.map((entry) => entry.file), ["src/a.ts", "src/b.ts"]);
  });

  test("entries in files that could not be read are unverified", () => {
    const isVerifiable = verifiableIn({ unreadable: ["src/b.ts", "vendor/"] });
    assert.strictEqual(isVerifiable({ rule: "r/x", file: "src/b.ts", fingerprint: "", message: "" }), false);
    assert.strictEqual(isVerifiable({ rule: "r/x", file: "vendor/lib.ts", fingerprint: "", message: "" }), false);
    assert.strictEqual(isVerifiable({ rule: "r/x", file: "src/a.ts", fingerprint: "", message: "" }), true);
  });

  test("entries whose tool did not run are unverified, not stale", () => {
    const runners: RunnerSummary[] = [
      { name: "eslint", label: "ESLint", status: "skipped", reason: "no config", errors: 0, warnings: 0 },
    ];
    const match = matchBaseline([], entries, verifiableIn({ runners }));
    assert.deepStrictEqual(match.stale, []);
    assert.strictEqual(match.unverified.length, 2);
  });

  test("with --since, a custom rule's entry outside the changed files is unverified", () => {
    const custom: BaselineEntry = { rule: "regex/no-todo", file: "src/old.ts", fingerprint: "x", message: "" };
    const tool: BaselineEntry = { rule: "eslint/no-console", file: "src/old.ts", fingerprint: "y", message: "" };
    const runners: RunnerSummary[] = [
      { name: "eslint", label: "ESLint", status: "passed", errors: 0, warnings: 0 },
    ];
    const isVerifiable = verifiableIn({ runners, changedFiles: new Set(["src/new.ts"]) });
    assert.strictEqual(isVerifiable(custom), false);
    assert.strictEqual(isVerifiable(tool), true);
  });
});

describe("updateBaseline", () => {
  const files = { "src/a.ts": SOURCE, "src/b.ts": SOURCE, "src/c.ts": SOURCE };
  const legacy = fingerprinted([result({ line: 2 }), result({ file: "src/b.ts", line: 2 })], files);
  const previous: Baseline = { version: 1, entries: entriesFor(legacy) };

  test("with no baseline, records every violation", () => {
    const update = updateBaseline(null, legacy);
    assert.strictEqual(update.created, true);
    assert.strictEqual(update.baseline.entries.length, 2);
  });

  test("only shrinks: removes what is gone and refuses what is new", () => {
    const now = fingerprinted([result({ line: 2 }), result({ file: "src/c.ts", line: 2 })], files);
    const update = updateBaseline(previous, now);
    assert.deepStrictEqual(update.baseline.entries.map((entry) => entry.file), ["src/a.ts"]);
    assert.deepStrictEqual(update.removed.map((entry) => entry.file), ["src/b.ts"]);
    assert.deepStrictEqual(update.added, []);
    assert.deepStrictEqual(update.refused.map((entry) => entry.file), ["src/c.ts"]);
    assert.deepStrictEqual(update.fresh.map((r) => r.file), ["src/c.ts"]);
    assert.strictEqual(update.changed, true);
  });

  test("--allow-growth adds the new violations and says which", () => {
    const now = fingerprinted([...legacy.map(({ result: r }) => r), result({ file: "src/c.ts", line: 2 })], files);
    const update = updateBaseline(previous, now, { allowGrowth: true });
    assert.deepStrictEqual(update.added.map((entry) => entry.file), ["src/c.ts"]);
    assert.deepStrictEqual(update.refused, []);
    assert.strictEqual(update.baseline.entries.length, 3);
  });

  test("keeps unverified entries", () => {
    const update = updateBaseline(previous, [], { isVerifiable: () => false });
    assert.deepStrictEqual(update.baseline.entries, previous.entries);
    assert.strictEqual(update.unverified.length, 2);
    assert.strictEqual(update.changed, false);
  });

  test("nothing changed: the file is up to date", () => {
    assert.strictEqual(updateBaseline(previous, legacy).changed, false);
  });
});

describe("the file", () => {
  test("round-trips, sorted, with count only above 1", () => {
    const baseline: Baseline = {
      version: 1,
      entries: [
        { rule: "r/b", file: "src/b.ts", fingerprint: "2", message: "b", count: 1 },
        { rule: "r/a", file: "src/a.ts", fingerprint: "1", message: "a", count: 3 },
      ],
    };
    const text = serializeBaseline(baseline);
    assert.strictEqual(text.endsWith("}\n"), true);
    const parsed = parseBaseline(text);
    assert.deepStrictEqual(parsed.entries.map((entry) => entry.file), ["src/a.ts", "src/b.ts"]);
    assert.strictEqual(parsed.entries[0]!.count, 3);
    assert.strictEqual("count" in parsed.entries[1]!, false);
  });

  test("an invalid file is a BaselineError", () => {
    assert.throws(() => parseBaseline("{"), BaselineError);
    assert.throws(() => parseBaseline('{"version":2,"entries":[]}'), { message: /this Chaperone reads version 1/ });
    assert.throws(() => parseBaseline('{"version":1,"entries":[{"rule":"r"}]}'), { message: /needs a string "file"/ });
    assert.throws(() =>
      parseBaseline('{"version":1,"entries":[{"rule":"r","file":"f","fingerprint":"x","count":0}]}'), { message: /at least 1/ });
  });

  test("reads and writes in the project root", () => {
    const cwd = makeProject();
    assert.strictEqual(readBaselineFile(cwd), null);
    writeBaselineFile(cwd, { version: 1, entries: [] });
    assert.strictEqual(readFileSync(join(cwd, ".chaperone-baseline.json"), "utf-8"), '{\n  "version": 1,\n  "entries": []\n}\n');
    assert.deepStrictEqual(readBaselineFile(cwd), { version: 1, entries: [] });
  });
});

describe("check() with a baseline", () => {
  const NO_TODO = {
    type: "regex",
    id: "no-todo",
    severity: "error",
    files: "src/**/*.ts",
    pattern: "TODO.*",
    message: "No TODOs",
  };

  function project(files: Record<string, string>): string {
    return makeProject({
      ".chaperone.json": JSON.stringify({ version: "1.0.0", rules: { custom: [NO_TODO] } }),
      ...files,
    });
  }

  async function writeBaselineFor(cwd: string): Promise<void> {
    const summary = await check({ cwd, format: "text", useBaseline: false });
    const entries = entriesFor(fingerprintResults(summary.results, (file) => readFileSync(join(cwd, file), "utf-8")));
    writeBaselineFile(cwd, { version: 1, entries });
  }

  test("a violation moved down ten lines is still baselined", async () => {
    const cwd = project({ "src/a.ts": "export const a = 1;\n// TODO legacy\n" });
    await writeBaselineFor(cwd);
    writeFileSync(join(cwd, "src/a.ts"), `export const a = 1;\n${"\n".repeat(10)}// TODO legacy\n`);

    const summary = await check({ cwd, format: "text" });
    assert.strictEqual(summary.success, true);
    assert.deepStrictEqual(summary.results, []);
    assert.deepStrictEqual(summary.baseline?.baselined.map((r) => r.line), [12]);
    assert.deepStrictEqual(summary.baseline?.stale, []);
  });

  test("replacing one of two matches of a pattern in a file fails the check", async () => {
    const cwd = makeProject({
      ".chaperone.json": JSON.stringify({
        version: "1.0.0",
        rules: {
          custom: [
            { type: "regex", id: "no-console", severity: "error", files: "src/**/*.ts", pattern: "console\\.log", message: "No console.log" },
          ],
        },
      }),
      "src/a.ts": "console.log(a);\nconsole.log(b);\n",
    });
    await writeBaselineFor(cwd);
    assert.strictEqual((await check({ cwd, format: "text" })).success, true);

    writeFileSync(join(cwd, "src/a.ts"), "console.log(a);\nconsole.log(secretToken);\n");
    const summary = await check({ cwd, format: "text" });
    assert.strictEqual(summary.success, false);
    assert.deepStrictEqual(summary.results.map((r) => r.line), [2]);
    assert.deepStrictEqual(summary.baseline?.baselined.map((r) => r.line), [1]);
    assert.strictEqual(summary.baseline?.stale.length, 1);
  });

  test("useBaseline: false reports everything", async () => {
    const cwd = project({ "src/a.ts": "// TODO legacy\n" });
    await writeBaselineFor(cwd);
    const summary = await check({ cwd, format: "text", useBaseline: false });
    assert.strictEqual(summary.totalErrors, 1);
    assert.strictEqual(summary.baseline, undefined);
  });

  test("an invalid baseline file stops the check", async () => {
    const cwd = project({ "src/a.ts": "", ".chaperone-baseline.json": "[]" });
    await assert.rejects(check({ cwd, format: "text" }), BaselineError);
  });
});
