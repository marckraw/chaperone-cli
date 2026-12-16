import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { which } from "./which.ts";

afterEach(cleanupProjects);

function bin(): string {
  const root = makeProject();
  mkdirSync(join(root, "bin", "folder"), { recursive: true });
  writeFileSync(join(root, "bin", "tool"), "");
  chmodSync(join(root, "bin", "tool"), 0o755);
  writeFileSync(join(root, "bin", "plain"), "");
  writeFileSync(join(root, "bin", "run.CMD"), "");
  return root;
}

describe("which", () => {
  test("finds a runnable file on the PATH, in PATH order", () => {
    const root = bin();
    const other = makeProject();
    assert.strictEqual(which("tool", { path: `${other}:${join(root, "bin")}`, platform: "darwin" }), join(root, "bin", "tool"));
  });

  test("skips files without the execute bit, directories, and names that are nowhere", () => {
    const path = join(bin(), "bin");
    for (const name of ["plain", "folder", "nope", ""]) assert.strictEqual(which(name, { path, platform: "linux" }), null);
  });

  test("checks a name with a slash as it is, from cwd", () => {
    const root = bin();
    assert.strictEqual(which("./bin/tool", { path: "", cwd: root, platform: "linux" }), join(root, "bin", "tool"));
    assert.strictEqual(which("bin/tool", { path: "", cwd: root, platform: "linux" }), join(root, "bin", "tool"));
    assert.strictEqual(which(join(root, "bin", "plain"), { path: "", platform: "linux" }), null);
  });

  test("on Windows, tries the PATHEXT extensions and needs no execute bit", () => {
    const path = join(bin(), "bin");
    assert.strictEqual(which("run", { path, platform: "win32", pathExt: ".EXE;.CMD" }), join(path, "run.CMD"));
    assert.strictEqual(which("plain", { path, platform: "win32", pathExt: ".EXE" }), join(path, "plain"));
    assert.strictEqual(which("run", { path, platform: "win32", pathExt: ".EXE" }), null);
  });
});
