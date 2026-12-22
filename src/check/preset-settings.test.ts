import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { ConfigError, loadConfigWithDiagnostics } from "./config-loader.ts";
import { check } from "./index.ts";
import { fillPreset } from "./preset-settings.ts";

afterEach(cleanupProjects);

/** A preset file: only the files a project names may print. */
const PRINTS = {
  name: "prints",
  settings: {
    printsIn: { description: "The files that may print", example: ["src/cli.ts"] },
    code: { description: "The folder with the code", default: "src" },
  },
  rules: {
    custom: [
      {
        id: "terminal",
        type: "only-in",
        severity: "error",
        files: "{{code}}/**/*.ts",
        code: "console\\.",
        allowedIn: ["{{printsIn}}", "{{code}}/debug.ts"],
        message: "Only {{printsIn}} may print",
        examples: {
          bad: [{ file: "src/total.ts", code: "console.log(1);\n" }],
          good: [{ file: "src/cli.ts", code: "const css = { ...{{ color }} };\nconsole.log(1);\n" }],
        },
      },
    ],
  },
};

const project = (extendsValue: unknown, files: Record<string, string> = {}) =>
  makeProject({
    ".chaperone.json": JSON.stringify({ version: "1.0.0", extends: extendsValue }),
    "prints.json": JSON.stringify(PRINTS),
    ...files,
  });

/** The configuration errors, as "path: message" */
function errors(cwd: string): string[] {
  try {
    loadConfigWithDiagnostics(cwd);
    return [];
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.diagnostics.map((one) => `${one.path ?? one.source}: ${one.message}`);
  }
}

describe("a project gives a preset its settings", () => {
  test("in a preset file; its examples still hold, though they use other names", async () => {
    const cwd = project([{ preset: "./prints.json", settings: { printsIn: ["lib/main.ts", "lib/help.ts"], code: "lib" } }], {
      "lib/main.ts": "console.log(1);\n",
      "lib/help.ts": "console.log(1);\n",
      "lib/debug.ts": "console.log(1);\n",
      "lib/total.ts": "console.log(1);\n",
    });
    const { results } = await check({ cwd, format: "json" });
    assert.deepEqual(results.map((one) => `${one.file}: ${one.message}`), ["lib/total.ts: Only lib/main.ts, lib/help.ts may print"]);
  });

  test("in a built-in preset, which works without them too", async () => {
    const files = {
      "source/features/cart/index.ts": "export const cart = 1;\n",
      "source/shared/a.ts": 'import { cart } from "../features/cart";\n',
      "src/features/cart/index.ts": "export const cart = 1;\n",
      "src/shared/a.ts": 'import { cart } from "../features/cart";\n',
    };
    const found = async (entry: unknown) => {
      const { results } = await check({ cwd: project([entry], files), format: "json" });
      return results.map((one) => one.file);
    };
    assert.deepEqual(await found("chaperone/layered-architecture"), ["src/shared/a.ts"]);
    assert.deepEqual(await found({ preset: "chaperone/layered-architecture", settings: { root: "source" } }), ["source/shared/a.ts"]);
  });

  test("one entry without a list, and one text where the preset wants a list", () => {
    const { config } = loadConfigWithDiagnostics(project({ preset: "./prints.json", settings: { printsIn: "src/main.ts" } }));
    const rule = config.rules?.custom?.[0];
    assert.ok(rule?.type === "only-in");
    assert.deepEqual([rule.files, rule.allowedIn], ["src/**/*.ts", ["src/main.ts", "src/debug.ts"]]);
  });

  test("a preset file passes its settings on to the preset it extends", () => {
    const cwd = project([{ preset: "./team.json", settings: { entry: ["src/run.ts"] } }], {
      "team.json": JSON.stringify({
        settings: { entry: { description: "The command", example: ["src/cli.ts"] } },
        extends: [{ preset: "./prints.json", settings: { printsIn: ["{{entry}}"] } }],
      }),
    });
    const rule = loadConfigWithDiagnostics(cwd).config.rules?.custom?.[0];
    assert.equal(rule?.message, "Only src/run.ts may print");
  });

  test("a rule whose own example is wrong is still an error", async () => {
    const wrong = structuredClone(PRINTS);
    wrong.rules.custom[0]!.examples.bad[0]!.code = "print(1);\n";
    const cwd = project([{ preset: "./prints.json", settings: { printsIn: ["src/main.ts"] } }], { "prints.json": JSON.stringify(wrong) });
    const { results } = await check({ cwd, format: "json" });
    assert.deepEqual(results.map((one) => one.message), [
      "Bad example 1 (src/total.ts) is not flagged: the rule doesn't catch it. Fix the rule, or the example.",
    ]);
  });
});

