import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { join } from "node:path";
import { existsCaseExact, readJsonFile } from "./fs.ts";

afterEach(cleanupProjects);

describe("existsCaseExact", () => {
  test("requires the exact case of every segment", () => {
    const cwd = makeProject({ "src/components/FanCard/fan-card.sb.ts": "" });
    assert.strictEqual(existsCaseExact(cwd, "src/components/FanCard/fan-card.sb.ts"), true);
    assert.strictEqual(existsCaseExact(cwd, "./src/components/FanCard/"), true);
    assert.strictEqual(existsCaseExact(cwd, "src/components/Fancard/fan-card.sb.ts"), false);
    assert.strictEqual(existsCaseExact(cwd, "src/components/FanCard/Fan-card.sb.ts"), false);
    assert.strictEqual(existsCaseExact(cwd, "src/missing/fan-card.sb.ts"), false);
  });

  test("compares names, so a filesystem that ignores case cannot answer for it", () => {
    const listing: Record<string, string[]> = { "/p": ["src"], "/p/src": ["Fancard"], "/p/src/Fancard": ["a.ts"] };
    const readDirectory = (directory: string) => listing[directory] ?? [];
    assert.strictEqual(existsCaseExact("/p", "src/Fancard/a.ts", readDirectory), true);
    assert.strictEqual(existsCaseExact("/p", "src/FanCard/a.ts", readDirectory), false);
  });
});

describe("readJsonFile", () => {
  test("parses strict JSON, and gives null for a missing or invalid file", () => {
    const cwd = makeProject({ "a.json": '{ "name": "x" }', "comments.json": '{ /* no */ "name": "x" }' });
    const value = readJsonFile(join(cwd, "a.json"));
    assert.deepStrictEqual(value, { name: "x" });
    assert.strictEqual(readJsonFile(join(cwd, "comments.json")), null);
    assert.strictEqual(readJsonFile(join(cwd, "missing.json")), null);
  });
});
