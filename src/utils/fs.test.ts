import { afterEach, describe, expect, test } from "bun:test";
import { cleanupProjects, makeProject } from "../testing/fixtures";
import { join } from "node:path";
import { existsCaseExact, readJsonFile } from "./fs";

afterEach(cleanupProjects);

describe("existsCaseExact", () => {
  test("requires the exact case of every segment", () => {
    const cwd = makeProject({ "src/components/FanCard/fan-card.sb.ts": "" });
    expect(existsCaseExact(cwd, "src/components/FanCard/fan-card.sb.ts")).toBe(true);
    expect(existsCaseExact(cwd, "./src/components/FanCard/")).toBe(true);
    expect(existsCaseExact(cwd, "src/components/Fancard/fan-card.sb.ts")).toBe(false);
    expect(existsCaseExact(cwd, "src/components/FanCard/Fan-card.sb.ts")).toBe(false);
    expect(existsCaseExact(cwd, "src/missing/fan-card.sb.ts")).toBe(false);
  });

  test("compares names, so a filesystem that ignores case cannot answer for it", () => {
    const listing: Record<string, string[]> = { "/p": ["src"], "/p/src": ["Fancard"], "/p/src/Fancard": ["a.ts"] };
    const readDirectory = (directory: string) => listing[directory] ?? [];
    expect(existsCaseExact("/p", "src/Fancard/a.ts", readDirectory)).toBe(true);
    expect(existsCaseExact("/p", "src/FanCard/a.ts", readDirectory)).toBe(false);
  });
});

describe("readJsonFile", () => {
  test("parses strict JSON, and gives null for a missing or invalid file", () => {
    const cwd = makeProject({ "a.json": '{ "name": "x" }', "comments.json": '{ /* no */ "name": "x" }' });
    expect(readJsonFile(join(cwd, "a.json"))).toEqual({ name: "x" });
    expect(readJsonFile(join(cwd, "comments.json"))).toBeNull();
    expect(readJsonFile(join(cwd, "missing.json"))).toBeNull();
  });

  test("returns JSON of any shape, so a caller checks it before use (tsc enforces this)", () => {
    const cwd = makeProject({ "a.json": "[1, 2]" });
    const value = readJsonFile(join(cwd, "a.json"));
    // @ts-expect-error the file's content is not known to be a string
    const name: string | null = value;
    expect(Array.isArray(name)).toBe(true);
    expect(value).toEqual([1, 2]);
  });
});
