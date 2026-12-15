/**
 * The public API (src/index.ts), used the way code that imports Chaperone as a library uses it.
 * tsc compiles this file in `bun run check`, so a change to these signatures that would break such
 * code fails the check.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { readJsonFile, type AnalyzeResult, type CustomRule } from "./index.ts";
import { cleanupProjects, makeProject } from "./testing/fixtures.ts";

afterEach(cleanupProjects);

describe("the public API, as a consumer uses it", () => {
  test("readJsonFile takes the type of the content the caller knows the file holds", () => {
    const path = join(makeProject({ "package.json": '{ "name": "x" }' }), "package.json");
    const manifest: { name: string } | null = readJsonFile<{ name: string }>(path);
    expect(manifest?.name).toBe("x");
    const inferred: { name: string } | null = readJsonFile(path);
    expect(inferred?.name).toBe("x");
    const json = readJsonFile(path);
    expect(json).toEqual({ name: "x" });
  });

  test("an AnalyzeResult's rules are CustomRules", () => {
    const result: AnalyzeResult = {
      success: true,
      extractedRules: [],
      addedRules: [],
      skippedRules: [],
      skippedInstructions: [],
      summary: "",
      aiFiles: [],
    };
    const extracted: CustomRule[] = result.extractedRules;
    const added: CustomRule[] = result.addedRules;
    const skipped: CustomRule[] = result.skippedRules.map((entry) => entry.rule);
    expect([extracted, added, skipped]).toEqual([[], [], []]);
  });
});