describe("wrong settings are configuration errors that name them", () => {
  const cases: Array<[string, unknown, string[]]> = [
    ["a missing one", ["./prints.json"], [
      'extends[0]: prints.json needs the setting "printsIn": The files that may print (for example ["src/cli.ts"])',
    ]],
    ["a misspelled one", [{ preset: "./prints.json", settings: { printIn: ["a.ts"], printsIn: ["b.ts"] } }], [
      'extends[0]: prints.json has no setting "printIn" (did you mean "printsIn"?)',
    ]],
    ["an unknown one", [{ preset: "./prints.json", settings: { printsIn: ["b.ts"], volume: 3 } }], [
      'extends[0]: prints.json has no setting "volume" (it takes: printsIn, code)',
    ]],
    ["one of another type", [{ preset: "./prints.json", settings: { printsIn: 3, code: ["a", "b"] } }], [
      'extends[0]: setting "printsIn" of prints.json must be a list of texts (for example ["src/cli.ts"])',
      'extends[0]: setting "code" of prints.json must be a text (for example "src")',
    ]],
    ["a preset that takes none", [{ preset: "chaperone/pure-functions", settings: { root: "lib" } }], [
      'extends[0]: chaperone/pure-functions has no setting "root" (it takes no settings)',
    ]],
    ["a misspelled field", [{ preset: "./prints.json", setings: {} }], [
      'extends[0]: unknown field "setings" (did you mean "settings"?): an entry has "preset" and "settings"',
    ]],
    ["settings that are a list", [{ preset: "./prints.json", settings: [] }], [
      'extends[0]: "settings" must be an object, with a value for each setting',
    ]],
    ["one preset with two sets of settings", [
      { preset: "./prints.json", settings: { printsIn: ["a.ts"] } },
      { preset: "./prints.json", settings: { printsIn: ["b.ts"] } },
    ], [
      "extends[1]: prints.json is already used with other settings, by .chaperone.json: use it once, with the settings of both",
    ]],
  ];
  for (const [name, value, expected] of cases) {
    test(name, () => assert.deepEqual(errors(project(value)), expected));
  }

  test("the same settings twice are one use", () => {
    const entry = { preset: "./prints.json", settings: { printsIn: ["a.ts"] } };
    assert.deepEqual(errors(project([entry, entry])), []);
  });

  test("settings in the project's own config", () => {
    const cwd = makeProject({ ".chaperone.json": JSON.stringify({ settings: { a: { description: "A", default: "b" } } }) });
    assert.match(errors(cwd).join("\n"), /^settings: only a preset has "settings"/);
  });
});

describe("mistakes in a preset are said once, where they are", () => {
  const fill = (settings: unknown, rest: Record<string, unknown>) => fillPreset({ settings, ...rest }, {}, "p").presetErrors;
  const root = { root: { description: "The folder", default: "src" }, all: { description: "Folders", default: ["a", "b"] } };

  test("a placeholder without a setting, except in example code", () => {
    assert.deepEqual(fill(root, { files: "{{rot}}/**", examples: { bad: [{ code: "style={{ color }}" }] } }), [
      'uses {{rot}}, which is not in its "settings" (did you mean "root"?)',
    ]);
  });
  test("a list inside a longer text", () => {
    assert.match(fill(root, { files: "{{all}}/**" })[0] ?? "", /^\{\{all\}\} is a list, so it can't be part of a longer text/);
  });
  test("a setting with neither a default nor an example", () => {
    assert.deepEqual(fill({ a: { description: "A" } }, {}), ['"settings.a": needs a "default", or an "example" when a project has to give it']);
  });
});
