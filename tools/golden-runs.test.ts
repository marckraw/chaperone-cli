import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { differences, normalize } from "./golden-runs.ts";

describe("normalize", () => {
  test("drops durations, hides the repository path and the Node version, keeps the rest", () => {
    const raw = {
      summary: { totalErrors: 2, duration: 1234 },
      rules: [{ id: "a", durationMs: 5 }],
      results: [{ message: "failed in /home/me/repo/scripts/x.mjs\nNode.js v24.1.0", line: 3 }],
    };
    assert.deepStrictEqual(normalize(raw, "/home/me/repo"), {
      summary: { totalErrors: 2 },
      rules: [{ id: "a" }],
      results: [{ message: "failed in <repo>/scripts/x.mjs\nNode.js <version>", line: 3 }],
    });
  });
});

describe("differences", () => {
  test("none for equal values", () => {
    assert.deepStrictEqual(differences({ a: [1, { b: "x" }] }, { a: [1, { b: "x" }] }), []);
  });

  test("names the path of every change, including order and length", () => {
    assert.deepStrictEqual(differences({ a: [1, 2], b: "x" }, { a: [2, 1, 3], b: "y", c: true }), [
      ".a: 2 items before, 3 now",
      ".a[0]: 1 → 2",
      ".a[1]: 2 → 1",
      ".b: \"x\" → \"y\"",
      ".c: undefined → true",
    ]);
  });
});
