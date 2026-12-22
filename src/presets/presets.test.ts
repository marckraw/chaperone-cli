import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { z } from "zod";
import { check, isRuleError, runAllRules } from "../check/index.ts";
import { canHaveExamples, validateConfigShape, validateRule } from "../check/config-schema.ts";
import { fillPreset, sampleSettings } from "../check/preset-settings.ts";
import type { CustomRule } from "../check/types.ts";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { getBuiltInPreset, listBuiltInPresets } from "./index.ts";

afterEach(cleanupProjects);

/** Run `chaperone check` with a config that extends one preset; returns "rule-id file" pairs. */
async function violations(preset: string, files: Record<string, string>): Promise<string[]> {
  const cwd = makeProject({
    ".chaperone.json": JSON.stringify({ version: "1.0.0", extends: [`chaperone/${preset}`] }),
    ...files,
  });
  const summary = await check({ cwd, format: "json" });
  return summary.results
    .filter((result) => result.source === "custom")
    .map((result) => `${result.rule} ${result.file}`)
    .sort();
}

/** The preset with the settings its examples are written for, and its rules */
function sample(name: string): { preset: unknown; rules: CustomRule[] } {
  const raw = getBuiltInPreset(name)!;
  const { preset, errors, presetErrors } = fillPreset({ ...raw }, sampleSettings(raw.settings), name);
  assert.deepEqual([...errors, ...presetErrors], []);
  const { rules } = z.object({ rules: z.object({ custom: z.array(z.unknown()) }) }).parse(preset);
  return {
    preset,
    rules: rules.custom.map((entry, index) => {
      const { rule, diagnostics } = validateRule(entry, `chaperone/${name}`, ["rules", "custom", index]);
      assert.deepStrictEqual(diagnostics, []);
      return rule!;
    }),
  };
}

