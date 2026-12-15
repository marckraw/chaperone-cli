/**
 * Pins today's file matching, so the move from Bun.Glob to another matcher (MAR-6003) cannot change
 * which files a rule sees without a test failing.
 *
 * fixtures/glob-conformance.json was recorded from Chaperone 0.12.1, where compileGlob uses Bun.Glob:
 * for every pattern, the paths `matchGlob` matched; for every set of exclude patterns, the paths
 * `compileExcludes` excluded. Patterns cover the built-in presets and every syntax feature; paths
 * cover dot folders, `[id]` and `(group)` folders, `+` and spaces in names, and nested packages.
 * Never edit the fixture by hand: a difference here means matching changed for real configs.
 */

import { describe, expect, test } from "bun:test";
import fixture from "./fixtures/glob-conformance.json" with { type: "json" };
import { compileExcludes, matchGlob } from "./glob.ts";

describe("glob conformance with Bun.Glob (0.12.1)", () => {
  test("the fixture covers enough to mean something", () => {
    expect(Object.keys(fixture.match).length).toBeGreaterThan(70);
    expect(fixture.exclude.length).toBeGreaterThan(15);
    expect(fixture.paths.length).toBeGreaterThan(60);
  });

  test("every pattern matches exactly the paths it matched before", () => {
    const differences: string[] = [];
    for (const [pattern, expected] of Object.entries(fixture.match)) {
      const matched = new Set(expected);
      for (const path of fixture.paths) {
        const now = matchGlob(path, pattern);
        if (now !== matched.has(path)) {
          differences.push(`${JSON.stringify(pattern)} ${now ? "now matches" : "no longer matches"} ${path}`);
        }
      }
    }
    expect(differences).toEqual([]);
  });

  test("every set of exclude patterns excludes exactly the paths it excluded before", () => {
    const differences: string[] = [];
    for (const { patterns, excluded } of fixture.exclude) {
      const matcher = compileExcludes(patterns);
      const before = new Set(excluded);
      for (const path of fixture.paths) {
        const now = matcher.excludes(path);
        if (now !== before.has(path)) {
          differences.push(`${JSON.stringify(patterns)} ${now ? "now excludes" : "no longer excludes"} ${path}`);
        }
      }
    }
    expect(differences).toEqual([]);
  });
});
