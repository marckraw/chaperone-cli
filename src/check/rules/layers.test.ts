import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import { validateRule } from "../config-schema.ts";
import type { LayersRule } from "../types.ts";
import { runLayersRule } from "./layers.ts";

afterEach(cleanupProjects);

const OPTIONS = { include: [], exclude: [] };

const TSCONFIG = JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } });

const LAYERS: LayersRule = {
  type: "layers",
  id: "layers",
  severity: "error",
  layers: {
    shared: { files: "src/shared/**/*.{ts,tsx}", mayUse: [] },
    features: { files: "src/features/**/*.{ts,tsx}", mayUse: ["shared"] },
  },
};

describe("mayUse", () => {
  test("flags relative, aliased, directory and .js imports across layers", async () => {
    const cwd = makeProject({
      "tsconfig.json": TSCONFIG,
      "src/features/auth/index.ts": "export const login = 1;\n",
      "src/features/auth/model.ts": "export const model = 1;\n",
      "src/shared/a.ts": 'import { login } from "../features/auth";\n',
      "src/shared/b.ts": 'import { login } from "@/features/auth";\n',
      "src/shared/c.ts": 'import { model } from "../features/auth/model.js";\n',
      "src/shared/d.ts": 'export { model } from "@/features/auth/model";\n',
      "src/features/auth/ok.ts": 'import { a } from "@/shared/a";\nimport { b } from "../../shared/b";\n',
    });

    const result = await runLayersRule(LAYERS, { cwd, ...OPTIONS });

    assert.deepStrictEqual(result.results.map((entry) => [entry.file, entry.context?.matchedText]), [
      ["src/shared/a.ts", "../features/auth"],
      ["src/shared/b.ts", "@/features/auth"],
      ["src/shared/c.ts", "../features/auth/model.js"],
      ["src/shared/d.ts", "@/features/auth/model"],
    ]);
    assert.strictEqual(result.results[1]!.context?.actualValue, 'Imports src/features/auth/index.ts (layer "features")');
  });

  test("ignores commented-out imports and imports inside strings", async () => {
    const cwd = makeProject({
      "src/features/x.ts": "export const x = 1;\n",
      "src/shared/a.ts": '// import { x } from "../features/x";\nconst s = "import { x } from \'../features/x\'";\n',
    });
    assert.deepStrictEqual((await runLayersRule(LAYERS, { cwd, ...OPTIONS })).results, []);
  });

  test("honours includeTypeImports and includeDynamicImports", async () => {
    const cwd = makeProject({
      "src/features/x.ts": "export type X = 1;\n",
      "src/shared/a.ts": 'import type { X } from "../features/x";\nimport { type X as Y } from "../features/x";\n',
      "src/shared/b.ts": 'const lazy = () => import("../features/x");\n',
    });

    const withAll = await runLayersRule(LAYERS, { cwd, ...OPTIONS });
    assert.strictEqual(withAll.results.length, 3);

    const withoutTypesOrDynamic = await runLayersRule(
      { ...LAYERS, includeTypeImports: false, includeDynamicImports: false },
      { cwd, ...OPTIONS }
    );
    assert.deepStrictEqual(withoutTypesOrDynamic.results, []);
  });

  test("notes layers whose globs match no files", async () => {
    const cwd = makeProject({ "src/shared/a.ts": "" });
    const result = await runLayersRule(LAYERS, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.notices, ["layers with no matching files: features (src/features/**/*.{ts,tsx})"]);
  });
});

const MODULES: LayersRule = {
  type: "layers",
  id: "barrels",
  severity: "error",
  layers: { features: { modules: "src/features/*" } },
  files: "src/**/*.{ts,tsx}",
};

