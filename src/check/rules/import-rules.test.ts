import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import type { ForbiddenImportRule, ImportBoundaryRule, PublicApiRule } from "../types.ts";
import { runForbiddenImportRule } from "./forbidden-import.ts";
import { runImportBoundaryRule } from "./import-boundary.ts";
import { runPublicApiRule } from "./public-api.ts";

afterEach(cleanupProjects);

const OPTIONS = { include: [], exclude: [] };

const TSCONFIG = JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } });

const LAYERS: ImportBoundaryRule = {
  type: "import-boundary",
  id: "layers",
  severity: "error",
  layers: {
    shared: { files: "src/shared/**/*.{ts,tsx}", allowImportsFrom: [] },
    features: { files: "src/features/**/*.{ts,tsx}", allowImportsFrom: ["shared"] },
  },
};

describe("import-boundary", () => {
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

    const result = await runImportBoundaryRule(LAYERS, { cwd, ...OPTIONS });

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
    assert.deepStrictEqual((await runImportBoundaryRule(LAYERS, { cwd, ...OPTIONS })).results, []);
  });

  test("honours includeTypeImports and includeDynamicImports", async () => {
    const cwd = makeProject({
      "src/features/x.ts": "export type X = 1;\n",
      "src/shared/a.ts": 'import type { X } from "../features/x";\nimport { type X as Y } from "../features/x";\n',
      "src/shared/b.ts": 'const lazy = () => import("../features/x");\n',
    });

    const withAll = await runImportBoundaryRule(LAYERS, { cwd, ...OPTIONS });
    assert.strictEqual(withAll.results.length, 3);

    const withoutTypesOrDynamic = await runImportBoundaryRule(
      { ...LAYERS, includeTypeImports: false, includeDynamicImports: false },
      { cwd, ...OPTIONS }
    );
    assert.deepStrictEqual(withoutTypesOrDynamic.results, []);
  });

  test("notes layers whose globs match no files", async () => {
    const cwd = makeProject({ "src/shared/a.ts": "" });
    const result = await runImportBoundaryRule(LAYERS, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.notices, ["layers with no matching files: features (src/features/**/*.{ts,tsx})"]);
  });
});

const PUBLIC_API: PublicApiRule = {
  type: "public-api",
  id: "barrels",
  severity: "error",
  modules: "src/features/*",
  files: "src/**/*.{ts,tsx}",
};

describe("public-api", () => {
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

    const result = await runPublicApiRule(PUBLIC_API, { cwd, ...OPTIONS });

    assert.deepStrictEqual(result.results.map((entry) => [entry.file, entry.context?.matchedText]), [
      ["src/app/deep-alias.ts", "@/features/auth/model/login"],
      ["src/app/deep.ts", "../features/auth/model/login"],
    ]);
  });

  test("allows deep imports inside the same module unless disabled", async () => {
    const cwd = makeProject({
      "src/features/auth/index.ts": 'export * from "./model/login";\n',
      "src/features/auth/model/login.ts": 'import { helper } from "../lib/helper";\n',
      "src/features/auth/lib/helper.ts": "export const helper = 1;\n",
    });

    assert.deepStrictEqual((await runPublicApiRule(PUBLIC_API, { cwd, ...OPTIONS })).results, []);
    assert.strictEqual((await runPublicApiRule({ ...PUBLIC_API, allowSameModule: false }, { cwd, ...OPTIONS })).results.length, 2);
  });

  test("accepts a barrel with another extension and honours a custom barrelFile", async () => {
    const cwd = makeProject({
      "src/features/ui/index.tsx": "export const Button = 1;\n",
      "src/features/api/public.ts": "export const api = 1;\n",
      "src/features/api/index.ts": "export const internal = 1;\n",
      "src/app/a.ts": 'import { Button } from "../features/ui";\nimport { api } from "../features/api/public";\n',
    });

    assert.strictEqual((await runPublicApiRule(PUBLIC_API, { cwd, ...OPTIONS })).results.length, 1);
    assert.deepStrictEqual((await runPublicApiRule({ ...PUBLIC_API, barrelFile: "public.ts" }, { cwd, ...OPTIONS })).results.map(
        (entry) => entry.context?.matchedText
      ), ["../features/ui"]);
  });
});

const FORBIDDEN: ForbiddenImportRule = {
  type: "forbidden-import",
  id: "tauri",
  severity: "error",
  files: "src/**/*.{ts,tsx}",
  restrictions: [{ source: "^@tauri-apps/", allowedIn: ["src/**/*.{api,bridge}.ts"] }],
};

