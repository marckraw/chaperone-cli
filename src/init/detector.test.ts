import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { detectESLint, detectPrettier, detectTypeScript } from "./detector.ts";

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

  test("package.json is strict JSON, as the runners read it: one with comments detects nothing", () => {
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
