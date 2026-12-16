import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, describe, test } from "node:test";
import { isMain } from "./is-main.ts";

const dir = mkdtempSync(join(tmpdir(), "is-main-"));
after(() => rmSync(dir, { recursive: true, force: true }));

describe("isMain", () => {
  test("is false for a module that is not the entry script", () => {
    assert.strictEqual(isMain(import.meta.url, join(dir, "elsewhere.ts")), false);
    assert.strictEqual(isMain(import.meta.url, ""), false);
  });

  test("is true in the script Node runs, also through a symlink, and false in what it imports", () => {
    const helper = pathToFileURL(join(import.meta.dirname, "is-main.ts")).href;
    writeFileSync(join(dir, "dep.mjs"), `import { isMain } from ${JSON.stringify(helper)};\nexport const depIsMain = isMain(import.meta.url);\n`);
    writeFileSync(
      join(dir, "entry.mjs"),
      `import { isMain } from ${JSON.stringify(helper)};\nimport { depIsMain } from "./dep.mjs";\nconsole.log(JSON.stringify([isMain(import.meta.url), depIsMain]));\n`
    );
    symlinkSync(join(dir, "entry.mjs"), join(dir, "link.mjs"));
    for (const script of ["entry.mjs", "link.mjs"]) {
      const run = spawnSync(process.execPath, [join(dir, script)], { encoding: "utf8" });
      assert.strictEqual(run.status, 0, run.stderr);
      assert.deepStrictEqual(JSON.parse(run.stdout), [true, false]);
    }
  });
});
