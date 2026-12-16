import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { parseJsonc } from "./jsonc.ts";
import { createModuleResolver, matchTsconfigPaths } from "./module-resolver.ts";

afterEach(cleanupProjects);

describe("parseJsonc", () => {
  test("accepts comments and trailing commas, and keeps // inside strings", () => {
    assert.deepStrictEqual(parseJsonc(`{
        // comment
        "a": "http://example.com", /* block */
        "b": [1, 2,],
      }`), { a: "http://example.com", b: [1, 2] });
  });
});

describe("matchTsconfigPaths", () => {
  test("prefers exact matches, then the longest prefix", () => {
    const paths = {
      pathsBase: "/root",
      paths: { "@/*": ["src/*"], "@/features/*": ["src/modules/*"], "@config": ["config/index.ts"] },
    };
    assert.deepStrictEqual(matchTsconfigPaths("@/features/auth", paths), ["/root/src/modules/auth"]);
    assert.deepStrictEqual(matchTsconfigPaths("@/shared/ui", paths), ["/root/src/shared/ui"]);
    assert.deepStrictEqual(matchTsconfigPaths("@config", paths), ["/root/config/index.ts"]);
    assert.deepStrictEqual(matchTsconfigPaths("react", paths), []);
  });
});

describe("createModuleResolver", () => {
  test("resolves relative files, directory index files and .js specifiers for .ts sources", () => {
    const root = makeProject({
      "src/app/main.ts": "",
      "src/features/auth/index.ts": "",
      "src/lib/util.ts": "",
      "src/lib/view.tsx": "",
      "src/data.json": "{}",
    });
    const resolver = createModuleResolver({ root });

    assert.strictEqual(resolver.resolve("../features/auth", "src/app/main.ts"), "src/features/auth/index.ts");
    assert.strictEqual(resolver.resolve("../lib/util", "src/app/main.ts"), "src/lib/util.ts");
    assert.strictEqual(resolver.resolve("../lib/util.js", "src/app/main.ts"), "src/lib/util.ts");
    assert.strictEqual(resolver.resolve("../lib/view.js", "src/app/main.ts"), "src/lib/view.tsx");
    assert.strictEqual(resolver.resolve("../data.json", "src/app/main.ts"), "src/data.json");
    assert.strictEqual(resolver.resolve("../missing", "src/app/main.ts"), null);
    assert.strictEqual(resolver.resolve("react", "src/app/main.ts"), null);
    assert.strictEqual(resolver.resolve("../../../outside", "src/app/main.ts"), null);
  });

  test("resolves tsconfig paths aliases from the nearest tsconfig.json", () => {
    const root = makeProject({
      "tsconfig.json": `{
        // JSONC is fine
        "compilerOptions": { "paths": { "@/*": ["./src/*"], }, },
      }`,
      "src/app/main.ts": "",
      "src/features/auth/index.ts": "",
      "src/shared/ui/button.tsx": "",
    });
    const resolver = createModuleResolver({ root });

    assert.strictEqual(resolver.resolve("@/features/auth", "src/app/main.ts"), "src/features/auth/index.ts");
    assert.strictEqual(resolver.resolve("@/shared/ui/button", "src/app/main.ts"), "src/shared/ui/button.tsx");
    assert.strictEqual(resolver.resolve("@/missing", "src/app/main.ts"), null);
  });

  test("a nearest tsconfig.json that is an array is a config without paths, not a missing one", () => {
    const root = makeProject({
      "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
      "src/app/tsconfig.json": "[]",
      "src/app/main.ts": "",
      "src/features/auth/index.ts": "",
    });
    const resolver = createModuleResolver({ root });

    assert.strictEqual(resolver.resolve("@/features/auth", "src/app/main.ts"), null);
  });

  test("follows extends, and resolves paths relative to the config that declares them", () => {
    const root = makeProject({
      "tsconfig.json": `{ "extends": "./apps/web/tsconfig.json", "include": ["apps/web/src"] }`,
      "apps/web/tsconfig.json": `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      "apps/web/src/app/main.ts": "",
      "apps/web/src/features/x/index.ts": "",
      "packages/client/src/index.ts": "",
    });
    const resolver = createModuleResolver({ root });

    assert.strictEqual(resolver.resolve("@/features/x", "apps/web/src/app/main.ts"), "apps/web/src/features/x/index.ts");
    // Files outside apps/web use the root tsconfig, which inherits the same alias
    assert.strictEqual(resolver.resolve("@/features/x", "packages/client/src/index.ts"), "apps/web/src/features/x/index.ts");
  });

  test("uses baseUrl for paths and for bare specifiers", () => {
    const root = makeProject({
      "tsconfig.json": `{ "compilerOptions": { "baseUrl": "src", "paths": { "~/*": ["*"] } } }`,
      "src/components/button.ts": "",
      "src/app.ts": "",
    });
    const resolver = createModuleResolver({ root });

    assert.strictEqual(resolver.resolve("~/components/button", "src/app.ts"), "src/components/button.ts");
    assert.strictEqual(resolver.resolve("components/button", "src/app.ts"), "src/components/button.ts");
  });

  test("follows extends into packages", () => {
    const root = makeProject({
      "node_modules/@repo/tsconfig/base.json": `{ "compilerOptions": { "baseUrl": "../../../", "paths": { "#/*": ["src/*"] } } }`,
      "tsconfig.json": `{ "extends": "@repo/tsconfig/base" }`,
      "src/a.ts": "",
      "src/b.ts": "",
    });
    const resolver = createModuleResolver({ root });
    assert.strictEqual(resolver.resolve("#/b", "src/a.ts"), "src/b.ts");
  });

  test("looks into project references when the nearest config has no paths", () => {
    const root = makeProject({
      "tsconfig.json": `{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }`,
      "tsconfig.app.json": `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      "src/a.ts": "",
      "src/b.ts": "",
    });
    const resolver = createModuleResolver({ root });
    assert.strictEqual(resolver.resolve("@/b", "src/a.ts"), "src/b.ts");
  });

  test("does not resolve aliases when tsconfig paths are disabled", () => {
    const root = makeProject({
      "tsconfig.json": `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      "src/a.ts": "",
      "src/b.ts": "",
    });
    assert.strictEqual(createModuleResolver({ root, useTsconfigPaths: false }).resolve("@/b", "src/a.ts"), null);
  });

  test("only reports files the caller says exist", () => {
    const root = makeProject({ "src/a.ts": "", "src/b.ts": "" });
    const resolver = createModuleResolver({ root, fileExists: (path) => path === "src/a.ts" });
    assert.strictEqual(resolver.resolve("./b", "src/a.ts"), null);
  });
});
