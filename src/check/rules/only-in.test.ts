import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../testing/assert.ts";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import { validateRule } from "../config-schema.ts";
import type { OnlyInRule } from "../types.ts";
import { importMatcher, resolveCodeFlags, runOnlyInRule } from "./only-in.ts";

afterEach(cleanupProjects);

const OPTIONS = { include: [], exclude: [] };

function rule(overrides: Partial<OnlyInRule>): OnlyInRule {
  return {
    type: "only-in",
    id: "test",
    severity: "error",
    files: "src/**/*.ts",
    code: "TODO",
    in: "file",
    message: "No TODOs",
    ...overrides,
  };
}

describe("runOnlyInRule", () => {
  test("^ and $ match per line by default", async () => {
    const cwd = makeProject({
      "src/a.ts": 'import { x } from "./x";\n\nexport default function A() {}\n',
    });

    const result = await runOnlyInRule(rule({ code: "^\\s*export\\s+default\\b" }), { cwd, ...OPTIONS });

    assert.strictEqual(result.results.length, 1);
    assertMatchObject(result.results[0], { line: 3, column: 1 });
    assert.strictEqual(result.results[0]!.context?.matchedText, "export default");
  });

  test("flags replace the default, so an empty string anchors ^ to the start of the file", async () => {
    const cwd = makeProject({ "src/a.ts": "const a = 1;\nexport default a;\n" });

    const result = await runOnlyInRule(rule({ code: "^export default", flags: "" }), { cwd, ...OPTIONS });
    assert.strictEqual(result.results.length, 0);
  });

  test("custom flags such as i are honoured", async () => {
    const cwd = makeProject({ "src/a.ts": "// todo: later\n" });
    const result = await runOnlyInRule(rule({ flags: "im" }), { cwd, ...OPTIONS });
    assert.strictEqual(result.results.length, 1);
  });

  test("a pattern that matches the empty string terminates and reports only real matches", async () => {
    const cwd = makeProject({ "src/a.ts": "const a = 1; // TODO fix\nconst b = 2;\n" });

    const result = await runOnlyInRule(rule({ code: "TODO|", in: "file" }), { cwd, ...OPTIONS });

    assert.strictEqual(result.results.length, 1);
    assert.strictEqual(result.results[0]!.context?.matchedText, "TODO");
  });

  test("reports every match with line, column and surrounding lines", async () => {
    const cwd = makeProject({ "src/a.ts": "one\r\n// TODO a\r\nthree TODO\r\n" });
    const result = await runOnlyInRule(rule({}), { cwd, ...OPTIONS });

    assert.deepStrictEqual(result.results.map((entry) => [entry.line, entry.column]), [
      [2, 4],
      [3, 7],
    ]);
    assert.deepStrictEqual(result.results[0]!.context?.surroundingLines, ["  1 | one", "> 2 | // TODO a", "  3 | three TODO"]);
  });

  test("reportOnce reports the first match per file", async () => {
    const cwd = makeProject({ "src/a.ts": "TODO\nTODO\n" });
    const result = await runOnlyInRule(rule({ reportOnce: true }), { cwd, ...OPTIONS });
    assert.strictEqual(result.results.length, 1);
  });

  test("reports how many files the glob selected", async () => {
    const cwd = makeProject({ "src/a.ts": "", "src/b.ts": "", "lib/c.ts": "" });
    assert.strictEqual((await runOnlyInRule(rule({}), { cwd, ...OPTIONS })).filesChecked, 2);
  });
});

describe("only-in validation", () => {
  const base = { type: "only-in", id: "r", severity: "error", files: "src/**", code: "x", message: "m" };

  test("resolveCodeFlags adds g, strips y and defaults to m", () => {
    assert.strictEqual(resolveCodeFlags(undefined), "mg");
    assert.strictEqual(resolveCodeFlags(""), "g");
    assert.strictEqual(resolveCodeFlags("iy"), "ig");
  });

  test("rejects unsupported flags", () => {
    const [error] = validateRule({ ...base, flags: "mx" }, "c", []).diagnostics;
    assert.strictEqual(error!.level, "error");
    assert.ok(error!.message.includes("unsupported flag"));
  });

  test("warns when a pattern can match the empty string", () => {
    const [warning] = validateRule({ ...base, code: "TODO|", in: "file" }, "c", []).diagnostics;
    assert.strictEqual(warning!.level, "warning");
    assert.ok(warning!.message.includes("can match an empty string"));
  });

  test("validates the pattern with the rule's flags", () => {
    const [error] = validateRule({ ...base, code: "\\p{L", flags: "u" }, "c", []).diagnostics;
    assert.ok(error!.message.includes("not a valid regular expression"));
  });
});