describe("built-in presets", () => {
  for (const name of listBuiltInPresets()) {
    test(`${name} passes validation`, () => {
      const { preset, rules } = sample(name);
      assert.deepStrictEqual(validateConfigShape(preset, `chaperone/${name}`), []);
      assert.ok(rules.length > 0);
    });
  }

  for (const name of listBuiltInPresets()) {
    test(`${name}: every rule has a bad and a good example, and they hold`, async () => {
      const custom = sample(name).rules;
      for (const rule of custom) {
        if (!canHaveExamples(rule.type)) continue;
        assert.ok(rule.examples?.bad.length, `${rule.id} has no bad example`);
        assert.ok(rule.examples?.good?.length, `${rule.id} has no good example`);
      }
      const cwd = makeProject();
      const { results } = await runAllRules({ version: "1.0.0", rules: { custom } }, { cwd, include: [], exclude: [] });
      assert.deepStrictEqual(results.filter(isRuleError).map((result) => `${result.rule}: ${result.message}`), []);
    });
  }

  test("cli and npm-package: each file may do what the project says, and the package ships its build", async () => {
    const code = "console.log(1);\nprocess.exit(1);\nprocess.env.A;\n";
    const cwd = makeProject({
      ".chaperone.json": JSON.stringify({
        extends: [
          { preset: "chaperone/cli", settings: { entry: "src/cli.ts", printsIn: "src/print.ts", exitsIn: "src/exit.ts", readsEnvIn: "src/env.ts" } },
          { preset: "chaperone/npm-package", settings: { node: ">=24" } },
        ],
      }),
      "package.json": JSON.stringify({ bin: { a: "src/cli.ts" }, files: ["dist"], engines: { node: ">=20" }, scripts: { prepack: "tsc" } }),
      ...Object.fromEntries(["cli", "print", "exit", "env", "a.test"].map((name) => [`src/${name}.ts`, code])),
    });
    const { results } = await check({ cwd, format: "json" });
    assert.deepEqual(results.map((one) => `${one.rule.split("/").at(-1)} ${one.file}`).sort(), [
      "bin-is-built package.json",
      "env-where-listed src/exit.ts", "env-where-listed src/print.ts",
      "exits-in-entry src/env.ts", "exits-in-entry src/print.ts",
      "prints-in-entry src/env.ts", "prints-in-entry src/exit.ts",
      "ships-built-files package.json",
    ]);
  });

  test("no-comments: comments for tools pass, a project can say which others do, and where", async () => {
    const files = {
      "src/tools.ts": [
        "// eslint-disable-next-line no-eval", "/* eslint-disable */", "// oxlint-disable-next-line no-eval -- why", "// @ts-expect-error old",
        "// prettier-ignore", "// biome-ignore lint/a: b", "/* c8 ignore next */", "/* v8 ignore start */", "/* istanbul ignore next */",
        "/* @__PURE__ */", "/* #__PURE__ */", "//# sourceMappingURL=a.js.map", '/// <reference types="node" />', '/* webpackChunkName: "a" */',
        "/* @vite-ignore */", "/** @vitest-environment jsdom */", "/** @jsxImportSource react */", "/** @type {import('a').B} */", "/*! MIT */",
        "// chaperone-ignore-start",
      ].join("\n\n"),
      "src/a.ts": "// prettier output goes here\n\n// WHY: the API sends cents\n\n// @deprecated\n",
      "src/vendor/b.ts": "// Theirs\n",
    };
    const found = async (settings: object) => {
      const extend = [{ preset: "chaperone/no-comments", settings }];
      const cwd = makeProject({ ".chaperone.json": JSON.stringify({ extends: extend }), ...files });
      return (await check({ cwd, format: "json" })).results.map((one) => `${one.file}:${one.line}`);
    };
    assert.deepEqual(await found({}), ["src/a.ts:1", "src/a.ts:3", "src/a.ts:5", "src/vendor/b.ts:1"]);
    assert.deepEqual(await found({ allowedIn: "src/vendor/**", allowed: "^WHY:" }), ["src/a.ts:1", "src/a.ts:5"]);
    assert.equal((await found({ forTools: [], files: "src/tools.ts" })).length, 20);
  });

  test("no-any: every written any, and a project can say where it is fine", async () => {
    const files = {
      "src/a.ts": "// any\nexport const a = (b: any) => b as any;\n",
      "src/b.d.ts": "declare const b: any;\n",
      "src/c.js": "const any = 1;\n",
      "src/vendor/d.ts": "export type D = any;\n",
    };
    const found = async (settings: object) => {
      const extend = [{ preset: "chaperone/no-any", settings }];
      const cwd = makeProject({ ".chaperone.json": JSON.stringify({ extends: extend }), ...files });
      return (await check({ cwd, format: "json" })).results.map((one) => `${one.file}:${one.line}`).sort();
    };
    assert.deepEqual(await found({}), ["src/a.ts:2", "src/a.ts:2", "src/b.d.ts:1", "src/vendor/d.ts:1"]);
    assert.deepEqual(await found({ allowedIn: ["src/vendor/**", "**/*.d.ts"] }), ["src/a.ts:2", "src/a.ts:2"]);
    assert.deepEqual(await found({ files: "src/*.d.ts" }), ["src/b.d.ts:1"]);
  });

  describe("no-type-workarounds", () => {
    const found = async (files: Record<string, string>, extra: object = {}, settings: object = {}) => {
      const extend = [{ preset: "chaperone/no-type-workarounds", settings }];
      const cwd = makeProject({ ".chaperone.json": JSON.stringify({ extends: extend, ...extra }), ...files });
      return (await check({ cwd, format: "json" })).results.map((one) => `${one.rule.split("/").at(-1)} ${one.file}:${one.line}`);
    };
    const rulesFor = async (code: string, file = "src/a.ts") => (await found({ [file]: code })).map((one) => one.split(" ")[0]);

    test("a cast through a type that takes everything", async () => {
      const twice = [
        "a as unknown as B;", "a as any as B;", "a as object as B;", "a as {} as B;", "a as { } as { b: 1 };", "a as unknown\n  as B;", "(a as unknown) as B;",
        "return (a.b(c) as unknown) as B;", "f((a as unknown) as B);", "[a as unknown as B];", "(a as unknown as B).c;", "<B><unknown>a;", "<B>(<unknown>a);",
      ];
      for (const code of twice) assert.deepEqual(await rulesFor(code), ["no-double-cast"], code);
      const once = [
        "a as B;", "a as unknown;", "a as const;", "f(a as unknown) as B;", "f<C>(a as unknown) as B;", "a.f(b, c as object) as B;", "f(a)(b as unknown) as B;", "a?.(b as unknown) as B;",
        "f(a as unknown, b as B);", "const a = b as unknown; const c = d as B;", "new Map<string, unknown>(a);", "// a as unknown as B", "/* a as unknown as B */",
        "import { a as b } from 'c';", "let a: B<unknown>;",
      ];
      for (const code of once) assert.deepEqual(await rulesFor(code), [], code);
    });

    test("a cast to never", async () => {
      for (const code of ["f(a as never);", "f(a as never, 1);", "let b = a as never", "[a as never];", "`${a as never}`;", "a as never // why", "(a as never).b;"]) {
        assert.deepEqual(await rulesFor(code), ["no-cast-to-never"], code);
      }
      assert.deepEqual((await rulesFor("a as never as B;")).sort(), ["no-double-cast"]);
      for (const code of ["let a: never;", "[] as never[];", "const f = (): never => g();", "const a = 'as never before';", "// a as never;", "a as neverEnding;"]) {
        assert.deepEqual(await rulesFor(code), [], code);
      }
    });

    test("a comment that hides the error", async () => {
      for (const code of ["// @ts-ignore", "//@ts-ignore", "/* @ts-ignore */", "/** @ts-ignore */", "// @ts-nocheck", "// @ts-expect-error why", "a(); // @ts-ignore", "// Why\n// @ts-ignore"]) {
        assert.deepEqual(await rulesFor(code), ["no-ts-ignore"], code);
      }
      assert.deepEqual(await rulesFor("const A = () => <p>{/* @ts-ignore */}</p>;", "src/a.tsx"), ["no-ts-ignore"]);
      for (const code of ["// @ts-check", "// Never write @ts-ignore", "const a = '// @ts-ignore';", "const a = `// @ts-ignore`;", "// @ts-ignored"]) {
        assert.deepEqual(await rulesFor(code), [], code);
      }
    });

    test("one can be switched off, and files can be allowed or left out", async () => {
      const files = { "src/a.ts": "a as unknown as B;\na as never;\n// @ts-ignore\n", "src/a.test.ts": "a as unknown as B;\n" };
      assert.deepEqual((await found(files)).sort(), [
        "no-cast-to-never src/a.ts:2", "no-double-cast src/a.test.ts:1", "no-double-cast src/a.ts:1", "no-ts-ignore src/a.ts:3",
      ]);
      const off = { rules: { custom: [{ id: "preset/no-cast-to-never", disabled: true }] } };
      assert.deepEqual((await found(files, off, { allowedIn: ["**/*.test.ts"] })).sort(), ["no-double-cast src/a.ts:1", "no-ts-ignore src/a.ts:3"]);
      assert.deepEqual(await found(files, {}, { files: "**/*.test.ts" }), ["no-double-cast src/a.test.ts:1"]);
    });
  });

  test("pure-functions", async () => {
    assert.deepStrictEqual(await violations("pure-functions", {
        "src/ok.pure.ts": "export const add = (a: number, b: number) => a + b;\n",
        "src/ok.pure.test.ts": "",
        "src/untested.pure.ts": 'import { get } from "./user.api";\nconsole.log(get);\n',
        "src/orphan.pure.test.ts": "",
      }), [
      "files/preset/pure-files-need-tests src/untested.pure.ts",
      "files/preset/pure-tests-need-source src/orphan.pure.test.ts",
      "only-in/preset/pure-no-api-imports src/untested.pure.ts",
      "only-in/preset/pure-no-side-effects src/untested.pure.ts",
    ]);
  });

  test("presentational-components", async () => {
    assert.deepStrictEqual(await violations("presentational-components", {
        "src/Card.presentational.tsx": "export const Card = () => <div />;\n",
        "src/List.presentational.tsx": "useEffect(() => {});\nconst [a] = useState(0);\n",
      }), [
      "only-in/preset/presentational-no-side-effects src/List.presentational.tsx",
      "only-in/preset/presentational-no-stateful-hooks src/List.presentational.tsx",
    ]);
  });

  test("single-react-component-per-file skips test and story files", async () => {
    const two = "export function A() { return <a />; }\nexport function B() { return <b />; }\n";
    assert.deepStrictEqual(await violations("single-react-component-per-file", {
        "src/Card.tsx": two,
        "src/Card.test.tsx": two,
        "src/Card.spec.jsx": two,
        "src/Card.stories.tsx": two,
        "src/Card.story.tsx": two,
        "src/Single.tsx": "export function Single() { return <a />; }\n",
      }), ["react-component-count/preset/single-react-component-per-file src/Card.tsx"]);
  });

  test("package-essentials", async () => {
    assert.deepStrictEqual(await violations("package-essentials", {
        "package.json": JSON.stringify({ scripts: { dev: "x", build: "x", test: "x" } }),
      }), ["package-json/preset/required-scripts package.json"]);
  });

  test("layered-architecture", async () => {
    assert.deepStrictEqual(await violations("layered-architecture", {
        "src/shared/lib/format.ts": 'import { login } from "../../features/auth";\n',
        "src/features/auth/index.ts": 'export { login } from "./model/login";\n',
        "src/features/auth/model/login.ts": "export const login = 1;\n",
        "src/app/main.ts": 'import { login } from "../features/auth/model/login";\n',
        "src/components/Old.tsx": "",
      }), [
      "files/preset/no-legacy-dirs src/components/Old.tsx",
      "layers/preset/layer-boundaries src/app/main.ts",
      "layers/preset/layer-boundaries src/shared/lib/format.ts",
    ]);
  });

  test("react-layered", async () => {
    assert.deepStrictEqual(await violations("react-layered", {
        "src/entities/user/model.ts": 'import { x } from "../../widgets/header";\n',
        "src/widgets/header/index.ts": "export const x = 1;\n",
        "src/shared/ui/Card.presentational.tsx": "useState(0);\n",
        "src/shared/lib/date.pure.ts": "setTimeout(() => {}, 1);\n",
      }), [
      "files/preset/pure-files-need-tests src/shared/lib/date.pure.ts",
      "layers/preset/fsd-layers src/entities/user/model.ts",
      "only-in/preset/presentational-purity src/shared/ui/Card.presentational.tsx",
      "only-in/preset/pure-file-purity src/shared/lib/date.pure.ts",
    ]);
  });

  test("react-native-expo", async () => {
    assert.deepStrictEqual(await violations("react-native-expo", {
        "src/screen.ts": "export const S = () => <View />;\n",
        "src/types.d.ts": "declare const X: <T>() => <Foo />;\n",
        "src/log.tsx": 'console.log("x");\nexport const A = () => <View style={{ flex: 1 }} />;\n',
        "src/log.test.tsx": 'console.log("x");\n',
      }), [
      "only-in/preset/no-console-log src/log.tsx",
      "only-in/preset/no-inline-style-objects src/log.tsx",
      "only-in/preset/require-tsx-for-jsx src/screen.ts",
    ]);
  });

  test("react-server-components", async () => {
    assert.deepStrictEqual(await violations("react-server-components", {
        "src/button.tsx": '"use client";\nexport function Button() {}\nexport const buttonVariants = {};\n',
        "src/server.tsx": "export const helpers = {};\n",
      }), ["directive-export-pattern/preset/use-client-exports src/button.tsx"]);
  });
});
