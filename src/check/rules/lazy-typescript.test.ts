import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { FAKE_BACKPACK, RESERVED_NAMES } from "../../testing/backbase-fixtures.ts";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";

afterEach(cleanupProjects);

test("loading the rule engine and running unrelated rules leaves TypeScript unloaded", () => {
  const cwd = makeProject({ ...FAKE_BACKPACK, "src/components/Button.ts": "// TODO as any" });
  // A fresh process checks module evaluation, independent of other tests' imports.
  const script = `
    const { runAllRules } = await import(${JSON.stringify(join(import.meta.dirname, "index.ts"))});
    const { createRequire } = await import("node:module");
    const cache = createRequire(import.meta.url).cache;
    const loaded = () => Object.keys(cache).some(path => /typescript[\\\\/]lib[\\\\/]typescript\\.js$/.test(path));
    const before = loaded();
    const options = { cwd: ${JSON.stringify(cwd)}, include: [], exclude: ["node_modules"] };
    const unrelated = await runAllRules({rules:{custom:[{type: "only-in",id:"todo",severity:"error",files:"src/**/*.ts",code: "TODO", in: "file",message:"No TODO"},{type: "only-in",id:"any",severity:"error",files:"src/**/*.ts",types:"any",message:"No any"}]}}, options);
    const afterUnrelated = loaded();
    const native = await runAllRules({rules:{custom:[${JSON.stringify(RESERVED_NAMES)}]}}, options);
    console.log(JSON.stringify({before, afterUnrelated, afterNative:loaded(), unrelated:unrelated.results.length, native:native.results.length}));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], { encoding: "utf8" });
  assert.strictEqual(result.status, 0, result.stderr);
  assert.deepStrictEqual(JSON.parse(result.stdout), {
    before: false, afterUnrelated: false, afterNative: true, unrelated: 1, native: 1,
  });
});