describe("runOnlyInRule: zero-length matches", () => {
  test("lookahead-only patterns report their matches", async () => {
    const cwd = makeProject({ "src/a.ts": "const a = 1;\nconsole.log(a);\n" });
    const result = await runOnlyInRule(rule({ code: "(?=console\\.log)" }), { cwd, ...OPTIONS });
    assert.deepStrictEqual(result.results.map((entry) => [entry.line, entry.context?.matchedText]), [[2, "console.log(a);"]]);
  });
});

describe("comments", () => {
  const CALL = { code: "\\bfetch\\s*\\(", message: "No fetch", in: undefined };

  async function linesOf(file: string, content: string, overrides: Partial<OnlyInRule> = {}): Promise<(number | undefined)[]> {
    const cwd = makeProject({ [file]: content });
    const result = await runOnlyInRule(rule({ files: "src/**/*", ...CALL, ...overrides }), { cwd, ...OPTIONS });
    return result.results.map((one) => one.line);
  }

  test("skips line, block, doc and JSX comments, and a comment after code", async () => {
    const content = [
      "// fetch(1)",
      "/* fetch(2) */",
      "/**",
      " * fetch(4)",
      " */",
      "const a = 1; // fetch(6)",
      "export const App = () => <div>{/* fetch(7) */}</div>;",
      "fetch(8);",
    ].join("\n");
    assert.deepEqual(await linesOf("src/a.tsx", content), [8]);
  });

  test("still finds code after a comment, and next to // in a string", async () => {
    const content = ["/* fetch(1) */ fetch(1);", "const url = 'https://x.test'; fetch(url);", "`// ${fetch(3)}`;"].join("\n");
    assert.deepEqual(await linesOf("src/a.ts", content), [1, 2, 3]);
  });

  test("a match that starts in a line comment does not hide the code below", async () => {
    const content = ["// invoke this with care", "invoke(token);"].join("\n");
    assert.deepEqual(await linesOf("src/a.ts", content, { code: "\\binvoke\\b[^;]*token" }), [2]);
  });

  test("reports a match that runs out of a block comment into code", async () => {
    assert.deepEqual(await linesOf("src/a.ts", "/* why */ fetch(1);", { code: "^.*fetch\\(" }), [1]);
  });

  test("a lookbehind can still ask for a comment", async () => {
    const content = ["// raw: a form needs it", "raw();", "raw();"].join("\n");
    assert.deepEqual(await linesOf("src/a.ts", content, { code: "(?<!// raw: [^\\n]*\\n)\\braw\\(" }), [3]);
  });

  test('"in": "file" looks in comments too', async () => {
    assert.deepEqual(await linesOf("src/a.ts", "// fetch(1)\nfetch(2);", { in: "file" }), [1, 2]);
  });

  test("files in other languages are matched whole", async () => {
    assert.deepEqual(await linesOf("src/a.css", "/* fetch(1) */"), [1]);
  });

  test("warns about a pattern that only a comment can match, unless in is set", () => {
    const warnings = (pattern: string, scope?: "code" | "file") =>
      validateRule(rule({ code: pattern, in: scope }), "c", []).diagnostics.filter((one) => one.message.includes("looks for a comment"));
    for (const pattern of ["TODO", "\\b(?:TODO|FIXME)\\b", "//\\s*eslint", "\\/\\/ x", "/\\*", "@ts-ignore", "^\\s*biome-ignore"]) {
      assert.equal(warnings(pattern).length, 1, pattern);
      assert.equal(warnings(pattern, "file").length, 0, pattern);
    }
    for (const pattern of ["\\bfetch\\(", "TODOS_TABLE", "https://", "(?<!//[^\\n]*)fetch"]) assert.equal(warnings(pattern).length, 0, pattern);
  });
});

describe("allowedIn", () => {
  test("the code is fine there, and nowhere else", async () => {
    const cwd = makeProject({ "src/a.api.ts": "invoke('x');\n", "src/b.ts": "const r = invoke('x');\n" });
    const result = await runOnlyInRule(rule({ code: "\\binvoke\\(", allowedIn: ["src/**/*.{api,bridge}.ts"] }), { cwd, ...OPTIONS });
    assert.deepEqual(result.results.map((entry) => [entry.file, entry.line]), [["src/b.ts", 1]]);
    assert.equal(result.filesChecked, 2);
  });
});

