import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { builtInRules, compareFindings, describeComparison, withoutExceptions, type Comparison } from "./lab-compare.ts";
import { comparisonsTable, runsTable } from "./lab-history.ts";

test("withoutExceptions takes them out at any depth, and leaves the rest", () => {
  assert.deepEqual(
    withoutExceptions({
      id: "a",
      type: "forbidden-import",
      files: "src/**",
      exclude: ["x"],
      restrictions: [{ source: "^zod", allowedIn: ["y"] }],
      layers: { app: { files: "app/**", mayUse: ["shared"] } },
    }),
    { id: "a", type: "forbidden-import", files: "src/**", restrictions: [{ source: "^zod" }], layers: { app: { files: "app/**", mayUse: [] } } }
  );
});

describe("compareFindings", () => {
  const types = new Map([["a", "regex"], ["b", "regex"]]);

  test("sees through a new id and a rule that became two", () => {
    const origin = new Map([["a", "a"], ["a-2", "a"]]);
    const result = compareFindings([{ rule: "a", file: "x.ts", line: 1 }], [{ rule: "a-2", file: "x.ts", line: 1 }], types, origin);
    assert.deepEqual(result, { findings: { from: 1, to: 1 }, files: { same: 1, onlyFrom: 0, onlyTo: 0 }, differences: [] });
  });

  test("counts files and places apart: another line in a flagged file is still the same file", () => {
    const from = [{ rule: "a", file: "x.ts", line: 1 }, { rule: "b", file: "y.ts" }];
    const to = [{ rule: "a", file: "x.ts", line: 1 }, { rule: "a", file: "x.ts", line: 9 }];
    assert.deepEqual(compareFindings(from, to, types, new Map()), {
      findings: { from: 2, to: 2 },
      files: { same: 1, onlyFrom: 1, onlyTo: 0 },
      differences: [
        { rule: "a", type: "regex", onlyFrom: 0, onlyTo: 1, example: "x.ts:9" },
        { rule: "b", type: "regex", onlyFrom: 1, onlyTo: 0, example: "y.ts" },
      ],
    });
  });
});

const comparison: Comparison = {
  app: "shop",
  at: "2026-12-22T10:00:00.000Z",
  from: "abc",
  to: "def",
  rules: 2,
  findings: { from: 2, to: 3 },
  files: { same: 2, onlyFrom: 0, onlyTo: 0 },
  differences: [],
  milliseconds: { from: 1, to: 1 },
};

test("a comparison and the history read at a glance", () => {
  assert.match(describeComparison(comparison), /Same files {7}yes, all 2\n {2}Same places {6}yes/);
  assert.match(describeComparison({ ...comparison, files: { same: 1, onlyFrom: 1, onlyTo: 0 } }), /NO: 1 the same, 1 only before/);
  assert.match(comparisonsTable([comparison]), /\| shop \| 2026-12-22 10:00 \| 2 {5}\| 2 → 3 {4}\| all 2/);
  const run = { app: "shop", at: comparison.at, chaperone: "abc", commit: "c", files: 1, milliseconds: 1500, findings: 0, note: "why" };
  const table = runsTable([{ ...run, mistakes: [{ name: "m", rule: "a", caught: true }], harmless: [{ name: "h", flaggedBy: ["a"] }] }]);
  assert.match(table, /\| 1 of 1 \| 1 of 1 {7}\| 1\.50 s \| abc {7}\| why/);
});

test("builtInRules gives a preset's rules with the app's settings in them", () => {
  const rules = builtInRules("chaperone/cli", { entry: ["src/main.ts"] });
  assert.deepEqual(rules.find((rule) => rule.id === "preset/prints-in-entry")?.["allowedIn"], ["src/main.ts"]);
  assert.throws(() => builtInRules("chaperone/cli", {}), /needs the setting "entry"/);
  assert.throws(() => builtInRules("chaperone/nothing", {}), /there is none/);
});
