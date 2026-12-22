import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { detectESLint, detectPrettier, detectProjectTools, detectTypeScript } from "./detector.ts";
import { describeDetection } from "./index.ts";

afterEach(() => cleanupProjects());

describe("detectTypeScript", () => {
  test("reads the settings from a tsconfig.json with comments and trailing commas", () => {
    const cwd = makeProject({
      "tsconfig.json": '{\n  // the compiler\n  "compilerOptions": {\n    "strict": true,\n    "target": "ES2022", /* latest */\n  },\n}\n',
    });
    assert.deepStrictEqual(detectTypeScript(cwd), {
      detected: true,
      configPath: "tsconfig.json",
      settings: { strict: true, target: "ES2022" },
    });
  });

  for (const [_, eol] of [
    ["CR", "\r"],
    ["CRLF", "\r\n"],
  ]) {
    test(`a line comment ends at ${_}, as tsc reads it`, () => {
      const tsconfig = ["{", '  // the compiler', '  "compilerOptions": { "strict": true, "target": "ES2022" },', "}", ""].join(eol);
      assert.deepStrictEqual(detectTypeScript(makeProject({ "tsconfig.json": tsconfig })), {
        detected: true,
        configPath: "tsconfig.json",
        settings: { strict: true, target: "ES2022" },
      });
    });
  }

  for (const tsconfig of [
    '{ "compilerOptions": { "strict": tr/*c*/ue } }',
    '{ "compilerOptions": { "target": 1/*c*/2 } }',
    '{ "compilerOptions": { "strict": true } } /* never closed',
  ]) {
    test(`text tsc rejects gives no settings, as in 1.x: ${tsconfig}`, () => {
      assert.deepStrictEqual(detectTypeScript(makeProject({ "tsconfig.json": tsconfig })), {
        detected: true,
        configPath: "tsconfig.json",
        settings: undefined,
      });
    });
  }

  test("takes strict only when it is a boolean, and target as written, as 1.x did", () => {
    const cwd = makeProject({ "tsconfig.json": '{ "compilerOptions": { "strict": "yes", "target": 5 } }' });
    const detection: unknown = detectTypeScript(cwd);
    assert.deepStrictEqual(detection, { detected: true, configPath: "tsconfig.json", settings: { target: 5 } });
  });
});

describe("package.json keys", () => {
  test("finds eslintConfig and prettier in package.json", () => {
    const cwd = makeProject({ "package.json": JSON.stringify({ eslintConfig: {}, prettier: {} }) });
    assert.deepStrictEqual(detectESLint(cwd), { detected: true, configPath: "package.json", configFormat: "legacy" });
    assert.deepStrictEqual(detectPrettier(cwd), { detected: true, configPath: "package.json" });
  });

  test("package.json is strict JSON: one with comments detects nothing", () => {
    const cwd = makeProject({ "package.json": '{\n  // lint\n  "eslintConfig": {},\n  "prettier": {}\n}\n' });
    assert.deepStrictEqual(detectESLint(cwd), { detected: false });
    assert.deepStrictEqual(detectPrettier(cwd), { detected: false });
  });

  test("a package.json that is not an object detects nothing", () => {
    const cwd = makeProject({ "package.json": "[]" });
    assert.deepStrictEqual(detectESLint(cwd), { detected: false });
    assert.deepStrictEqual(detectPrettier(cwd), { detected: false });
  });
});

describe("tools found by a config file or a package", () => {
  const TOOLS = [
    { key: "biome", files: ["biome.json", "biome.jsonc", ".biome.json", ".biome.jsonc"], packages: ["@biomejs/biome"] },
    { key: "oxlint", files: [".oxlintrc.json", ".oxlintrc.jsonc", "oxlint.config.ts", "oxlint.config.mts"], packages: ["oxlint"] },
    { key: "oxfmt", files: [".oxfmtrc.json", ".oxfmtrc.jsonc", "oxfmt.config.ts", "oxfmt.config.mts"], packages: ["oxfmt"] },
    { key: "typescriptEslint", files: [], packages: ["typescript-eslint", "@typescript-eslint/eslint-plugin", "@typescript-eslint/parser"] },
  ] as const;

  /** The tools of TOOLS that were found in a project with these files */
  function found(files: Record<string, string>) {
    const detection = detectProjectTools(makeProject(files));
    return TOOLS.filter(({ key }) => detection[key].detected).map(({ key }) => [key, detection[key].configPath]);
  }

  for (const { key, files, packages } of TOOLS) {
    test(`${key}, and only it`, () => {
      for (const file of files) {
        assert.deepStrictEqual(found({ [file]: "{}" }), [[key, file]]);
      }
      for (const name of packages) {
        assert.deepStrictEqual(found({ "package.json": JSON.stringify({ devDependencies: { [name]: "1.0.0" } }) }), [[key, "package.json"]]);
        assert.deepStrictEqual(found({ "package.json": JSON.stringify({ dependencies: { [name]: "1.0.0" } }) }), [[key, "package.json"]]);
      }
    });
  }

  test("none in a project without them, with or without a package.json", () => {
    assert.deepStrictEqual(found({ "src/a.ts": "" }), []);
    assert.deepStrictEqual(found({ "package.json": JSON.stringify({ devDependencies: { "oxlint-plugin": "1.0.0" } }) }), []);
  });

  test("only what was found is described", () => {
    const cwd = makeProject({ "biome.json": "{}", "tsconfig.json": '{ "compilerOptions": { "strict": true } }', "package-lock.json": "{}" });
    assert.deepStrictEqual(describeDetection(detectProjectTools(cwd)), [
      "✓ TypeScript (tsconfig.json) - strict mode",
      "✓ Biome (biome.json)",
      "✓ Package Manager: npm",
    ]);
    assert.deepStrictEqual(describeDetection(detectProjectTools(makeProject({ "src/a.ts": "" }))), []);
  });
});
