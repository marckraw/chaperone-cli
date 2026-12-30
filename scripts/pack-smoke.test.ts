import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { tarballProblems } from "./pack-smoke.ts";

const REQUIRED = ["dist/cli.js", "dist/index.js", "dist/index.d.ts", "dist/presets/index.js", "dist/check/run/worker.js"];

describe("tarballProblems", () => {
  test("dist/ with README.md, LICENSE and package.json is right", () => {
    assert.deepEqual(tarballProblems([...REQUIRED, "dist/version.js", "README.md", "LICENSE", "package.json"]), []);
  });

  test("the sources, tests, test helpers and fixtures are not", () => {
    assert.deepEqual(
      tarballProblems([
        ...REQUIRED,
        "src/cli.ts",
        "dist/update-notifier.test.js",
        "dist/update-notifier.test.d.ts",
        "dist/testing/fixtures.js",
        "dist/check/rules/__fixtures__/config.json",
        "MIGRATION.md",
      ]),
      [
        "not part of the package: src/cli.ts",
        "a test: dist/update-notifier.test.js",
        "a test: dist/update-notifier.test.d.ts",
        "a test helper or fixture: dist/testing/fixtures.js",
        "a test helper or fixture: dist/check/rules/__fixtures__/config.json",
        "not part of the package: MIGRATION.md",
      ]
    );
  });

  test("a package without its entry points is not", () => {
    assert.deepEqual(tarballProblems(["package.json", "dist/index.js"]), [
      "missing: dist/cli.js",
      "missing: dist/index.d.ts",
      "missing: dist/presets/index.js",
      "missing: dist/check/run/worker.js",
    ]);
  });
});
