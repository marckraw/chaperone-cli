import { afterEach, describe, expect, test } from "bun:test";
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
    expect(which("tool", { path: `${other}:${join(root, "bin")}`, platform: "darwin" })).toBe(join(root, "bin", "tool"));
  });

  test("skips files without the execute bit, directories, and names that are nowhere", () => {
    const path = join(bin(), "bin");
    for (const name of ["plain", "folder", "nope", ""]) expect(which(name, { path, platform: "linux" })).toBeNull();
  });

  test("checks a name with a slash as it is, from cwd", () => {
    const root = bin();
    expect(which("./bin/tool", { path: "", cwd: root, platform: "linux" })).toBe(join(root, "bin", "tool"));
    expect(which("bin/tool", { path: "", cwd: root, platform: "linux" })).toBe(join(root, "bin", "tool"));
    expect(which(join(root, "bin", "plain"), { path: "", platform: "linux" })).toBeNull();
  });

  test("on Windows, tries the PATHEXT extensions and needs no execute bit", () => {
    const path = join(bin(), "bin");
    expect(which("run", { path, platform: "win32", pathExt: ".EXE;.CMD" })).toBe(join(path, "run.CMD"));
    expect(which("plain", { path, platform: "win32", pathExt: ".EXE" })).toBe(join(path, "plain"));
    expect(which("run", { path, platform: "win32", pathExt: ".EXE" })).toBeNull();
  });
});
