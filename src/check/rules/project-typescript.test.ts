import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { FAKE_BACKPACK, REGISTERED_IN_MAP, REGISTERED_SCHEMAS, RESERVED_NAMES } from "../../testing/backbase-fixtures.ts";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import { isRuleError } from "../rule-error.ts";
import { runRegisteredInMapRule } from "./registered-in-map.ts";
import { runReservedNamesRule } from "./reserved-names.ts";

afterEach(cleanupProjects);

/**
 * A stand-in for the project's own TypeScript 6: it passes the version check and fails at the first
 * compiler call, so a result naming it shows whose TypeScript the rule used. (A project without
 * any TypeScript is covered by the pack smoke test: here Chaperone's own devDependency resolves.)
 */
const PROJECT_TYPESCRIPT = {
  "package.json": JSON.stringify({ name: "fixture", private: true }),
  "node_modules/typescript/package.json": JSON.stringify({ name: "typescript", version: "6.0.3", main: "index.cjs" }),
  "node_modules/typescript/index.cjs":
    'module.exports = { version: "6.0.3", sys: {}, createProgram() {}, findConfigFile() { throw new Error("the project\'s TypeScript 6.0.3 was used"); } };',
};

test("reserved-names reads with the project's TypeScript, and a failure in it is a rule error", async () => {
  const cwd = makeProject({ ...FAKE_BACKPACK, ...PROJECT_TYPESCRIPT, "src/components/Card.ts": "export const Card = 1;" });
  const result = await runReservedNamesRule(RESERVED_NAMES, { cwd, include: [], exclude: ["node_modules"] });
  assert.equal(result.results.length, 1);
  assertMatchObject(result.results[0], {
    rule: "reserved-names/no-backpack-shadowing",
    severity: "error",
    message: "Cannot check reserved names: the project's TypeScript 6.0.3 was used",
  });
  assert.ok(result.results[0] && isRuleError(result.results[0]));
});

test("registered-in-map reads with the project's TypeScript, and a failure in it is a rule error", async () => {
  const cwd = makeProject({ ...REGISTERED_SCHEMAS, ...PROJECT_TYPESCRIPT });
  const result = await runRegisteredInMapRule(REGISTERED_IN_MAP, { cwd, include: [], exclude: ["node_modules"] });
  assert.equal(result.results.length, 1);
  assertMatchObject(result.results[0], {
    rule: "registered-in-map/schema-is-registered",
    severity: "error",
    message: "Cannot check registration: the project's TypeScript 6.0.3 was used",
  });
  assert.ok(result.results[0] && isRuleError(result.results[0]));
});