describe("modules", () => {
  test("allows imports through the barrel (directory import) and flags deep imports", async () => {
    const cwd = makeProject({
      "tsconfig.json": TSCONFIG,
      "src/features/auth/index.ts": 'export { login } from "./model/login";\n',
      "src/features/auth/model/login.ts": "export const login = 1;\n",
      "src/app/good.ts": 'import { login } from "../features/auth";\nimport { login as l } from "@/features/auth";\n',
      "src/app/explicit.ts": 'import { login } from "../features/auth/index";\n',
      "src/app/deep.ts": 'import { login } from "../features/auth/model/login";\n',
      "src/app/deep-alias.ts": 'import { login } from "@/features/auth/model/login";\n',
    });

    const result = await runLayersRule(MODULES, { cwd, ...OPTIONS });

    assert.deepStrictEqual(result.results.map((entry) => [entry.file, entry.context?.matchedText]), [
      ["src/app/deep-alias.ts", "@/features/auth/model/login"],
      ["src/app/deep.ts", "../features/auth/model/login"],
    ]);
  });

  test("allows a module to import its own files", async () => {
    const cwd = makeProject({
      "src/features/auth/index.ts": 'export * from "./model/login";\n',
      "src/features/auth/model/login.ts": 'import { helper } from "../lib/helper";\n',
      "src/features/auth/lib/helper.ts": "export const helper = 1;\n",
    });

    assert.deepStrictEqual((await runLayersRule(MODULES, { cwd, ...OPTIONS })).results, []);
  });

  test("accepts a barrel with another extension and honours a custom entry", async () => {
    const cwd = makeProject({
      "src/features/ui/index.tsx": "export const Button = 1;\n",
      "src/features/api/public.ts": "export const api = 1;\n",
      "src/features/api/index.ts": "export const internal = 1;\n",
      "src/app/a.ts": 'import { Button } from "../features/ui";\nimport { api } from "../features/api/public";\n',
    });

    assert.strictEqual((await runLayersRule(MODULES, { cwd, ...OPTIONS })).results.length, 1);
    assert.deepStrictEqual((await runLayersRule({ ...MODULES, layers: { features: { modules: "src/features/*", entry: "public.ts" } } }, { cwd, ...OPTIONS })).results.map(
        (entry) => entry.context?.matchedText
      ), ["../features/ui"]);
  });
});

describe("mayUse and modules in one rule", () => {
  const BOTH: LayersRule = {
    type: "layers",
    id: "architecture",
    severity: "error",
    layers: {
      shared: { files: "src/shared/**", mayUse: [] },
      features: { modules: "src/features/*", mayUse: ["shared"] },
      app: { files: "src/app/**" },
    },
  };
  const FEATURES = {
    "src/features/cart/index.ts": 'export * from "./total";\n',
    "src/features/cart/total.ts": 'import { round } from "../../shared/round";\nexport const total = 0;\n',
    "src/shared/round.ts": "export const round = 0;\n",
  };

  test("each import is held to both, and is one mistake at most", async () => {
    const cwd = makeProject({
      ...FEATURES,
      "src/shared/up.ts": 'import { total } from "../features/cart/total";\n',
      "src/app/page.ts": 'import { total } from "../features/cart";\nimport { total as deep } from "../features/cart/total";\n',
      "src/features/order/index.ts": 'import { page } from "../../app/page";\nimport { total } from "../cart/total";\n',
    });
    const result = await runLayersRule(BOTH, { cwd, ...OPTIONS });
    assert.deepEqual(
      result.results.map((entry) => [entry.file, entry.line, entry.message]),
      [
        ["src/app/page.ts", 2, 'Import "src/features/cart" through its index.ts, not a file inside it'],
        ["src/features/order/index.ts", 1, 'Layer "features" may not use layer "app". It may use: shared'],
        ["src/features/order/index.ts", 2, '"src/features/order" may not use "src/features/cart": modules of layer "features" stay apart'],
        ["src/shared/up.ts", 1, 'Layer "shared" may not use layer "features". It may use: none'],
      ]
    );
    assert.deepEqual(result.notices, []);
  });

  test("modules of one layer stay apart, unless the layer may use itself", async () => {
    const cwd = makeProject({
      "src/features/auth/index.ts": "export const user = 1;\n",
      "src/features/auth/model.ts": 'import { user } from "./index.ts";\n',
      "src/features/cart/index.ts": 'import { user } from "../auth";\n',
      "src/features/registry.ts": 'import { user } from "./auth";\n',
    });
    const run = async (mayUse?: string[]) => {
      const layers = { features: { files: "src/features/**", modules: "src/features/*", ...(mayUse && { mayUse }) } };
      const { results } = await runLayersRule({ type: "layers", id: "l", severity: "error", layers }, { cwd, ...OPTIONS });
      return results.map((result) => `${result.file}: ${result.message}`);
    };
    assert.deepStrictEqual(await run([]), [
      'src/features/cart/index.ts: "src/features/cart" may not use "src/features/auth": modules of layer "features" stay apart',
    ]);
    assert.deepStrictEqual(await run(["features"]), []);
    assert.deepStrictEqual(await run(), []);
  });

  test("a file outside every layer may not reach into a module either, unless files leaves it out", async () => {
    const cwd = makeProject({ ...FEATURES, "scripts/report.mjs": 'import { total } from "../src/features/cart/total.ts";\n' });
    assert.deepEqual((await runLayersRule(BOTH, { cwd, ...OPTIONS })).results.map((entry) => entry.file), ["scripts/report.mjs"]);
    assert.deepEqual((await runLayersRule({ ...BOTH, files: "src/**" }, { cwd, ...OPTIONS })).results, []);
  });

  test("validation: a layer needs files, and a rule something to check", () => {
    const messages = (layers: Record<string, unknown>): string[] =>
      validateRule({ type: "layers", id: "r", severity: "error", layers }, "c", []).diagnostics.map((one) => one.message);
    assert.match(messages({ a: { mayUse: [] } })[0] ?? "", /has no files: add "files" or "modules"/);
    assert.match(messages({ a: { files: "a/**" } })[0] ?? "", /give a layer "mayUse" or "modules"/);
    assert.match(messages({ a: { files: "a/**", mayUse: [], entry: "x.ts" } })[0] ?? "", /no effect without "modules"/);
    assert.match(messages({ app: { files: "a/**", mayUse: ["ap"] } })[0] ?? "", /unknown layer "ap".*did you mean "app"/);
    assert.deepEqual(messages({ a: { modules: "a/*" } }), []);
  });
});

