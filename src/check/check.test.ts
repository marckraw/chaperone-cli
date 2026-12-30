import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { check } from "./index.ts";

afterEach(cleanupProjects);

describe("check looks once for the texts that patterns need", () => {
  test("every rule still finds what it looks for, wherever that is", async () => {
    const code = (id: string, pattern: string | string[], more: object = {}): object => ({ id, type: "only-in", severity: "error", files: "src/**/*.ts", code: pattern, message: id, ...more });
    const cwd = makeProject({
      "src/a.ts": 'import x from "lodash";\nfetch(x);\n',
      "src/b.ts": "// fetch(x)\nconst color = '#aabbcc';\n",
      "src/c.ts": "export const nothing = 1;\n",
      ".chaperone.json": JSON.stringify({
        version: "1.0.0",
        rules: {
          custom: [
            code("fetch", "\\bfetch\\s*\\("),
            code("fetch-anywhere", "\\bfetch\\s*\\(", { in: "file" }),
            code("any-case", "FETCH", { flags: "i", in: "file" }),
            code("color-or-lodash", ["#[0-9a-f]{6}\\b", 'from "lodash"']),
            code("axios", "\\baxios\\b"),
            code("import", "\\baxios\\b", { import: "lodash" }),
          ],
        },
      }),
    });
    const { results } = await check({ cwd, format: "json" });
    assert.deepStrictEqual(results.map(({ message, file, line }) => `${message} ${file}:${line}`), [
      "fetch src/a.ts:2",
      "fetch-anywhere src/a.ts:2",
      "fetch-anywhere src/b.ts:1",
      "any-case src/a.ts:2",
      "any-case src/b.ts:1",
      "color-or-lodash src/a.ts:1",
      "color-or-lodash src/b.ts:2",
      "import src/a.ts:1",
    ]);
  });
});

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

  const NO_TODO = { id: "no-todo", type: "only-in", severity: "error", files: "src/**/*.ts", code: "TODO", in: "file", message: "No TODOs" };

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
