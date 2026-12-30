import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { applyEdit, changesSince, describeRun, newlyReportedBy, ruleId, type LabRun } from "./lab.ts";

const run: LabRun = {
  app: "shop",
  at: "2026-12-22T10:00:00.000Z",
  chaperone: "abc1234",
  commit: "a".repeat(40),
  files: 12,
  milliseconds: 100,
  findings: 0,
  mistakes: [
    { name: "a request outside the client", rule: "network", caught: true },
    { name: "a print in a helper", rule: "terminal", caught: false },
  ],
  harmless: [
    { name: "a comment", flaggedBy: ["network"] },
    { name: "a rename", flaggedBy: [] },
  ],
};

describe("applyEdit", () => {
  test("adds before and after, replaces and creates", () => {
    assert.equal(applyEdit("b\n", { prepend: "a" }), "a\nb\n");
    assert.equal(applyEdit("a\n", { append: "b" }), "a\nb\n");
    assert.equal(applyEdit("a b", { replace: "b", with: "$&" }), "a $&");
    assert.equal(applyEdit(null, { create: "a" }), "a");
  });

  test("refuses an edit that would not do what the case says", () => {
    assert.throws(() => applyEdit("a a", { replace: "a", with: "b" }), /2 times/);
    assert.throws(() => applyEdit("a", { replace: "x", with: "b" }), /0 times/);
    assert.throws(() => applyEdit(null, { append: "a" }), /no such file/);
    assert.throws(() => applyEdit("a", { create: "b" }), /already there/);
  });
});

test("ruleId drops the type, and only that", () => {
  assert.equal(ruleId("only-in/no-print"), "no-print");
  assert.equal(ruleId("only-in/preset/no-print"), "preset/no-print");
});

test("newlyReportedBy counts per rule and file, and ignores what was there before", () => {
  const old = { rule: "network", file: "a.ts" };
  assert.deepEqual(newlyReportedBy([old], [old]), []);
  assert.deepEqual(newlyReportedBy([old], [old, old]), ["network"]);
  assert.deepEqual(newlyReportedBy([old], [{ rule: "network", file: "b.ts" }]), ["network"]);
  assert.deepEqual(newlyReportedBy([old], []), []);
});

describe("changesSince", () => {
  test("says nothing when nothing changed, or when only the timing wobbled", () => {
    assert.deepEqual(changesSince(run, { ...run, milliseconds: 230 }), []);
  });

  test("names what got better and what got worse", () => {
    const now: LabRun = {
      ...run,
      milliseconds: 400,
      mistakes: run.mistakes.map((mistake) => ({ ...mistake, caught: !mistake.caught })),
      harmless: [{ name: "a comment", flaggedBy: [] }, { name: "a rename", flaggedBy: ["terminal"] }],
    };
    assert.deepEqual(changesSince(run, now), [
      "WORSE: no longer caught: a request outside the client",
      "better: now caught: a print in a helper",
      "better: no longer a false alarm: a comment",
      "WORSE: now a false alarm: a rename",
      "SLOWER: 0.10 s → 0.40 s",
    ]);
  });

  test("names cases that came and went", () => {
    const now: LabRun = { ...run, harmless: [{ name: "a comment", flaggedBy: ["network"] }, { name: "a string", flaggedBy: [] }] };
    assert.deepEqual(changesSince(run, now), ["new case: a string", "case removed: a rename"]);
  });
});

test("describeRun names each miss and each false alarm", () => {
  assert.equal(
    describeRun(run, run),
    [
      "shop (12 files)",
      "  Mistakes caught  1 of 2",
      "    ✗ missed: a print in a helper (terminal)",
      "  False alarms     1 of 2",
      "    ✗ flagged: a comment (network)",
      "  Speed            0.10 s",
      "  Same as the last run",
    ].join("\n")
  );
  assert.ok(describeRun({ ...run, again: { unchanged: 50, edited: 70 } }, run).includes("  Checked again    0.05 s, and 0.07 s after an edit"));
});
