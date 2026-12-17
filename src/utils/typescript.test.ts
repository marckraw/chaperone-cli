import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import {
  loadTypeScript,
  projectTypeScript,
  SUPPORTED_TYPESCRIPT_RANGE,
  typeScriptProblem,
  TypeScriptUnavailableError,
} from "./typescript.ts";

afterEach(cleanupProjects);

/** A project whose node_modules holds a stand-in `typescript` package of `version`. */
function projectWithTypeScript(version: string, body: string): string {
  return makeProject({
    "package.json": JSON.stringify({ name: "fixture", private: true }),
    "node_modules/typescript/package.json": JSON.stringify({ name: "typescript", version, main: "index.cjs" }),
    "node_modules/typescript/index.cjs": `module.exports = { version: ${JSON.stringify(version)}, ${body} };`,
  });
}

describe("typeScriptProblem", () => {
  test("TypeScript 5 and 6 with the compiler API are usable", () => {
    for (const version of ["5.0.4", "5.9.3", "6.0.3", "6.1.0-dev.20270101"]) {
      assert.equal(typeScriptProblem({ version, createProgram: () => undefined }), null, version);
    }
  });

  test("TypeScript 7 is not: its package has no JavaScript compiler API", () => {
    assert.equal(typeScriptProblem({ version: "7.0.2" }), "TypeScript 7.0.2, which has no JavaScript compiler API");
    // Even a future 7 that exports a function of that name is not the API these calls were written for.
    assert.equal(
      typeScriptProblem({ version: "7.1.0", createProgram: () => undefined }),
      "TypeScript 7.1.0, which has no JavaScript compiler API"
    );
  });

  test("TypeScript older than 5.0 is not", () => {
    assert.equal(typeScriptProblem({ version: "4.9.5", createProgram: () => undefined }), "TypeScript 4.9.5, which is older than 5.0");
  });

  test("a module without a version or without the API is not", () => {
    assert.equal(typeScriptProblem({}), "a typescript package without a version");
    assert.equal(typeScriptProblem(null), "a typescript package without a version");
    assert.equal(typeScriptProblem({ version: "next" }), 'TypeScript "next", a version Chaperone cannot read');
    assert.equal(typeScriptProblem({ version: "5.9.3" }), "TypeScript 5.9.3, whose compiler API is missing");
  });
});

describe("loadTypeScript", () => {
  test("uses the project's TypeScript, not the one Chaperone itself resolves", () => {
    const cwd = projectWithTypeScript("6.0.3", "createProgram() {}, fromProject: true");
    const ts: unknown = projectTypeScript(cwd);
    assert.ok(typeof ts === "object" && ts !== null && "fromProject" in ts, "the project's typescript was not the one loaded");
  });

  test("without a project TypeScript, uses the one Chaperone's install resolves", () => {
    const cwd = makeProject({ "package.json": "{}" });
    const ts = projectTypeScript(cwd);
    assert.equal(typeof ts.createProgram, "function");
  });

  test("reports TypeScript as not installed when nothing resolves", () => {
    const cwd = makeProject({ "package.json": "{}" });
    assert.throws(() => loadTypeScript([join(cwd, "package.json")]), (error: unknown) => {
      assert.ok(error instanceof TypeScriptUnavailableError);
      assert.equal(
        error.message,
        "TypeScript is not installed; Chaperone reads code with its compiler API and needs TypeScript 5 or 6 in the project (npm i -D typescript@6)"
      );
      return true;
    });
  });

  test("reports an installed TypeScript 7 or 4 by version, instead of calling an API it lacks", () => {
    for (const [version, problem] of [
      ["7.0.2", "which has no JavaScript compiler API"],
      ["4.9.5", "which is older than 5.0"],
    ] as const) {
      const cwd = projectWithTypeScript(version, version === "4.9.5" ? "createProgram() {}" : "");
      assert.throws(() => loadTypeScript([join(cwd, "package.json")]), (error: unknown) => {
        assert.ok(error instanceof TypeScriptUnavailableError);
        assert.match(error.message, new RegExp(`^found TypeScript ${version.replaceAll(".", "\\.")}, ${problem} \\(.*index\\.cjs\\); `));
        assert.match(error.message, /needs TypeScript 5 or 6 in the project/);
        return true;
      });
    }
  });

  test("moves past an unusable TypeScript to the next location", () => {
    const cwd = projectWithTypeScript("7.0.2", "");
    const ts = loadTypeScript([join(cwd, "package.json"), import.meta.url]);
    assert.match(ts.version, /^[56]\./);
  });
});

test("package.json declares TypeScript as an optional peer of the supported range, and not as a dependency", () => {
  const pkg: unknown = JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf8"));
  assert.ok(typeof pkg === "object" && pkg !== null);
  assert.deepEqual("peerDependencies" in pkg ? pkg.peerDependencies : undefined, { typescript: SUPPORTED_TYPESCRIPT_RANGE });
  assert.deepEqual("peerDependenciesMeta" in pkg ? pkg.peerDependenciesMeta : undefined, { typescript: { optional: true } });
  const dependencies = "dependencies" in pkg && typeof pkg.dependencies === "object" && pkg.dependencies !== null ? pkg.dependencies : {};
  assert.ok(!("typescript" in dependencies), "typescript is still a dependency");
});