describe("overlapping layers", () => {
  test("notes a layer whose files all belong to a later layer", async () => {
    const cwd = makeProject({ "src/check/rules/types.ts": "", "src/check/rules/regex.ts": "" });
    const result = await runLayersRule(
      {
        type: "layers",
        id: "overlap",
        severity: "error",
        layers: {
          "rule-types": { files: "src/check/rules/types.ts", mayUse: [] },
          rules: { files: "src/check/rules/*.ts", mayUse: [] },
        },
      },
      { cwd, include: [], exclude: [] }
    );
    assert.deepStrictEqual(result.notices, [
      "layers whose files all match a later layer (the layer listed last wins): rule-types",
    ]);
  });
});

describe("unresolved aliases", () => {
  test("says when alias-like imports could not be followed", async () => {
    const cwd = makeProject({
      "src/shared/a.ts": 'import { x } from "@/features/x";\nimport React from "react";\n',
      "src/features/x.ts": "export const x = 1;\n",
    });
    const result = await runLayersRule(LAYERS, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results, []);
    assert.ok(result.notices?.[0]!.includes('1 alias-like import specifier(s) did not resolve to project files (e.g. "@/features/x")'));
  });
});

describe("which folders are modules", () => {
  test("modules globs with ** keep modules apart", async () => {
    const cwd = makeProject({
      "src/app/area/features/auth/index.ts": "export {};\n",
      "src/app/area/features/auth/login.ts": 'import { x } from "../billing/internal";\n',
      "src/app/area/features/billing/index.ts": "export {};\n",
      "src/app/area/features/billing/internal.ts": "export const x = 1;\n",
    });
    const result = await runLayersRule(
      { ...MODULES, layers: { features: { modules: "src/**/features/*" } } },
      { cwd, ...OPTIONS }
    );
    assert.deepStrictEqual(result.results.map((entry) => entry.file), ["src/app/area/features/auth/login.ts"]);
  });

  test("a modules glob that matches no directories checks nothing and says so", async () => {
    const cwd = makeProject({ "src/app/a.ts": "" });
    const result = await runLayersRule(MODULES, { cwd, ...OPTIONS });
    assert.strictEqual(result.filesChecked, 0);
    assert.deepStrictEqual(result.notices, ['"modules" of layer "features" (src/features/*) matched no folders']);
  });
});

describe("summarizeRules", () => {
  test("uses the rule's own explanation when it checked nothing", async () => {
    const { summarizeRules } = await import("./index.ts");
    const summary = summarizeRules([MODULES], {
      barrels: { ruleId: "barrels", results: [], filesChecked: 0, notices: ['"modules" of layer "features" (src/features/*) matched no folders'] },
    });
    assertMatchObject(summary[0], { status: "no-files", notices: ['"modules" of layer "features" (src/features/*) matched no folders'] });
  });
});
