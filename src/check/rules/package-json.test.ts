import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import { validateRule } from "../config-schema.ts";
import type { PackageJsonRule } from "../types.ts";
import { fieldText, runPackageJsonRule } from "./package-json.ts";

afterEach(cleanupProjects);

async function run(fields: PackageJsonRule["fields"], files: Record<string, string>, message?: string) {
  const rule: PackageJsonRule = { type: "package-json", id: "pkg", severity: "error", fields, ...(message && { message }) };
  return (await runPackageJsonRule(rule, { cwd: makeProject(files), include: [], exclude: [] })).results;
}

const messages = async (fields: PackageJsonRule["fields"], json: object, message?: string) =>
  (await run(fields, { "package.json": JSON.stringify(json) }, message)).map((result) => result.message);

describe("package-json", () => {
  const json = { name: "x", private: true, packageManager: "pnpm@10", scripts: { test: "node --test" }, files: ["dist"] };

  test("there, not there, exactly this, and a regex", async () => {
    assert.deepEqual(await messages({ name: true, resolutions: false, "scripts.test": "node --test", packageManager: "/^pnpm@/" }, json), []);
    assert.deepEqual(await messages({ version: true, private: false, "scripts.test": "node", packageManager: "/^npm@/" }, json), [
      '"version" is missing',
      '"private" must not be there',
      '"scripts.test" must be "node", but it is "node --test"',
      '"packageManager" must match /^npm@/, but it is "pnpm@10"',
    ]);
  });

  test("a missing field says what it must be", async () => {
    assert.deepEqual(await messages({ main: "dist/index.js", type: "/./" }, json), [
      '"main" is missing: it must be "dist/index.js"',
      '"type" is missing: it must match /./',
    ]);
  });

  test("a value that isn't text is compared as JSON", async () => {
    assert.deepEqual(await messages({ private: "true", files: '["dist"]' }, json), []);
    assert.deepEqual(await messages({ private: "false" }, json), ['"private" must be "false", but it is "true"']);
  });

  test("the rule's message keeps which field it is", async () => {
    assert.deepEqual(await messages({ version: true }, json, "Packages have a version"), ['Packages have a version ("version" is missing)']);
  });

  test("no package.json, and one that isn't JSON", async () => {
    assert.equal((await run({ name: true }, {}))[0]?.message, "package.json not found");
    const [broken] = await run({ name: true }, { "package.json": "{" });
    assert.equal(broken?.ruleError, true);
  });
});

test("fieldText finds names with dots, array items, and nothing that only an object inherits", () => {
  const json = { dependencies: { "socket.io": "4", "a.b": { c: "d" } }, workspaces: ["x"], empty: null };
  assert.equal(fieldText(json, "dependencies.socket.io"), "4");
  assert.equal(fieldText(json, "dependencies.a.b.c"), "d");
  assert.equal(fieldText(json, "workspaces.0"), "x");
  assert.equal(fieldText(json, "empty"), "null");
  for (const path of ["workspaces.1", "toString", "dependencies.constructor", "empty.x"]) assert.equal(fieldText(json, path), null);
});

test("validation", () => {
  const errors = (fields: unknown) =>
    validateRule({ type: "package-json", id: "r", severity: "error", fields }, "c", []).diagnostics.map((one) => one.message);
  assert.deepEqual(errors({ a: true, b: false, c: "x", d: "/^x/" }), []);
  assert.match(errors({})[0] ?? "", /defines nothing to check/);
  assert.match(errors({ a: "/(/" })[0] ?? "", /"a" in "fields" is not a valid regular expression/);
  assert.equal(errors({ a: 1 }).length, 1);
  assert.match(errors(undefined)[0] ?? "", /missing required field "fields"/);
});
