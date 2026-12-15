import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import { FAKE_BACKPACK, RESERVED_NAMES } from "../../testing/backbase-fixtures.ts";
import { createRuleContext } from "./utils/rule-context.ts";
import { runReservedNamesRule } from "./reserved-names.ts";
import type { ReservedNamesRule } from "../types.ts";

afterEach(cleanupProjects);

function run(files: Record<string, string>, options: Partial<ReservedNamesRule> = {}) {
  const cwd = makeProject({ ...FAKE_BACKPACK, ...files });
  return runReservedNamesRule({ ...RESERVED_NAMES, ...options }, { cwd, include: [], exclude: ["node_modules"] });
}

describe("reserved-names", () => {
  test("one violation in a fixture project, deduplicated across file/folder/export", async () => {
    const result = await run({
      "src/components/Button/Button.tsx": "export const Button = () => <button />;",
      "src/components/CustomHero.tsx": "export const CustomHero = () => <section />;",
    });
    assert.strictEqual(result.filesChecked, 2);
    assert.strictEqual(result.results.length, 1);
    assertMatchObject(result.results[0], { file: "src/components/Button/Button.tsx", severity: "error", context: { symbol: "Button" } });
  });

  test("a clean fixture project passes", async () => {
    assert.deepStrictEqual((await run({ "src/components/CustomButton.tsx": "export const CustomButton = () => <button />;" })).results, []);
  });

  test("reads root declarations and barrel aliases when exports has no named subpaths", async () => {
    const result = await run({
      "node_modules/@ef-global/backpack/package.json": '{"exports":{".":{"types":"./index.d.ts"}}}',
      "node_modules/@ef-global/backpack/index.d.ts": 'export { Card as Panel } from "./Card";',
      "src/components/Other.ts": "export const Panel = 1; export const Card = 2;",
    }, { compare: ["exported-identifier"] });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol), ["Panel"]);
  });

  test("falls back to types/typings declarations without an exports map", async () => {
    const result = await run({
      "node_modules/@ef-global/backpack/package.json": '{"typings":"./index.d.ts"}',
      "src/components/Card.ts": "export {};",
    });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol), ["Card"]);
  });

  test("takes explicit subpath names directly from the exports map", async () => {
    const result = await run({
      "node_modules/@ef-global/backpack/package.json": '{"exports":{"./Button":"./dist/Button.js"}}',
      "node_modules/@ef-global/backpack/index.d.ts": "",
      "src/components/Button.ts": "",
    }, { compare: ["file-name"] });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol), ["Button"]);
  });

  test("expands wildcard exports against installed files", async () => {
    const result = await run({
      "node_modules/@ef-global/backpack/package.json": '{"exports":{"./*":{"types":"./dist/*.d.ts"}}}',
      "node_modules/@ef-global/backpack/index.d.ts": "",
      "node_modules/@ef-global/backpack/dist/Button.d.ts": "export default function Button(): void;",
      "src/components/Button.ts": "",
    });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol), ["Button"]);
  });

  test("ignores metadata, asset subpaths and lowercase modules that export no matching identifier", async () => {
    const result = await run({
      "node_modules/@ef-global/backpack/package.json": JSON.stringify({ exports: {
        ".": { types: "./index.d.ts" },
        "./package.json": "./package.json",
        "./styles": "./styles.css",
        "./Logo.svg": "./Logo.svg",
        "./utils": { types: "./utils.d.ts" },
      } }),
      "node_modules/@ef-global/backpack/utils.d.ts": "export declare function cn(): string;",
      "src/components/utils/Custom.ts": "",
      "src/components/package/Custom.ts": "",
      "src/components/styles/Custom.ts": "",
      "src/components/Logo/Custom.ts": "",
    });
    assert.strictEqual(result.filesChecked, 4);
    assert.deepStrictEqual(result.results, []);
  });

  test("reserves actual lowercase identifiers and PascalCase component subpaths", async () => {
    const result = await run({
      "node_modules/@ef-global/backpack/package.json": JSON.stringify({ exports: {
        "./utils": { types: "./utils.d.ts" },
        "./Button": { types: "./Button.d.ts" },
      } }),
      "node_modules/@ef-global/backpack/index.d.ts": "",
      "node_modules/@ef-global/backpack/utils.d.ts": "export declare function utils(): void;",
      "node_modules/@ef-global/backpack/Button.d.ts": "export default function(): void;",
      "src/components/utils/Custom.ts": "",
      "src/components/Button/Custom.ts": "",
    });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol).sort(), ["Button", "utils"]);
  });

  test("defaults to value exports, with an opt-in for types and explicit type-only re-exports", async () => {
    const files = {
      "node_modules/@ef-global/backpack/package.json": '{"exports":{".":{"types":"./index.d.ts"},"./ButtonProps":{"types":"./props.d.ts"}}}',
      "node_modules/@ef-global/backpack/index.d.ts": 'export { Button, cn } from "./values"; export { TypeOnlyButton } from "./barrel"; export type * from "./types";',
      "node_modules/@ef-global/backpack/barrel.d.ts": 'export type { Button as TypeOnlyButton } from "./values";',
      "node_modules/@ef-global/backpack/values.d.ts": 'export declare const Button: unknown; export declare function cn(): string;',
      "node_modules/@ef-global/backpack/types.d.ts": 'export interface ButtonProps {} export declare const TypeOnlyStar: unknown;',
      "node_modules/@ef-global/backpack/props.d.ts": 'export interface ButtonProps {}',
      "src/components/Other.ts": "export const ButtonProps = 1, Button = 1, cn = 1, TypeOnlyButton = 1, TypeOnlyStar = 1;",
    };
    const values = await run(files);
    assert.deepStrictEqual(values.results.map((entry) => entry.context?.symbol).sort(), ["Button", "cn"]);
    const all = await run(files, { includeTypes: true });
    assert.deepStrictEqual(all.results.map((entry) => entry.context?.symbol).sort(), ["Button", "ButtonProps", "TypeOnlyButton", "TypeOnlyStar", "cn"]);
  });

  test("ignores local type-only exports by default too", async () => {
    const files = { "src/components/Other.ts": "export interface Button {} export type Card = string;" };
    assert.deepStrictEqual((await run(files)).results, []);
    assert.deepStrictEqual((await run(files, { includeTypes: true })).results.map((entry) => entry.context?.symbol), ["Button", "Card"]);
  });

  for (const missing of [
    'export * from "@missing/peer/components";',
    'export { MissingButton } from "@missing/peer/components";',
    "export * from `@missing/peer/components`;",
  ]) {
    test(`warns about a missing peer and continues checking available exports`, async () => {
      const result = await run({
        "node_modules/@ef-global/backpack/index.d.ts": 'export * from "./public";',
        "node_modules/@ef-global/backpack/public.d.ts": `${missing} export { Card } from "./Card";`,
        "src/components/MissingButton.ts": "",
        "src/components/Card.ts": "",
      });
      assert.strictEqual(result.results.length, 2);
      assertMatchObject(result.results[0], { severity: "warning", line: 1 });
      assert.ok(result.results[0]?.message.includes('missing peer "@missing/peer"'));
      assertMatchObject(result.results[1], { severity: "error", context: { symbol: "Card" } });
    });
  }

  for (const missing of [
    'export * from "@missing/peer";',
    'export { Card } from "@missing/peer";',
  ]) {
    test(`all names behind missing peers are a rule error, even with warning severity`, async () => {
      const result = await run({
        "node_modules/@ef-global/backpack/package.json": '{"exports":{".":{"types":"./index.d.ts"}}}',
        "node_modules/@ef-global/backpack/index.d.ts": missing,
        "src/components/Card.tsx": "export const Card = () => <article />;",
      }, { severity: "warning" });
      assert.strictEqual(result.results.length, 1);
      assertMatchObject(result.results[0], { severity: "error", ruleError: true });
      assert.ok(result.results[0]?.message.includes("No exported names could be read"));
      assert.ok(result.results[0]?.message.includes("@missing/peer"));
    });
  }

  test("a numeric module specifier is a missing peer too, and the available exports are kept", async () => {
    const result = await run({
      "node_modules/@ef-global/backpack/index.d.ts": 'export * from "./public";',
      "node_modules/@ef-global/backpack/public.d.ts": 'export * from 123; export { Card } from "./Card";',
      "src/components/Card.ts": "",
    });
    assert.strictEqual(result.results.length, 2);
    assertMatchObject(result.results[0], { severity: "warning", line: 1 });
    assert.ok(result.results[0]?.message.includes('missing peer "123"'));
    assertMatchObject(result.results[1], { severity: "error", context: { symbol: "Card" } });
  });

  for (const missing of ['export * from "./missing";', "export * from `./missing`;"]) {
    test(`an unresolved relative re-export is a rule error: ${missing}`, async () => {
      const result = await run({
        "node_modules/@ef-global/backpack/package.json": '{"exports":{".":{"types":"./index.d.ts"}}}',
        "node_modules/@ef-global/backpack/index.d.ts": missing,
        "src/components/Card.ts": "export const Card = 1;",
      });
      assert.strictEqual(result.results.length, 1);
      assertMatchObject(result.results[0], { severity: "error", ruleError: true });
      assert.ok(result.results[0]?.message.includes("Cannot resolve exported module"));
    });
  }

  test("file, folder and exported identifiers can be selected independently", async () => {
    const files = { "src/components/Button/Other.ts": "\nexport const Card = 1;" };
    assert.deepStrictEqual((await run(files, { compare: ["file-name"] })).results, []);
    assert.strictEqual((await run(files, { compare: ["folder-name"] })).results[0]?.context?.symbol, "Button");
    assert.strictEqual((await run(files, { compare: ["exported-identifier"] })).results[0]?.context?.symbol, "Card");
  });

  test("also catches non-exported component declarations in differently named files", async () => {
    const result = await run({ "src/components/Custom.tsx": "const Button = () => <button />; export default Button;" });
    assertMatchObject(result.results[0], { line: 1, context: { symbol: "Button" } });
  });

  for (const source of [
    "export default function Button() { return null; }",
    "const Button = () => null; export default Button;",
    "export default class Button {}",
  ]) {
    test(`checks named default exports even when they render nothing`, async () => {
      const result = await run({ "src/components/Custom.tsx": source }, { compare: ["exported-identifier"] });
      assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol), ["Button"]);
    });
  }

  test("case sensitivity defaults to true; allow uses the same comparison", async () => {
    const files = { "src/components/button.ts": "" };
    assert.deepStrictEqual((await run(files)).results, []);
    assert.strictEqual((await run(files, { caseSensitive: false })).results.length, 1);
    assert.deepStrictEqual((await run(files, { caseSensitive: false, allow: ["BUTTON"] })).results, []);
    assert.strictEqual((await run({ "src/components/Button.ts": "" }, { allow: ["button"] })).results.length, 1);
  });

  test("respects excludes, warning severity and custom messages", async () => {
    const files = { "src/components/Button.ts": "", "src/components/Card.ts": "" };
    const result = await run(files, { exclude: ["**/Button.ts"], severity: "warning", message: "Choose a custom name" });
    assert.strictEqual(result.filesChecked, 1);
    assertMatchObject(result.results[0], { severity: "warning", message: 'Choose a custom name (file name "Card" is reserved by @ef-global/backpack)' });
  });

  test("uses the full package names but reports only changed local files under --since", async () => {
    const cwd = makeProject({ ...FAKE_BACKPACK, "src/components/Button.ts": "", "src/components/Card.ts": "" });
    const context = createRuleContext(cwd, ["node_modules"], { changedFiles: new Set(["src/components/Card.ts"]) });
    const result = await runReservedNamesRule(RESERVED_NAMES, { cwd, include: [], exclude: [], context });
    assert.strictEqual(result.filesChecked, 2);
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol), ["Card"]);
  });

  for (const broken of [
    { "node_modules/@ef-global/backpack/package.json": "{" },
    { "node_modules/@ef-global/backpack/index.d.ts": "export const Button: =;" },
    { "node_modules/@ef-global/backpack/index.d.ts": 'export * from "./missing";' },
    { "src/components/Other.ts": "export const =;" },
  ] as Record<string, string>[]) {
    test(`fails clearly on malformed package or source files`, async () => {
      const result = await run({ "src/components/Button.ts": "", ...broken });
      assert.strictEqual(result.results.some((entry) => entry.severity === "error" && entry.message.startsWith("Cannot check reserved names:")), true);
    });
  }

  test("a missing package and a package with no readable names are errors", async () => {
    const cwd = makeProject({ "src/components/Button.ts": "" });
    const missing = await runReservedNamesRule(RESERVED_NAMES, { cwd, include: [], exclude: [] });
    assert.ok(missing.results[0]?.message.includes("was not found"));
    const empty = await run({ "node_modules/@ef-global/backpack/package.json": "{}", "node_modules/@ef-global/backpack/index.d.ts": "" });
    assert.ok(empty.results[0]?.message.includes("No exported names"));
  });
});
