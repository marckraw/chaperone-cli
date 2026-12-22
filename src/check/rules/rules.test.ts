import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import type {
  CommandRule,
  ComponentLocationRule,
  PackageFieldsRule,
  SymbolReferenceRule,
} from "../types.ts";
import { runCommandRule } from "./command.ts";
import { matchesLocationPattern, runComponentLocationRule } from "./component-location.ts";
import { runPackageFieldsRule } from "./package-fields.ts";
import { runSymbolReferenceRule } from "./symbol-reference.ts";
import { extractNamedExports } from "./directive-export-pattern.ts";
import { findExportedFunctions } from "./utils/exported-functions.ts";

afterEach(cleanupProjects);

const OPTIONS = { include: [], exclude: [] };

describe("package-fields", () => {
  const RULE: PackageFieldsRule = {
    type: "package-fields",
    id: "pkg",
    severity: "error",
    requiredFields: ["name", "scripts.build"],
    forbiddenFields: ["private"],
    fieldPatterns: { "scripts.build": "^bun " },
  };

  test("checks required, forbidden and patterned fields", async () => {
    const cwd = makeProject({
      "package.json": JSON.stringify({ name: "x", private: true, scripts: { build: "make x" } }),
    });
    const result = await runPackageFieldsRule(RULE, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results.map((entry) => entry.message), [
      'Forbidden field found: "private"',
      'Field "scripts.build" does not match required pattern: ^bun ',
    ]);
  });

  test("reads array properties by name, as property lookups", async () => {
    const cwd = makeProject({ "package.json": JSON.stringify({ name: "x", workspaces: ["packages/*"] }) });
    const rule: PackageFieldsRule = {
      type: "package-fields",
      id: "workspaces",
      severity: "error",
      requiredFields: ["workspaces.length", "workspaces.0"],
      forbiddenFields: ["workspaces.00", "workspaces.1"],
    };
    const result = await runPackageFieldsRule(rule, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results, []);
  });

  test("reports a missing package.json", async () => {
    const result = await runPackageFieldsRule(RULE, { cwd: makeProject(), ...OPTIONS });
    assert.strictEqual(result.results[0]!.message, "package.json not found");
  });
});

describe("component-location", () => {
  test("a location ending in ** matches files at any depth below it", () => {
    assert.strictEqual(matchesLocationPattern("src/components/ui/Button.tsx", "src/components/ui/**"), true);
    assert.strictEqual(matchesLocationPattern("src/components/ui/forms/Input.tsx", "src/components/ui/**"), true);
    assert.strictEqual(matchesLocationPattern("src/components/uikit/Input.tsx", "src/components/ui/**"), false);
  });

  test("a plain directory matches files inside it, not sibling prefixes", () => {
    assert.strictEqual(matchesLocationPattern("src/components/ui/Button.tsx", "src/components/ui"), true);
    assert.strictEqual(matchesLocationPattern("src/components/ui/Button.tsx", "src/components/ui/"), true);
    assert.strictEqual(matchesLocationPattern("src/components/ui-kit/Button.tsx", "src/components/ui"), false);
  });

  test("globs match a parent directory", () => {
    assert.strictEqual(matchesLocationPattern("src/features/auth/ui/Form.tsx", "src/features/*/ui"), true);
    assert.strictEqual(matchesLocationPattern("src/features/auth/model/x.tsx", "src/features/*/ui"), false);
  });

  test("flags presentational components outside the required location", async () => {
    const RULE: ComponentLocationRule = {
      type: "component-location",
      id: "ui",
      severity: "error",
      files: "src/**/*.tsx",
      componentType: "presentational",
      requiredLocation: "src/components/ui/**",
      mustBeIn: true,
    };
    const cwd = makeProject({
      "src/components/ui/deep/Button.tsx": "export const Button = () => <button />;\n",
      "src/features/Badge.tsx": "export const Badge = () => <span />;\n",
      "src/features/Stateful.tsx": "export const S = () => { const [a] = useState(0); return <i>{a}</i>; };\n",
    });
    const result = await runComponentLocationRule(RULE, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results.map((entry) => entry.file), ["src/features/Badge.tsx"]);
  });
});

