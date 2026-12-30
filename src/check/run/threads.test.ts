import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, test } from "node:test";
import { makeCrowd, RULES } from "../../testing/crowd.ts";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import type { ChaperoneConfig, CustomRule } from "../types.ts";
import { runAllRules } from "../rules/index.ts";
import { together, type Work } from "./parts.ts";
import { FILES_A_THREAD, startWorker } from "./threads.ts";
import type { RuleRunnerOptions } from "../rules/types.ts";
import { createRuleContext } from "../rules/utils/rule-context.ts";

afterEach(cleanupProjects);

/** Keeps the main thread waiting, so that the other threads take all the parts. Alone, it would be done before they start. */
const WAIT: CustomRule = { type: "command", id: "wait", severity: "error", command: process.execPath, args: ["-e", "setTimeout(() => {}, 400)"] };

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
  const work: Work = { cwd: import.meta.dirname, include: [], exclude: [], parts: [], next: new SharedArrayBuffer(4) };
  const worker = (code: string) => startWorker(work, new URL(`data:text/javascript,${encodeURIComponent(code)}`));

  test("fails the check with its message", async () => {
    await assert.rejects(worker('throw new Error("out of luck")').done, /^Error: A thread of the check failed: out of luck$/);
  });

  test("fails the check when it ends without results", async () => {
    await assert.rejects(worker("process.exit(3)").done, /^Error: A thread of the check ended without its results \(exit code 3\)$/);
  });

  test("a rule that crashes in one part gives that error, and no half of its results", () => {
    const result = { ruleId: "x", results: [{ file: ".chaperone.json", rule: "x", message: "Rule crashed: boom", severity: "error" as const, source: "custom" as const }], crashed: true as const };
    const found = { kind: "results" as const, results: [{ ...result.results[0]!, file: "src/a.ts" }] };
    assert.deepStrictEqual(together([found, { kind: "failed", result }, found]), { kind: "failed", result });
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