describe("several patterns", () => {
  test("report in the order of the file, and one place once", async () => {
    const cwd = makeProject({ "src/a.ts": "beta();\nalpha();\n" });
    const result = await runOnlyInRule(rule({ code: ["alpha", "beta", "alpha\\("] }), { cwd, ...OPTIONS });
    assert.deepEqual(result.results.map((entry) => entry.line), [1, 2]);
  });

  test("reportOnce means once for the file, not once for each pattern", async () => {
    const cwd = makeProject({ "src/a.ts": 'beta();\nalpha();\nimport "zod";\n' });
    const result = await runOnlyInRule(rule({ code: ["alpha", "beta"], import: "zod", reportOnce: true }), { cwd, ...OPTIONS });
    assert.deepEqual(result.results.map((entry) => entry.line), [1]);
  });
});

describe("import", () => {
  const imports = (overrides: Partial<OnlyInRule>): OnlyInRule => rule({ code: undefined, in: undefined, files: "src/**/*.{ts,tsx}", ...overrides });

  test("finds every kind of import outside allowedIn", async () => {
    const cwd = makeProject({
      "src/a.api.ts": 'import { invoke } from "@tauri-apps/api";\n',
      "src/b.bridge.ts": 'import { invoke } from "@tauri-apps/api";\n',
      "src/c.ts": 'import "server-only";\nimport { invoke } from "@tauri-apps/api";\n',
      "src/d.ts": 'export * from "@tauri-apps/api/core";\n',
      "src/e.ts": 'const x = require("@tauri-apps/api");\n// import "@tauri-apps/api";\n',
    });
    for (const pattern of ["@tauri-apps/*", "@tauri-apps", "/^@tauri-apps\\//"]) {
      const result = await runOnlyInRule(imports({ import: pattern, allowedIn: ["src/**/*.{api,bridge}.ts"] }), { cwd, ...OPTIONS });
      assert.deepEqual(
        result.results.map((entry) => [entry.file, entry.line]),
        [["src/c.ts", 2], ["src/d.ts", 1], ["src/e.ts", 1]],
        pattern
      );
    }
  });

  test("leaves type-only imports alone unless includeTypeImports is set", async () => {
    const cwd = makeProject({ "src/a.ts": 'import type { A } from "zod";\nimport { type B } from "zod";\n' });
    assert.equal((await runOnlyInRule(imports({ import: "zod" }), { cwd, ...OPTIONS })).results.length, 0);
    assert.equal((await runOnlyInRule(imports({ import: "zod", includeTypeImports: true }), { cwd, ...OPTIONS })).results.length, 2);
  });

  test("a name is that module and what is under it, not one that starts the same", () => {
    const lodash = importMatcher("lodash");
    assert.deepEqual(["lodash", "lodash/fp", "lodash-es", "./lodash"].map(lodash), [true, true, false, false]);
    const db = importMatcher("@acme/*/db");
    assert.deepEqual(["@acme/shop/db", "@acme/shop/db/users", "@acme/shop"].map(db), [true, true, false]);
  });

  test("a Node module is the same with and without node:", () => {
    for (const pattern of ["child_process", "node:child_process"]) {
      assert.deepEqual(["child_process", "node:child_process", "fs"].map(importMatcher(pattern)), [true, true, false]);
    }
    assert.deepEqual(["fs/promises", "node:fs"].map(importMatcher("fs")), [true, true]);
  });

  test("between slashes it is a regex on the import as written", () => {
    assert.deepEqual(["./price.api", "./price.api.ts", "./api"].map(importMatcher("/\\.api(\\.ts)?$/")), [true, true, false]);
  });

  test("validation: needs code or import, and a regex that compiles", () => {
    const errors = (raw: Record<string, unknown>): string[] =>
      validateRule({ type: "only-in", id: "r", severity: "error", files: "a", message: "m", ...raw }, "c", []).diagnostics.map((one) => one.message);
    assert.match(errors({})[0] ?? "", /add "code", "import", "types" or "comments"/);
    assert.match(errors({ code: [] })[0] ?? "", /add "code", "import", "types" or "comments"/);
    assert.match(errors({ import: "/(/" })[0] ?? "", /invalid regex/);
    assert.deepEqual(errors({ import: ["zod", "/^zod/"] }), []);
  });
});

