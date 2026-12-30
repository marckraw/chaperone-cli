import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import type { ChaperoneConfig, CustomRule } from "../types.ts";
import { runAllRules } from "../rules/index.ts";
import { conclude, type Work } from "./parts.ts";
import { FILES_A_THREAD, startWorker } from "./threads.ts";
import type { RuleRunnerOptions } from "../rules/types.ts";
import { createRuleContext } from "../rules/utils/rule-context.ts";

afterEach(cleanupProjects);

const RULES: CustomRule[] = [
  { type: "only-in", id: "no-fetch", severity: "error", files: "src/**/*.{ts,tsx}", code: "\\bfetch\\(", allowedIn: ["src/f7.ts"], message: "No fetch" },
  { type: "only-in", id: "no-lodash", severity: "warning", files: "src/**", import: "lodash", message: "No lodash" },
  // It can't look for types or comments in the styles, which it says once for all files
  { type: "only-in", id: "no-any", severity: "error", files: "src/**", types: "any", message: "No any" },
  { type: "only-in", id: "no-comments", severity: "error", files: "src/**", comments: true, message: "No comments" },
  { type: "comment-integrity", id: "comments", severity: "error", files: "src/**/*.{ts,tsx}" },
  { type: "react-component-count", id: "one-component", severity: "error", files: "src/**/*.tsx", maxComponents: 1 },
  {
    type: "component-location",
    id: "ui",
    severity: "error",
    files: "src/**/*.tsx",
    componentType: "presentational",
    requiredLocation: "src/ui/",
    mustBeIn: true,
  },
  { type: "directive-export-pattern", id: "client", severity: "error", files: "src/**/*.tsx", directive: "use client", allowedExportNamePatterns: ["Client$"] },
  { type: "no-repeats", of: "code", id: "copies", severity: "error", files: "src/**/*.{ts,tsx}", minTokens: 30, minLines: 2 },
  { type: "no-repeats", of: "strings", id: "strings", severity: "error", files: "src/**/*.{ts,tsx}", max: 3, minTokens: 2 },
  { type: "no-repeats", of: "strings", id: "classes", severity: "error", files: "src/**/*.{ts,tsx}", within: "className=", max: 3, minTokens: 2 },
  { type: "no-repeats", of: "names", id: "names", severity: "error", files: "src/**/*.ts", key: "^f(\\d)" },
  { type: "layers", id: "layers", severity: "error", layers: { ui: { files: "src/ui/**", mayUse: [] }, code: { files: "src/*.ts" } } },
  { type: "symbol-reference", id: "tested", severity: "error", sourceFiles: "src/*.ts", targetFiles: "src/**/*.test.ts" },
  { type: "files", id: "needs-test", severity: "error", files: "src/*.ts", needs: "*.test.ts" },
];

/** Keeps the main thread waiting, so that the other threads take all the parts. Alone, it would be done before they start. */
const WAIT: CustomRule = { type: "command", id: "wait", severity: "error", command: process.execPath, args: ["-e", "setTimeout(() => {}, 400)"] };

/** 60 files, every one with something that rules find, and some that only a comparison of files finds. */
function makeCrowd(): string {
  const files: Record<string, string> = { "src/theme.css": "/* Note */ .a { color: red }\n" };
  for (let index = 0; index < 40; index++) {
    files[`src/f${index}.ts`] = [
      index % 5 === 0 ? 'import map from "lodash";' : `const map = ${index};`,
      // Every sixth is a comment that a merge broke: it opens twice
      ...(index % 6 === 0 ? ["/**", ` * Loads ${index}.`, "/**", ` * Loads it.`, " */"] : [`// Note: ${index}`]),
      `export function load${index}(input: any): unknown {`,
      `  return fetch("two words ${index % 6}") ?? map ?? input;`,
      "}",
      ...(index % 9 === 0 ? ["export function same(a: number, b: number): number {", "  const c = a * b + a - b;", "  const d = c * c + a / b;", "  return c > d ? c - d : d - c;", "}"] : []),
      "",
    ].join("\n");
  }
  for (let index = 0; index < 20; index++) {
    files[`src/${index % 3 === 0 ? "ui" : "pages"}/View${index}.tsx`] = [
      '"use client";',
      `import { load${index} } from "../f${index}.ts";`,
      `export function View${index}() { return <p className="flex gap-2">{String(load${index}(1))}</p>; }`,
      ...(index % 2 === 0 ? [`export function Other${index}() { return <b>{fetch("x")}</b>; }`] : []),
      "",
    ].join("\n");
  }
  return makeProject(files);
}

const run = (cwd: string, options: Partial<RuleRunnerOptions>, rules = [WAIT, ...RULES]) =>
  runAllRules({ version: "1.0.0", rules: { custom: rules } } satisfies ChaperoneConfig, { cwd, include: [], exclude: [], ...options });

