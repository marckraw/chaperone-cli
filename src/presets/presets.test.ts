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