describe("comments", () => {
  const found = async (files: Record<string, string>, overrides: Partial<OnlyInRule> = {}) => {
    const only = rule({ files: "src/**", comments: true, message: "No comments", ...overrides });
    delete only.code;
    const result = await runOnlyInRule(only, { cwd: makeProject(files), ...OPTIONS });
    return { ...result, places: result.results.map((one) => `${one.file}:${one.line} ${one.context?.matchedText}`) };
  };

  test("every comment is one mistake, and lines of // under each other are one comment", async () => {
    const { places } = await found({
      "src/a.ts": "// one\n// still one\n\n// two\nconst a = 1; // three\n// four\n/* five */\n/**\n * six\n */\nconst b = /* seven */ 2;\n",
      "src/b.tsx": "const b = <p>{/* eight */}not // one</p>;\n",
    });
    assert.deepEqual(places, [
      "src/a.ts:1 // one", "src/a.ts:4 // two", "src/a.ts:5 // three", "src/a.ts:6 // four",
      "src/a.ts:7 /* five */", "src/a.ts:8 /**", "src/a.ts:11 /* seven */ 2;", "src/b.tsx:1 /* eight */}not // one</p>;",
    ]);
  });

  test("text that only looks like a comment isn't one", async () => {
    const { places } = await found({
      "src/a.ts": "#!/usr/bin/env node\nconst a = 'http://x.y/*z*/';\nconst b = `// ${a} /* no */`;\nconst c = /[/*]\\/\\//;\n",
    });
    assert.deepEqual(places, []);
  });

  test("allowedIn and allowedComments let comments through; a line above one isn't covered", async () => {
    const { places } = await found(
      {
        "src/free/a.ts": "// fine here\n",
        "src/a.ts": "// SAFETY: checked above,\n// as the parser says\nlet a;\n/**\n * SAFETY: also\n */\nlet b;\n// Why not\n// SAFETY: no\nlet c; // not SAFETY: either\n",
      },
      { allowedIn: ["src/free/**"], allowedComments: ["^SAFETY:"] }
    );
    assert.deepEqual(places, ["src/a.ts:8 // Why not", "src/a.ts:10 // not SAFETY: either"]);
  });

  test("other languages aren't read, and the rule says so", async () => {
    const { places, notices } = await found({ "src/a.css": "/* red */\n", "src/a.ts": "let a;\n" });
    assert.deepEqual(places, []);
    assert.deepEqual(notices, ["comments are found in JavaScript and TypeScript only: 1 other file(s) not checked for them, such as src/a.css"]);
  });

  test("validation", () => {
    const messages = (entry: object) =>
      validateRule({ type: "only-in", id: "c", severity: "error", files: "**", message: "m", ...entry }, "c", []).diagnostics.map((one) => one.message);
    assert.deepEqual(messages({ comments: true, allowedComments: ["^SAFETY:"] }), []);
    assert.match(messages({ comments: true, allowedComments: ["("] })[0] ?? "", /^invalid regex \(/);
    assert.match(messages({ comments: true, allowedComments: ["x|"] })[0] ?? "", /matches any comment/);
    assert.match(messages({ import: "a", allowedComments: ["a"] })[0] ?? "", /has no effect without "comments"/);
    assert.match(messages({ comments: false })[0] ?? "", /add "code", "import", "types" or "comments"/);
  });
});

describe("types", () => {
  const found = async (files: Record<string, string>, overrides: Partial<OnlyInRule> = {}) => {
    const only = rule({ files: "src/**", types: "any", message: "No any", ...overrides });
    delete only.code;
    const result = await runOnlyInRule(only, { cwd: makeProject(files), ...OPTIONS });
    return { ...result, places: result.results.map((one) => `${one.file}:${one.line}:${one.column} ${one.context?.matchedText}`) };
  };
  const count = async (code: string, overrides?: Partial<OnlyInRule>, file = "src/a.ts") => (await found({ [file]: code }, overrides)).places.length;

  test("finds one wherever a type can be written", async () => {
    const written = [
      "let a: any;", "let a:any;", "let a: any[];", "let a: Array<any>;", "let a: Record<string, any>;", "let a: string | any;", "let a: [...any];", "let a: `${any}`;", "let a:" + " ".repeat(300) + "\n" + " ".repeat(300) + "any;", "let a: new () => any;", "function f(this: B): this is any {}", "let a: [any];",
      "const a = b as any;", "const a = <any>b;", "const a = b satisfies any;", "f<any>();", "new Map<string, any>();",
      "function f(a: any) {}", "function f(...a: any[]) {}", "function f(): any {}", "const f = (a?: any) => a;", "const f = (): any => 1;",
      "try {} catch (e: any) {}", "type A = any;", "type A =\n  // loose\n  any;", "type A = /* loose */ any;", "type A = readonly any[];",
      "type A = keyof any;", "type A<T = any> = T;", "type A<T extends any> = T;", "type A = B extends any ? 1 : 2;", "type A = B extends C ? any : 2;",
      "type A = { [K in any]: 1 };", "type A = () => any;", "interface A { b: any }", "class A { b?: any; }", "class A extends B<any> {}",
      "function f(a: unknown): a is any { return true; }", "function f(a: unknown): asserts a is any {}", "declare const a: any;", "abstract class A { abstract b(): any }",
    ];
    for (const code of written) assert.equal(await count(code), 1, code);
    assert.equal(await count("const A = (props: any) => <p>{props.b as any}</p>;", {}, "src/a.tsx"), 2);
  });

  test("the same word elsewhere isn't a type", async () => {
    const other = [
      "// any", "/* : any */", 'const a = ": any";', "const a = `<any> ${b} as any`;", "const a = /: any/;", "const any = 1; f(any);", "Promise.any(a);",
      "const a = { any: 1 };", "const a = { b: any };", "const a = b ? any : c;", "import any from 'any';", "let a: many;", "let a: anyOf;", "let a: { any: string };",
      "let a: any.Thing;", "class A { any() {} }", "enum A { any }", "/** @param {any} a */\nfunction f(a: string) {}",
    ];
    for (const code of other) assert.equal(await count(code), 0, code);
    assert.equal(await count("const A = () => <p title=\"any\">any: any</p>;", {}, "src/a.tsx"), 0);
  });

  test("other names: with dots, several, and not a class that is extended", async () => {
    const files = {
      "src/a.tsx": "const A: React.FC = B;\nlet b: Function, c: React . FC<string>, d: FC;\nclass D extends Function {}\nclass E implements Function {}\ninterface F extends Function {}\n",
    };
    assert.deepEqual((await found(files, { types: ["React.FC", "Function"] })).places, [
      "src/a.tsx:1:10 React.FC", "src/a.tsx:2:8 Function", "src/a.tsx:2:21 React.FC", "src/a.tsx:4:20 Function", "src/a.tsx:5:21 Function",
    ]);
    assert.equal(await count("let a: $any, b: any;", { types: "$any" }), 1);
  });

  test("a match late in one file doesn't hide an early one in the next", async () => {
    const { places } = await found({ "src/a.ts": `${"let x;\n".repeat(50)}let a: any;\n`, "src/b.ts": "let b: any;\n" });
    assert.deepEqual(places, ["src/a.ts:51:8 any", "src/b.ts:1:8 any"]);
  });

  test("allowedIn, reportOnce, and the lines around it", async () => {
    const files = { "src/free/a.ts": "let a: any;\n", "src/b.ts": "let a: 1;\nlet b: any;\nlet c: any;\n" };
    const { places, results } = await found(files, { allowedIn: ["src/free/**"], reportOnce: true });
    assert.deepEqual(places, ["src/b.ts:2:8 any"]);
    assert.deepEqual(results[0]?.context, {
      matchedText: "any", expectedValue: "only in src/free/**", surroundingLines: ["  1 | let a: 1;", "> 2 | let b: any;", "  3 | let c: any;"],
    });
  });

  test("other languages have no types to read, and the rule says so", async () => {
    const { places, notices } = await found({ "src/a.js": "let a; // : any\n", "src/a.ts": "let a;\n", "src/b.mts": "let a: any;\n" });
    assert.deepEqual(places, ["src/b.mts:1:8 any"]);
    assert.deepEqual(notices, ["types are found in TypeScript only: 1 other file(s) not checked for them, such as src/a.js"]);
  });

  test("validation: the name of a type, not how it is written", () => {
    const messages = (types: unknown) =>
      validateRule({ type: "only-in", id: "t", severity: "error", files: "**", message: "m", types }, "c", []).diagnostics.map((one) => one.message);
    assert.deepEqual(messages(["any", "React.FC", "$Any"]), []);
    assert.match(messages(["any", "any[]"])[0] ?? "", /"any\[\]" isn't the name of a type/);
    assert.match(messages([])[0] ?? "", /add "code", "import", "types" or "comments"/);
  });
});