describe("a check on several threads", () => {
  test("finds the same, in the same order, as one thread, and as the rules one by one", async () => {
    const cwd = makeCrowd();
    const one = await run(cwd, { threads: 1 });
    // Every rule has something to say, or this test says nothing about it
    for (const { id } of RULES) assert.ok(one.byRule[id]!.results.length > 0, `${id} finds nothing`);
    assert.ok(one.byRule["no-any"]!.notices!.length > 0);

    assert.deepStrictEqual(await run(cwd, { threads: 3 }), one);
    assert.deepStrictEqual(await run(cwd, { threads: 8 }), one);
    assert.deepStrictEqual(await run(cwd, { onDebug: () => {} }), one);
  });

  test("looks only at changed files, where one thread does", async () => {
    const cwd = makeCrowd();
    const changedFiles = new Set(["src/f9.ts", "src/f12.ts", "src/pages/View2.tsx"]);
    const [one, three] = await Promise.all([1, 3].map((threads) => run(cwd, { threads, context: createRuleContext(cwd, [], { changedFiles }) })));
    assert.ok(one!.results.length > 0);
    assert.ok(one!.byRule["no-fetch"]!.results.every(({ file }) => changedFiles.has(file)));
    assert.deepStrictEqual(three, one);
  });

  test("a file that no thread can read is told", async (t) => {
    const cwd = makeCrowd();
    chmodSync(join(cwd, "src/f3.ts"), 0o000);
    const contexts = [1, 3].map((threads) => ({ threads, context: createRuleContext(cwd, []) }));
    // Only a rule that works in parts: the others read on the main thread
    const [one, three] = await Promise.all(contexts.map((options) => run(cwd, options, [WAIT, RULES[0]!])));
    // The superuser reads it anyway, and so does Windows
    if (contexts[0]!.context.index.unreadable().length === 0) return t.skip("every file can be read here");
    assert.deepStrictEqual(contexts.map(({ context }) => context.index.unreadable()), [["src/f3.ts"], ["src/f3.ts"]]);
    assert.deepStrictEqual(three, one);
  });

  test("files that are not on the disk are never looked for there", async () => {
    const cwd = makeProject({ "src/a.ts": "fetch(1);\n" });
    const context = createRuleContext(cwd, [], { contents: { "src/a.ts": "ok();\n", "src/b.ts": "fetch(2);\n" } });
    const { byRule } = await run(cwd, { threads: 3, context }, [WAIT, RULES[0]!]);
    assert.deepStrictEqual(byRule["no-fetch"]!.results.map(({ file }) => file), ["src/b.ts"]);
  });
});

describe("a thread that fails", () => {
  const work: Work = { cwd: import.meta.dirname, include: [], exclude: [], files: ["threads.ts"], partSize: 1, rules: [], next: new SharedArrayBuffer(4) };
  const worker = (code: string) => startWorker(work, new URL(`data:text/javascript,${encodeURIComponent(code)}`));

  test("fails the check with its message", async () => {
    await assert.rejects(worker('throw new Error("out of luck")').done, /^Error: A thread of the check failed: out of luck$/);
  });

  test("fails the check when it ends without results", async () => {
    await assert.rejects(worker("process.exit(3)").done, /^Error: A thread of the check ended without its results \(exit code 3\)$/);
  });

  test("a rule that crashes in one part gives that error, and no half of its results", () => {
    const rule = RULES[0]!;
    const found = { ruleId: rule.id, results: [], filesChecked: 2 };
    const failed = { ...found, results: [{ file: ".chaperone.json", rule: "x", message: "Rule crashed: boom", severity: "error" as const, source: "custom" as const }], crashed: true as const };
    const parts = [found, failed, found].map((result) => ({ kind: "result" as const, result }));
    const cwd = makeProject();
    assert.deepStrictEqual(conclude(rule, parts, { cwd, include: [], exclude: [], context: createRuleContext(cwd, []) }), failed);
  });

  test("ends a large check with exit code 2, not with half a report", () => {
    const files = Object.fromEntries(Array.from({ length: FILES_A_THREAD }, (_, index) => [`src/f${index}.ts`, "fetch(1);\n"]));
    const cwd = makeProject({
      ...files,
      ".chaperone.json": JSON.stringify({ version: "1.0.0", rules: { custom: [RULES[0]] } }),
      "crash.mjs":
        'import { registerHooks } from "node:module";\n' +
        'registerHooks({ load(url, context, nextLoad) { if (/run\\/worker\\.ts$/.test(url)) throw new Error("simulated crash"); return nextLoad(url, context); } });\n',
    });
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [...args, join(import.meta.dirname, "../../cli.ts"), "check", "--format", "json"], {
        cwd,
        encoding: "utf8",
        maxBuffer: 1 << 28,
        env: { ...process.env, CHAPERONE_IGNORE_PIN: "1", CHAPERONE_NO_UPDATE_CHECK: "1" },
      });

    const failing = cli("--import", pathToFileURL(join(cwd, "crash.mjs")).href);
    assert.strictEqual(failing.status, 2, failing.stderr);
    assert.ok(failing.stderr.includes("A thread of the check failed: simulated crash"), failing.stderr);
    assert.deepStrictEqual(JSON.parse(failing.stdout), {
      success: false,
      error: "internal-error",
      exitCode: 2,
      message: "A thread of the check failed: simulated crash",
    });

    const working = cli();
    assert.strictEqual(working.status, 1, working.stderr);
    // f7 may fetch
    assert.strictEqual(JSON.parse(working.stdout).results.length, FILES_A_THREAD - 1);
  });
});