describe("command", () => {
  const RULE: CommandRule = {
    type: "command",
    id: "cmd",
    severity: "error",
    command: process.execPath,
    args: ["-e", "process.exit(3)"],
  };

  test("reports an unexpected exit code with the output", async () => {
    const result = await runCommandRule(RULE, { cwd: makeProject(), ...OPTIONS });
    assert.strictEqual(result.results[0]!.context?.exitCode, 3);
  });

  test("passes on the expected exit code and checks stdout", async () => {
    const result = await runCommandRule(
      { ...RULE, args: ["-e", "console.log('ok')"], stdoutPattern: "^ok" },
      { cwd: makeProject(), ...OPTIONS }
    );
    assert.deepStrictEqual(result.results, []);
  });

  describe('output: "results"', () => {
    /** A command printing `output` as its stdout and exiting with `exitCode` */
    const printing = (output: unknown, exitCode = 1): CommandRule => ({
      ...RULE,
      output: "results",
      args: ["-e", `process.stdout.write(${JSON.stringify(typeof output === "string" ? output : JSON.stringify(output))}); process.exit(${exitCode})`],
    });

    test("each listed result is a violation at its own file, with its own fingerprint", async () => {
      const cwd = makeProject();
      const result = await runCommandRule(
        printing({
          results: [
            { file: "src/components/FanStack/fan-stack.sb.ts", message: "FanStack is not placeable", fingerprint: "placeable:FanStack", line: 3 },
            { file: join(cwd, "src/components/Hero/hero.sb.ts"), message: "Hero is not placeable", suggestion: "Add it to a slot" },
          ],
        }),
        { cwd, ...OPTIONS }
      );
      assertMatchObject(result.results, [
        { file: "src/components/FanStack/fan-stack.sb.ts", line: 3, rule: "command/cmd", message: "FanStack is not placeable", fingerprint: "placeable:FanStack", severity: "error" },
        { file: "src/components/Hero/hero.sb.ts", message: "Hero is not placeable", suggestion: "Add it to a slot" },
      ]);
      assert.strictEqual(result.results.some((entry) => entry.ruleError), false);
      assert.strictEqual(result.results[1]!.fingerprint, undefined);
    });

    test("paths are normalized to one form relative to the project", async () => {
      const cwd = makeProject();
      const files = ["./src/a.ts", "src//a.ts", "src/x/../a.ts", "src\\a.ts", join(cwd, "src/a.ts")];
      const result = await runCommandRule(printing({ results: files.map((file) => ({ file, message: "x" })) }), { cwd, ...OPTIONS });
      assert.deepStrictEqual(result.results.map((entry) => entry.file), files.map(() => "src/a.ts"));
    });

    for (const file of ["../outside.ts", "src/../../outside.ts", "/elsewhere/outside.ts", "."]) {
      test(`a path outside the project is a rule error: ${file}`, async () => {
        const result = await runCommandRule(printing({ results: [{ file, message: "x" }] }), { cwd: makeProject(), ...OPTIONS });
        assert.strictEqual(result.results.length, 1);
        assertMatchObject(result.results[0], { ruleError: true });
        assert.ok(result.results[0]!.message.includes("which is not a file in the project"));
      });
    }

    test("an empty list passes whatever the message, and rule.message prefixes each result", async () => {
      assert.deepStrictEqual((await runCommandRule(printing({ results: [] }, 0), { cwd: makeProject(), ...OPTIONS })).results, []);
      const result = await runCommandRule(
        { ...printing({ results: [{ file: "a.ts", message: "broken" }] }), message: "Components must be placeable" },
        { cwd: makeProject(), ...OPTIONS }
      );
      assert.strictEqual(result.results[0]!.message, "Components must be placeable (broken)");
    });

    for (const [output, reason] of [
      ["", "stdout is empty"],
      ["oops", "stdout is not JSON"],
      [{ errors: [] }, 'stdout must be a JSON object with a "results" array'],
      [{ results: [{ message: "x" }] }, 'results[0] needs a nonempty string "file"'],
      [{ results: [{ file: "a.ts", message: "x", line: 0 }] }, 'results[0] has "line" 0'],
      [{ results: [{ file: "a.ts", message: "x", fingerprint: 1 }] }, 'results[0] has "fingerprint" 1'],
    ] as const) {
      test(`a list it cannot read is a rule error: ${JSON.stringify(output)}`, async () => {
        const result = await runCommandRule({ ...printing(output), severity: "warning" }, { cwd: makeProject(), ...OPTIONS });
        assert.strictEqual(result.results.length, 1);
        assertMatchObject(result.results[0], { ruleError: true, severity: "error", file: ".chaperone.json" });
        assert.ok(result.results[0]!.message.includes(reason));
      });
    }

    test("an unexpected exit code with nothing listed is a rule error, not a pass", async () => {
      const result = await runCommandRule(printing({ results: [] }, 2), { cwd: makeProject(), ...OPTIONS });
      assertMatchObject(result.results[0], { ruleError: true });
      assert.ok(result.results[0]!.message.includes("exited with 2 (expected 0) but listed no results"));
    });
  });

  test("explains why a command could not run", async () => {
    const result = await runCommandRule(
      { ...RULE, command: "definitely-not-a-real-command-xyz", message: "custom" },
      { cwd: makeProject(), ...OPTIONS }
    );
    assert.ok(result.results[0]!.message.includes("Failed to execute command"));
  });
});

