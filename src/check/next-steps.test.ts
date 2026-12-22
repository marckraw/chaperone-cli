import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { FAKE_BACKPACK, REGISTERED_IN_MAP, REGISTERED_SCHEMAS, RESERVED_NAMES } from "../testing/backbase-fixtures.ts";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { VALID_RULES } from "../testing/rule-fixtures.ts";
import { type RuleType } from "./config-schema.ts";
import { check } from "./index.ts";

afterEach(cleanupProjects);

type Files = Record<string, string>;

async function results(rule: object, files: Files) {
  const config = { version: "1.0.0", rules: { custom: [{ id: "r", severity: "error", ...rule }] } };
  const summary = await check({ cwd: makeProject({ ".chaperone.json": JSON.stringify(config), ...files }), format: "json" });
  return summary.results;
}

const steps = async (rule: object, files: Files) => (await results(rule, files)).map((result) => result.suggestion);

const PAGES = { "src/pages/cart.ts": "export const cart = 1;\n", "src/ui/button.ts": 'import { cart } from "../pages/cart";\n' };
const layers = (mayUse: string[]) => ({
  type: "layers",
  layers: { ui: { files: "src/ui/**", mayUse }, lib: { files: "src/lib/**" }, pages: { files: "src/pages/**" } },
});

/** One mistake for every rule type: a new type has to be added here. */
const MISTAKES: Record<RuleType, [rule: object, files: Files]> = {
  "only-in": [{ ...VALID_RULES["only-in"], allowedIn: ["src/log.ts"] }, { "src/a.ts": "console.log(1);\n" }],
  layers: [layers([]), PAGES],
  files: [VALID_RULES.files, { "src/a.pure.ts": "" }],
  "no-repeats": [{ type: "no-repeats", files: "src/*.ts", of: "names", key: "^\\d+" }, { "src/01_a.ts": "", "src/01_b.ts": "" }],
  "package-json": [VALID_RULES["package-json"], { "package.json": "{}" }],
  command: [{ ...VALID_RULES.command, args: ["-e", "process.exit(1)"] }, {}],
  "component-location": [VALID_RULES["component-location"], { "src/a.tsx": "export const A = () => <p />;\n" }],
  "react-component-count": [
    VALID_RULES["react-component-count"],
    { "src/a.tsx": "export const A = () => <p />;\nexport const B = () => <p />;\n" },
  ],
  "symbol-reference": [VALID_RULES["symbol-reference"], { "src/a.pure.ts": "export const add = () => 1;\n", "src/a.pure.test.ts": "" }],
  "directive-export-pattern": [VALID_RULES["directive-export-pattern"], { "src/a.tsx": '"use client";\nexport const add = () => 1;\n' }],
  "comment-integrity": [VALID_RULES["comment-integrity"], { "src/a.ts": "const a = 1;\n/* never closed\n" }],
  "reserved-names": [RESERVED_NAMES, { ...FAKE_BACKPACK, "src/components/Button.tsx": "export const Button = () => <button />;\n" }],
  "registered-in-map": [REGISTERED_IN_MAP, { ...REGISTERED_SCHEMAS, "src/card.sb.ts": 'export default { name: "card", schema: {} };\n' }],
};

describe("every rule type says what to do next", () => {
  for (const [type, [rule, files]] of Object.entries(MISTAKES)) {
    test(type, async () => {
      const found = await results(rule, files);
      assert.ok(found.length > 0, "the mistake isn't found");
      for (const result of found) {
        assert.ok(!result.ruleError, result.message);
        // The message of `only-in` is the project's own; Chaperone adds where the code is allowed
        assert.ok(type === "only-in" ? result.context?.expectedValue : result.suggestion, `no next step for: ${result.message}`);
      }
    });
  }
});

