import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { createFileIndex } from "./file-index.ts";

afterEach(cleanupProjects);

describe("createFileIndex", () => {
  test("indexes files once, applying the global excludes", () => {
    const root = makeProject({
      "src/a.ts": "",
      "src/b.tsx": "",
      "node_modules/x/index.ts": "",
    });

    const index = createFileIndex(root, { exclude: ["node_modules"] });
    assert.deepStrictEqual(index.files, ["src/a.ts", "src/b.tsx"]);
    assert.strictEqual(index.has("src/a.ts"), true);
    assert.strictEqual(index.has("node_modules/x/index.ts"), false);
  });

  test("glob answers from the index and applies rule excludes", () => {
    const index = createFileIndex("/virtual", {
      files: ["src/a.ts", "src/a.test.ts", "src/deep/b.ts", "srcx/c.ts", "lib/d.ts"],
    });

    assert.deepStrictEqual(index.glob("src/**/*.ts"), ["src/a.test.ts", "src/a.ts", "src/deep/b.ts"]);
    assert.deepStrictEqual(index.glob("src/**/*.ts", ["**/*.test.ts"]), ["src/a.ts", "src/deep/b.ts"]);
    assert.deepStrictEqual(index.glob("**/*.ts", ["src"]), ["lib/d.ts", "srcx/c.ts"]);
    assert.deepStrictEqual(index.glob("src/a.ts"), ["src/a.ts"]);
  });

  test("tracks directories that contain files", () => {
    const index = createFileIndex("/virtual", {
      files: ["src/features/auth/index.ts", "src/features/billing/ui/x.tsx", "README.md"],
    });

    assert.strictEqual(index.hasDirectory("src/features/auth"), true);
    assert.strictEqual(index.hasDirectory("src/features/missing"), false);
    assert.deepStrictEqual(index.childDirectories("src/features"), [
      "src/features/auth",
      "src/features/billing",
    ]);
    assert.deepStrictEqual(index.childDirectories(""), ["src"]);
  });

  test("reads each file at most once", () => {
    const root = makeProject({ "a.txt": "first" });
    const index = createFileIndex(root);

    assert.strictEqual(index.read("a.txt"), "first");
    writeFileSync(join(root, "a.txt"), "second");
    assert.strictEqual(index.read("a.txt"), "first");
    assert.strictEqual(index.read("missing.txt"), null);
  });

  test("reads files ahead, and keeps them for read", async () => {
    // More files than are read at the same time
    const names = Array.from({ length: 50 }, (_, number) => `src/${number}.txt`);
    const root = makeProject(Object.fromEntries(names.map((name) => [name, `in ${name}`])));
    const index = createFileIndex(root);
    assert.strictEqual(index.read("src/1.txt"), "in src/1.txt");
    writeFileSync(join(root, "src/1.txt"), "changed after it was read");

    await index.readAhead(names);
    rmSync(join(root, "src"), { recursive: true });
    assert.deepStrictEqual(names.map((name) => index.read(name)), names.map((name) => `in ${name}`));
    assert.deepStrictEqual(index.unreadable(), []);
  });

  test("a file that can't be read ahead is null, and is reported when the index has it", async () => {
    const root = makeProject({ "here.txt": "here", "gone.txt": "gone" });
    const index = createFileIndex(root);
    rmSync(join(root, "gone.txt"));
    await index.readAhead(["here.txt", "gone.txt", "never.txt"]);
    assert.deepStrictEqual(["here.txt", "gone.txt", "never.txt"].map((path) => index.read(path)), ["here", null, null]);
    assert.deepStrictEqual(index.unreadable(), ["gone.txt"]);
  });

  test("a project given as text reads nothing from the disk", async () => {
    const root = makeProject({ "a.txt": "on the disk" });
    const index = createFileIndex(root, { contents: { "b.txt": "given" } });
    await index.readAhead(["a.txt", "b.txt"]);
    assert.deepStrictEqual([index.read("a.txt"), index.read("b.txt")], [null, "given"]);
  });
});