describe("symbol-reference", () => {
  test("finds exported functions in every common form", () => {
    const names = findExportedFunctions(
      [
        "export function plain(a: number) { return a; }",
        "export async function* stream<T>(items: T[]) {}",
        "export const typed: Fn = (x) => x;",
        "export const generic = <T,>(x: T) => x;",
        "export const nested = (x = g(1)) => x;",
        "export const single = async x => x;",
        "export const expression = function () {};",
        "export const withReturn = (a: Map<string, number>): Promise<{ a: 1 }> => fetchIt(a);",
        "export const value = compute(1);",
        "export default function ignored() {}",
        "// export function commented() {}",
      ].join("\n"),
      "module.ts"
    ).map((symbol) => [symbol.name, symbol.kind]);

    assert.deepStrictEqual(names, [
      ["plain", "function-declaration"],
      ["stream", "function-declaration"],
      ["typed", "function-variable"],
      ["generic", "function-variable"],
      ["nested", "function-variable"],
      ["single", "function-variable"],
      ["expression", "function-variable"],
      ["withReturn", "function-variable"],
    ]);
  });

  test("requires exported functions to be referenced in the paired test", async () => {
    const RULE: SymbolReferenceRule = {
      type: "symbol-reference",
      id: "tested",
      severity: "error",
      sourceFiles: "src/**/*.pure.ts",
      targetFiles: "src/**/*.pure.test.ts",
      targetPair: { from: "\\.pure\\.ts$", to: ".pure.test.ts" },
    };
    const cwd = makeProject({
      "src/math.pure.ts": "export const add: Adder = (a, b) => a + b;\nexport const sub = <T,>(a: T) => a;\n",
      "src/math.pure.test.ts": 'import { add } from "./math.pure";\ntest("add", () => add(1, 2));\n',
    });
    const result = await runSymbolReferenceRule(RULE, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol), ["sub"]);
  });

  test("a name in a comment is not a reference, but one in code or a string is", async () => {
    const RULE: SymbolReferenceRule = {
      type: "symbol-reference",
      id: "tested",
      severity: "error",
      sourceFiles: "src/**/*.pure.ts",
      targetFiles: "src/**/*.pure.test.ts",
      targetPair: { from: "\\.pure\\.ts$", to: ".pure.test.ts" },
    };
    const cwd = makeProject({
      "src/words.pure.ts": [
        "export const countWords = (text: string) => text.split(' ').length;",
        "export const firstWord = (text: string) => text.split(' ')[0];",
        "export const lastWord = (text: string) => text.split(' ').at(-1);",
      ].join("\n"),
      "src/words.pure.test.ts": [
        "// TODO: test countWords",
        "/* lastWord too */",
        'test("firstWord", () => expect(firstWord("a b")).toBe("a"));',
      ].join("\n"),
    });
    const result = await runSymbolReferenceRule(RULE, { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.symbol), ["countWords", "lastWord"]);
  });
});

describe("directive-export-pattern exports", () => {
  test("lists runtime named exports and skips types, defaults and comments", () => {
    const names = extractNamedExports(
      [
        '"use client";',
        "export function Button() {}",
        "export const buttonVariants = {};",
        "export enum Size { S }",
        "export type Props = {};",
        "export interface Other {}",
        "export default function Page() {}",
        "// export const commented = 1;",
        "const a = 1; const b = 2;",
        "export { a as useA, b, type Props as P };",
        'export * as helpers from "./helpers";',
      ].join("\n"),
      "button.tsx"
    ).map((entry) => entry.name);

    assert.deepStrictEqual(names, ["Button", "buttonVariants", "Size", "useA", "b", "helpers"]);
  });
});
