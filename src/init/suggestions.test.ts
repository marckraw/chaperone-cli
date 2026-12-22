import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { choosePresets, describeSuggestion } from "./index.ts";
import { suggestPresets } from "./suggestions.ts";

afterEach(() => cleanupProjects());

const suggest = (pkg: object, files: Record<string, string> = {}) =>
  suggestPresets(makeProject({ "package.json": JSON.stringify(pkg), ...files }));
const names = async (pkg: object, files?: Record<string, string>) => (await suggest(pkg, files)).map((one) => one.preset.replace("chaperone/", ""));

const PACKAGE = { files: ["dist"], engines: { node: ">=24" }, scripts: { prepack: "npm run build" } };
const REACT = { private: true, dependencies: { react: "^19.0.0" } };
const COMPONENT = { "src/App.tsx": "export function App() {\n  return <p />;\n}\n" };

describe("suggestPresets", () => {
  test("a command-line tool: with the files that print, exit and read the environment today", async () => {
    const [cli, npm] = await suggest({ ...PACKAGE, bin: { tool: "./dist/cli.js" } }, {
      "src/cli.ts": "console.log(process.env.A);\nprocess.exit(1);\n",
      "src/spinner.ts": "process.stderr.write('.');\n",
      "src/token.ts": "export const token = process.env.TOKEN;\n",
      "src/total.ts": "export const total = 1;\n",
    });
    assert.deepEqual(cli, {
      preset: "chaperone/cli",
      settings: { entry: ["src/cli.ts"], printsIn: ["src/spinner.ts"], readsEnvIn: ["src/token.ts"] },
      why: 'package.json has a "bin", and src/cli.ts runs it',
      covered: [],
      finds: 0,
    });
    assert.equal(npm?.preset, "chaperone/npm-package");
  });

  test("commands that aren't built, and code outside src", async () => {
    const [cli] = await suggest({ private: true, bin: "bin/tool.js" }, { "bin/tool.js": "console.log(1);\n", "src/a.js": "" });
    assert.deepEqual(cli?.settings, { entry: ["bin/tool.js"], files: "{src,bin}/**/*.{ts,mts,cts,js,mjs,cjs}", dist: "bin" });
    assert.equal(cli?.finds, 0);
  });

  test("no command-line preset when it can't tell what runs", async () => {
    assert.deepEqual(await names({ private: true, bin: "dist/cli.js" }), []);
    assert.deepEqual(await names({ private: true, bin: "cli.js" }, { "cli.js": "" }), []);
  });

  test("an npm package, with what it doesn't do yet", async () => {
    const exports = { ".": { types: "./lib/index.d.ts", default: "./lib/index.js" }, "./package.json": "./package.json" };
    const [npm, ...others] = await suggest({ exports });
    assert.deepEqual([npm?.preset, npm?.settings, npm?.finds, others.length], ["chaperone/npm-package", { dist: "lib" }, 3, 0]);
    assert.deepEqual(await names({ private: true, exports }), []);
    assert.deepEqual(await names({ main: "src/index.ts" }), []);
  });

  test("a React app, an Expo app and one in layers", async () => {
    assert.deepEqual(await names(REACT, COMPONENT), ["single-react-component-per-file"]);
    assert.deepEqual(await names({ ...REACT, dependencies: { react: "1", expo: "1" } }, COMPONENT), ["single-react-component-per-file", "react-native-expo"]);
    assert.deepEqual(await names(REACT, { "src/features/cart/index.ts": "", "src/shared/a.ts": "" }), ["react-layered"]);
    assert.deepEqual(await names({}, { "src/features/cart/index.ts": "", "src/shared/a.ts": "" }), ["layered-architecture"]);
    assert.deepEqual(await names(REACT, { "src/A.tsx": '"use client";\nexport const A = () => null;\n' }), ["single-react-component-per-file", "react-server-components"]);
    assert.deepEqual(await names({}, { "src/a.pure.ts": "", "src/A.presentational.tsx": "" }), ["pure-functions", "presentational-components"]);
  });

  test("what the linter has is left out: a rule, or the whole preset", async () => {
    const oxlint = (rules: object) => ({ ...COMPONENT, ".oxlintrc.json": JSON.stringify({ rules }) });
    assert.deepEqual(await names(REACT, oxlint({ "react/no-multi-comp": "error" })), []);
    assert.deepEqual(await names(REACT, oxlint({ "react/no-multi-comp": ["off"] })), ["single-react-component-per-file"]);
    const expo = (await suggest({ dependencies: { expo: "1" } }, { "eslint.config.js": "export default [{ rules: { 'no-console': 'warn' } }];\n" }))[0]!;
    assert.deepEqual(expo.covered, [{ id: "preset/no-console-log", by: "eslint.config.js" }]);
    assert.ok(describeSuggestion(expo).includes("  Without preset/no-console-log: eslint.config.js has it"));
  });

  test("nothing without a package.json, or with one that isn't JSON", async () => {
    assert.deepEqual(await suggestPresets(makeProject(COMPONENT)), []);
    assert.deepEqual(await suggestPresets(makeProject({ "package.json": "{" })), []);
  });
});

test("choosePresets adds only what got a yes", async () => {
  const suggestions = await suggest({ ...PACKAGE, bin: "dist/cli.js" }, { "src/cli.ts": "" });
  const asked: string[] = [];
  const chosen = await choosePresets(suggestions, async (question) => asked.push(question) === 2);
  assert.deepEqual(asked, ["? Use chaperone/cli", "? Use chaperone/npm-package"]);
  assert.deepEqual(chosen.map((one) => one.preset), ["chaperone/npm-package"]);
});
