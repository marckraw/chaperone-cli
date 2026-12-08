import { afterEach, describe, expect, test } from "bun:test";
import { cleanupProjects, makeProject } from "../testing/fixtures";
import { detectESLint, detectPrettier, detectTypeScript } from "./detector";

afterEach(() => cleanupProjects());

describe("detectTypeScript", () => {
  test("reads the settings from a tsconfig.json with comments and trailing commas", () => {
    const cwd = makeProject({
      "tsconfig.json": '{\n  // the compiler\n  "compilerOptions": {\n    "strict": true,\n    "target": "ES2022", /* latest */\n  },\n}\n',
    });
    expect(detectTypeScript(cwd)).toEqual({
      detected: true,
      configPath: "tsconfig.json",
      settings: { strict: true, target: "ES2022" },
    });
  });

  test("takes strict only when it is a boolean, and target as written, as 1.x did", () => {
    const cwd = makeProject({ "tsconfig.json": '{ "compilerOptions": { "strict": "yes", "target": 5 } }' });
    const detection: unknown = detectTypeScript(cwd);
    expect(detection).toEqual({ detected: true, configPath: "tsconfig.json", settings: { target: 5 } });
  });
});

describe("package.json keys", () => {
  test("finds eslintConfig and prettier in package.json", () => {
    const cwd = makeProject({ "package.json": JSON.stringify({ eslintConfig: {}, prettier: {} }) });
    expect(detectESLint(cwd)).toEqual({ detected: true, configPath: "package.json", configFormat: "legacy" });
    expect(detectPrettier(cwd)).toEqual({ detected: true, configPath: "package.json" });
  });

  test("package.json is strict JSON, as the runners read it: one with comments detects nothing", () => {
    const cwd = makeProject({ "package.json": '{\n  // lint\n  "eslintConfig": {},\n  "prettier": {}\n}\n' });
    expect(detectESLint(cwd)).toEqual({ detected: false });
    expect(detectPrettier(cwd)).toEqual({ detected: false });
  });

  test("a package.json that is not an object detects nothing", () => {
    const cwd = makeProject({ "package.json": "[]" });
    expect(detectESLint(cwd)).toEqual({ detected: false });
    expect(detectPrettier(cwd)).toEqual({ detected: false });
  });
});
