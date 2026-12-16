import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import { REGISTERED_IN_MAP, REGISTERED_SCHEMAS } from "../../testing/backbase-fixtures.ts";
import type { RegisteredInMapRule } from "../types.ts";
import { runRegisteredInMapRule } from "./registered-in-map.ts";
import { createRuleContext } from "./utils/rule-context.ts";

afterEach(cleanupProjects);

function run(files: Record<string, string> = {}, options: Partial<RegisteredInMapRule> = {}) {
  const cwd = makeProject({ ...REGISTERED_SCHEMAS, ...files });
  return runRegisteredInMapRule({ ...REGISTERED_IN_MAP, ...options }, { cwd, include: [], exclude: ["node_modules"] });
}

describe("registered-in-map", () => {
  test("a clean fixture passes, including imported object spreads", async () => {
    assert.deepStrictEqual((await run()).results, []);
  });

  test("reads the real boilerplate schemas and trimmed map, including schema-only settings", async () => {
    const fixture = (file: string) => readFileSync(join(import.meta.dirname, "__fixtures__/backpack-boilerplate", file), "utf8");
    const cwd = makeProject({
      "src/components/page.sb.ts": fixture("page.sb.ts.txt"),
      "src/components/settings.sb.ts": fixture("settings.sb.ts.txt"),
      "src/components/component-list.ts": fixture("component-list.ts.txt"),
      "tsconfig.json": fixture("tsconfig.json.txt"),
    });
    const result = await runRegisteredInMapRule(REGISTERED_IN_MAP, { cwd, include: [], exclude: ["node_modules"] });
    assert.strictEqual(result.filesChecked, 2);
    assert.deepStrictEqual(result.results, []);

    // Removing the real InternalComponents spread must make settings unregistered.
    const missing = makeProject({
      "src/components/settings.sb.ts": fixture("settings.sb.ts.txt"),
      "src/components/component-list.ts": fixture("component-list.ts.txt").replace("  ...InternalComponents,", ""),
    });
    const broken = await runRegisteredInMapRule(REGISTERED_IN_MAP, { cwd: missing, include: [], exclude: [] });
    assert.strictEqual(broken.results.length, 1);
    assert.strictEqual(broken.results[0]?.context?.symbol, "settings");
  });

  test("one missing schema produces one violation, with its schema name and location", async () => {
    const result = await run({ "src/card.sb.ts": 'export default {\n name: "card", schema: {}\n};' });
    assert.strictEqual(result.filesChecked, 2);
    assert.strictEqual(result.results.length, 1);
    assertMatchObject(result.results[0], { file: "src/card.sb.ts", line: 2, rule: "registered-in-map/schema-is-registered", context: { symbol: "card" } });
  });

  test("supports aliases, re-exported spreads, nested spreads, shorthand and computed literal keys", async () => {
    const result = await run({
      "tsconfig.json": '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}',
      "src/constants.ts": 'export const key = "hero" as const;',
      "src/hero.sb.ts": 'import { key as name } from "@/constants"; const schema = { name } satisfies object; export { schema as default };',
      "src/components/local.ts": 'import { key } from "../constants"; const Hero = 1; const inner = { [key]: Hero }; export const LocalComponents = { ...inner };',
      "src/components/barrel.ts": 'export { LocalComponents as Local } from "./local";',
      "src/components/component-list.ts": 'import { Local as Components } from "./barrel"; const extras = {}; export const map = ({ ...extras, ...Components } as const);',
    });
    assert.deepStrictEqual(result.results, []);
  });

  test("reads finite map keys declared by an installed package", async () => {
    const result = await run({
      "node_modules/design-system/package.json": '{"types":"./index.d.ts"}',
      "node_modules/design-system/index.d.ts": 'export declare const Components: { hero: unknown };',
      "src/components/component-list.ts": 'import { Components } from "design-system"; export default { ...Components };',
    });
    assert.deepStrictEqual(result.results, []);
  });

  test("an open dictionary declaration cannot prove which keys are registered", async () => {
    const result = await run({
      "node_modules/design-system/package.json": '{"types":"./index.d.ts"}',
      "node_modules/design-system/index.d.ts": 'export declare const Components: { [key: string]: unknown };',
      "src/components/component-list.ts": 'import { Components } from "design-system"; export default { ...Components };',
    });
    assert.ok(result.results[0]?.message.includes("Cannot enumerate keys"));
  });

  test("uses keys, rather than string occurrences, nested keys or component values", async () => {
    const result = await run({
      "src/components/component-list.ts": '// hero\nexport default { other: "hero", nested: { hero: 1 } };',
    });
    assert.strictEqual(result.results[0]?.context?.symbol, "hero");
  });

  test("honors spread overrides when reading the schema name", async () => {
    const result = await run({
      "src/hero.sb.ts": 'const base = { name: "old" }; export default { ...base, name: "hero" };',
    });
    assert.deepStrictEqual(result.results, []);
  });

  test("allows selecting named map and schema exports", async () => {
    const result = await run({
      "src/hero.sb.ts": 'export const metadata = {}; export const schema = { name: "hero" };',
      "src/components/component-list.ts": 'export const unrelated = {}; export const Components = { hero: 1 };',
    }, { mapExport: "Components", schemaExport: "schema" });
    assert.deepStrictEqual(result.results, []);
  });

  for (const files of [
    { "src/hero.sb.ts": "export default { name: ;" },
    { "src/components/component-list.ts": "export default { hero: ;" },
    { "src/components/local.ts": "export const LocalComponents = { hero: ;" },
    { "src/hero.sb.ts": 'export default { name: getName() };' },
    { "src/hero.sb.ts": 'export default { schema: { name: "hero" } };' },
    { "src/hero.sb.ts": 'export default { name: "" };' },
    { "src/components/component-list.ts": 'export default { ...Missing };' },
    { "src/components/component-list.ts": 'import { Missing } from "./missing"; export default { ...Missing };' },
    { "src/components/component-list.ts": 'const a = { ...b }; const b = { ...a }; export default a;' },
    { "src/components/component-list.ts": 'export const a = {}; export const b = {};' },
    { "src/components/component-list.ts": 'export default getMap();' },
    { "src/components/component-list.ts": 'export default { [getKey()]: 1 };' },
  ] as Record<string, string>[]) {
    test(`malformed or unresolved inputs are errors even with warning severity`, async () => {
      const result = await run(files, { severity: "warning" });
      assert.strictEqual(result.results.length, 1);
      assertMatchObject(result.results[0], { severity: "error" });
      assert.ok(result.results[0]?.message.includes("Cannot check registration:"));
    });
  }

  test("missing map files fail clearly with a path", async () => {
    const result = await run({}, { mapFile: "src/missing.ts" });
    assertMatchObject(result.results[0], { file: "src/missing.ts", severity: "error" });
    assert.ok(result.results[0]?.message.includes("Cannot read TypeScript file"));
  });

  test("respects schema excludes and custom message/severity", async () => {
    const result = await run({ "src/card.sb.ts": 'export default { name: "card" };' }, {
      exclude: ["**/hero.sb.ts"], severity: "warning", message: "Register the schema",
    });
    assert.strictEqual(result.filesChecked, 1);
    assertMatchObject(result.results[0], { severity: "warning", message: 'Register the schema (schema "card" is not registered in src/components/component-list.ts)' });
  });

  describe("exceptionsFile", () => {
    const EXCEPTIONS = "src/components/component-map.exceptions.json";
    const UNREGISTERED = {
      "src/settings.sb.ts": 'export default { name: "settings" };',
      "src/card.sb.ts": 'export default { name: "card" };',
    };

    test("names it lists, with their reason, pass; the others still fail", async () => {
      const result = await run({ ...UNREGISTERED, [EXCEPTIONS]: '{ "settings": "Rendered by the layout, never placed", "gone": "No such schema" }' }, { exceptionsFile: EXCEPTIONS });
      assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol), ["card"]);
    });

    test("an empty file excepts nothing", async () => {
      const result = await run({ ...UNREGISTERED, [EXCEPTIONS]: "{}" }, { exceptionsFile: EXCEPTIONS });
      assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol).sort(), ["card", "settings"]);
    });

    for (const [content, reason] of [
      [undefined, "Cannot read exceptions file"],
      ["{ settings: 1 }", "is not valid JSON"],
      ['["settings"]', "must be a JSON object mapping schema names"],
      ['{ "settings": true }', 'the reason for "settings" must be a string'],
    ] as const) {
      test(`a missing or malformed file is a rule error, at the file: ${JSON.stringify(content)}`, async () => {
        const result = await run({ ...UNREGISTERED, ...(content === undefined ? {} : { [EXCEPTIONS]: content }) }, { exceptionsFile: EXCEPTIONS, severity: "warning" });
        assert.strictEqual(result.results.length, 1);
        assertMatchObject(result.results[0], { file: EXCEPTIONS, severity: "error", ruleError: true });
        assert.ok(result.results[0]?.message.includes(reason));
      });
    }
  });

  test("--since still catches map/spread changes affecting unchanged schemas", async () => {
    const cwd = makeProject({ ...REGISTERED_SCHEMAS, "src/components/local.ts": "export const LocalComponents = {};" });
    const context = createRuleContext(cwd, [], { changedFiles: new Set(["src/components/local.ts"]) });
    const result = await runRegisteredInMapRule(REGISTERED_IN_MAP, { cwd, include: [], exclude: [], context });
    assert.strictEqual(result.results[0]?.context?.symbol, "hero");
  });
});