describe("the next step names the place", () => {
  test("only-in: where it is allowed, for code, imports and comments; nothing when it is allowed nowhere", async () => {
    const rule = { type: "only-in", files: "src/**/*.ts", message: "No.", allowedIn: ["src/api/**", "src/log.ts"] };
    const files = { "src/a.ts": 'import fs from "node:fs";\nfetch("/"); // now\n' };
    for (const what of [{ code: "fetch\\(" }, { import: "node:fs" }, { comments: true }]) {
      const [result] = await results({ ...rule, ...what }, files);
      assert.equal(result?.context?.expectedValue, "only in src/api/**, src/log.ts");
    }
    const [nowhere] = await results({ ...rule, allowedIn: undefined, code: "fetch\\(" }, files);
    assert.ok(nowhere && nowhere.context?.expectedValue === undefined);
  });

  test("layers: a layer it may use, or its own", async () => {
    assert.deepEqual(await steps(layers(["lib"]), PAGES), [
      'Move what "ui" needs from src/pages/cart.ts into a layer it may use (lib), or have the caller pass it in',
    ]);
    assert.deepEqual(await steps(layers([]), PAGES), [
      'Move what "ui" needs from src/pages/cart.ts into "ui" itself, or have the caller pass it in',
    ]);
  });

  test("layers: between modules, and past a module's entry", async () => {
    const files = {
      "src/features/a/index.ts": 'import { b } from "../b/index.ts";\n',
      "src/features/b/index.ts": "",
      "src/features/b/deep.ts": "",
      "src/app.ts": 'import { deep } from "./features/b/deep.ts";\n',
    };
    const rule = (mayUse?: string[]) => ({
      type: "layers",
      layers: { features: { modules: "src/features/*", mayUse }, lib: { files: "src/lib/**" } },
    });
    const entry = "Import it from src/features/b/index.ts. If it isn't exported there, export it first";
    assert.deepEqual((await steps(rule(["lib"]), files)).sort(), [
      entry,
      'Move what both need into a layer "features" may use (lib), or have the caller pass it in',
    ]);
    assert.deepEqual((await steps(rule([]), files)).sort(), ["Have the code that uses both modules pass it in", entry]);
  });

  test("files: every way to break it", async () => {
    const files = { "src/a.ts": "// Ready\n1;\n2;\n", "old/a.ts": "" };
    const rule = { type: "files", files: "src/*.ts" };
    assert.deepEqual(await steps({ ...rule, has: "Ready" }, files), ["Change src/a.ts so that it matches /Ready/ outside its comments"]);
    assert.deepEqual(await steps({ ...rule, has: "Set", in: "file" }, files), ["Change src/a.ts so that it matches /Set/"]);
    assert.deepEqual(await steps({ ...rule, maxLines: 2 }, files), ["Move at least 1 line into other files"]);
    assert.deepEqual(await steps({ ...rule, maxLines: 1 }, files), ["Move at least 2 lines into other files"]);
    assert.deepEqual(await steps({ type: "files", files: "LICENSE" }, files), ["Create LICENSE"]);
    assert.deepEqual(await steps({ type: "files", gone: { "old/**": "" } }, files), [
      "Move what is still needed to where it belongs now, and delete the file",
    ]);
  });

  test("files: `gone` with its own text says it once, in the message", async () => {
    const [result] = await results({ type: "files", gone: { "old/**": "Use src/" } }, { "old/a.ts": "" });
    assert.equal(result?.message, 'Nothing belongs in "old/**" any more. Use src/');
    assert.equal(result?.suggestion, undefined);
  });

  test("symbol-reference: the paired file, made first when it isn't there, or any that matches", async () => {
    const rule = { type: "symbol-reference", sourceFiles: "src/*.pure.ts", targetFiles: "src/*.test.ts" };
    const targetPair = { from: "\\.pure\\.ts$", to: ".pure.test.ts" };
    const source = { "src/a.pure.ts": "export const add = () => 1;\n" };
    assert.deepEqual(await steps(rule, source), ['Use "add" in a file that matches src/*.test.ts']);
    assert.deepEqual(await steps({ ...rule, targetPair }, source), ['Create src/a.pure.test.ts and use "add" in it']);
    assert.deepEqual(await steps({ ...rule, targetPair }, { ...source, "src/a.pure.test.ts": "" }), ['Use "add" in src/a.pure.test.ts']);
  });

  test("directive-export-pattern: out of the file with the directive", async () => {
    assert.deepEqual(await steps(...MISTAKES["directive-export-pattern"]), ['Move "add" to a file without "use client"']);
  });
});