describe("forbidden-import", () => {
  test("flags restricted imports outside allowedIn (braces supported)", async () => {
    const cwd = makeProject({
      "src/a.api.ts": 'import { invoke } from "@tauri-apps/api";\n',
      "src/b.bridge.ts": 'import { invoke } from "@tauri-apps/api";\n',
      "src/c.ts": 'import "server-only";\nimport { invoke } from "@tauri-apps/api";\n',
      "src/d.ts": 'export * from "@tauri-apps/api/core";\n',
      "src/e.ts": 'const x = require("@tauri-apps/api");\n',
    });

    const result = await runForbiddenImportRule(FORBIDDEN, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results.map((entry) => [entry.file, entry.line]), [
      ["src/c.ts", 2],
      ["src/d.ts", 1],
      ["src/e.ts", 1],
    ]);
  });

  test("ignores type-only imports unless includeTypeImports is set", async () => {
    const cwd = makeProject({
      "src/a.ts": 'import type { Event } from "@tauri-apps/api";\nimport { type Window } from "@tauri-apps/api/window";\n',
    });

    assert.deepStrictEqual((await runForbiddenImportRule(FORBIDDEN, { cwd, ...OPTIONS })).results, []);
    assert.strictEqual((await runForbiddenImportRule({ ...FORBIDDEN, includeTypeImports: true }, { cwd, ...OPTIONS })).results.length, 2);
  });

  test("checkPatterns skip comments, unless in is \"file\"", async () => {
    const cwd = makeProject({ "src/a.ts": "// invoke(1)\ninvoke(2); // invoke(2)\n", "src/b.ts": "/** never invoke() here */\n" });
    const run = async (scope?: "code" | "file") => {
      const { results } = await runForbiddenImportRule(
        {
          type: "forbidden-import",
          id: "invoke",
          severity: "error",
          files: "src/**/*.ts",
          checkPatterns: [{ pattern: "\\binvoke\\(", ...(scope && { in: scope }) }],
        },
        { cwd, include: [], exclude: [] }
      );
      return results.map((result) => `${result.file}:${result.line}`);
    };
    assert.deepEqual(await run(), ["src/a.ts:2"]);
    assert.deepEqual(await run("code"), ["src/a.ts:2"]);
    assert.deepEqual(await run("file"), ["src/a.ts:1", "src/b.ts:1"]);
  });

  test("checkPatterns flag code usage outside allowedIn", async () => {
    const cwd = makeProject({
      "src/a.api.ts": "invoke('x');\n",
      "src/b.ts": "const r = invoke('x');\n",
    });
    const result = await runForbiddenImportRule(
      {
        ...FORBIDDEN,
        restrictions: [],
        checkPatterns: [{ pattern: "\\binvoke\\(", allowedIn: ["src/**/*.api.ts"] }],
      },
      { cwd, ...OPTIONS }
    );
    assert.deepStrictEqual(result.results.map((entry) => [entry.file, entry.line]), [["src/b.ts", 1]]);
  });
});

describe("import-boundary layer overlap", () => {
  test("notes a layer whose files all belong to a later layer", async () => {
    const cwd = makeProject({ "src/check/rules/types.ts": "", "src/check/rules/regex.ts": "" });
    const result = await runImportBoundaryRule(
      {
        type: "import-boundary",
        id: "overlap",
        severity: "error",
        layers: {
          "rule-types": { files: "src/check/rules/types.ts", allowImportsFrom: [] },
          rules: { files: "src/check/rules/*.ts", allowImportsFrom: [] },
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
  test("import-boundary says when alias-like imports could not be followed", async () => {
    const cwd = makeProject({
      "src/shared/a.ts": 'import { x } from "@/features/x";\nimport React from "react";\n',
      "src/features/x.ts": "export const x = 1;\n",
    });
    const result = await runImportBoundaryRule(LAYERS, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results, []);
    assert.ok(result.notices?.[0]!.includes('1 alias-like import specifier(s) did not resolve to project files (e.g. "@/features/x")'));
  });
});

describe("public-api module discovery", () => {
  test("modules globs with ** keep modules apart", async () => {
    const cwd = makeProject({
      "src/app/area/features/auth/index.ts": "export {};\n",
      "src/app/area/features/auth/login.ts": 'import { x } from "../billing/internal";\n',
      "src/app/area/features/billing/index.ts": "export {};\n",
      "src/app/area/features/billing/internal.ts": "export const x = 1;\n",
    });
    const result = await runPublicApiRule(
      { ...PUBLIC_API, modules: "src/**/features/*" },
      { cwd, ...OPTIONS }
    );
    assert.deepStrictEqual(result.results.map((entry) => entry.file), ["src/app/area/features/auth/login.ts"]);
  });

  test("a modules glob that matches no directories checks nothing and says so", async () => {
    const cwd = makeProject({ "src/app/a.ts": "" });
    const result = await runPublicApiRule(PUBLIC_API, { cwd, ...OPTIONS });
    assert.strictEqual(result.filesChecked, 0);
    assert.deepStrictEqual(result.notices, ['"modules" (src/features/*) matched no module directories']);
  });
});

describe("summarizeRules", () => {
  test("uses the rule's own explanation when it checked nothing", async () => {
    const { summarizeRules } = await import("./index.ts");
    const summary = summarizeRules([PUBLIC_API], {
      barrels: { ruleId: "barrels", results: [], filesChecked: 0, notices: ['"modules" (src/features/*) matched no module directories'] },
    });
    assertMatchObject(summary[0], { status: "no-files", notices: ['"modules" (src/features/*) matched no module directories'] });
  });
});
