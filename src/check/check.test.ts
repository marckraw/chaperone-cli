import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { check } from "./index.ts";

afterEach(cleanupProjects);

describe("check runs the rules, and no other tool", () => {
  const TOOLS = ["tsc", "eslint", "prettier"];
  /** Each one says it started, and fails as a tool with findings does. */
  const FAKE_TOOL = '#!/bin/sh\necho "$0" >> "$(dirname "$0")/../../started.log"\nexit 1\n';

  function projectWithTools(files: Record<string, string>): string {
    const cwd = makeProject({
      "tsconfig.json": '{ "include": ["src"] }',
      "eslint.config.js": "export default [];\n",
      ".prettierrc": "{}",
      "src/a.ts": "const n: number = 'text'\n",
      ...Object.fromEntries(TOOLS.map((tool) => [`node_modules/.bin/${tool}`, FAKE_TOOL])),
      ...files,
    });
    for (const tool of TOOLS) chmodSync(join(cwd, "node_modules/.bin", tool), 0o755);
    return cwd;
  }

  const NO_TODO = { id: "no-todo", type: "regex", severity: "error", files: "src/**/*.ts", pattern: "TODO", in: "file", message: "No TODOs" };

  test("TypeScript, ESLint and Prettier are set up and would all fail: none starts, and the rules pass", async () => {
    const cwd = projectWithTools({ ".chaperone.json": JSON.stringify({ version: "1.0.0", rules: { custom: [NO_TODO] } }) });
    const summary = await check({ cwd, format: "json" });
    assert.strictEqual(summary.success, true);
    assert.deepStrictEqual(summary.results, []);
    assert.deepStrictEqual(summary.diagnostics, []);
    assert.strictEqual(existsSync(join(cwd, "started.log")), false);
  });

  test("settings from before 0.15.0 start nothing either, and the ones that are on get a warning", async () => {
    const cwd = projectWithTools({
      ".chaperone.json": JSON.stringify({
        version: "1.0.0",
        rules: { typescript: { enabled: true }, eslint: { args: ["--max-warnings", "0"] }, prettier: { enabled: false }, custom: [NO_TODO] },
      }),
    });
    const summary = await check({ cwd, format: "json" });
    assert.strictEqual(summary.success, true);
    assert.strictEqual(existsSync(join(cwd, "started.log")), false);
    assert.deepStrictEqual(summary.diagnostics?.map(({ level, path }) => ({ level, path })), [
      { level: "warning", path: "rules.typescript" },
      { level: "warning", path: "rules.eslint" },
    ]);
  });
});
