import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { makeCrowd, RULES } from "../../testing/crowd.ts";
import { cleanupProjects, makeProject, writeFiles } from "../../testing/fixtures.ts";
import type { CustomRule } from "../types.ts";
import { type AllRulesResult, runAllRules } from "../rules/index.ts";
import { createRuleContext } from "../rules/utils/rule-context.ts";
import { maker, memoryFolder, openMemory, stampOf } from "./memory.ts";
import { worksInParts } from "./parts.ts";

afterEach(cleanupProjects);

/** Longer than a disk takes to tell two changes apart: a file that changed just now is never remembered. */
const SETTLED = 80;

const ONE_BY_ONE = RULES.filter(worksInParts);
const cacheOf = (cwd: string): string => join(cwd, "cache");
const cacheFile = (cwd: string): string => join(cacheOf(cwd), readdirSync(cacheOf(cwd))[0]!);

interface Options {
  rules?: readonly CustomRule[];
  remember?: boolean;
  threads?: number;
  changedFiles?: ReadonlySet<string>;
  exclude?: string[];
}

/** A check, and the files whose content it asked for. */
async function check(cwd: string, { rules = RULES, remember = true, threads = 1, changedFiles, exclude = [] }: Options = {}) {
  const context = createRuleContext(cwd, ["cache/**", ...exclude], { changedFiles });
  const { index } = context;
  const looked = new Set<string>();
  const memory = remember ? openMemory({ folder: cacheOf(cwd), index }) : undefined;
  const watching = {
    ...index,
    read: (path: string) => (looked.add(path), index.read(path)),
    readAhead: (paths: readonly string[]) => (paths.forEach((path) => looked.add(path)), index.readAhead(paths)),
  };
  const config = { version: "1.0.0", rules: { custom: [...rules] } };
  const result = await runAllRules(config, { cwd, include: [], exclude: [], context: { ...context, index: watching }, memory, threads });
  return { result, looked: [...looked].sort(), unreadable: index.unreadable() };
}

const fresh = async (cwd: string, options: Options = {}): Promise<AllRulesResult> => (await check(cwd, { ...options, remember: false })).result;

/** A project that was checked once, with all its files settled. */
async function checkedProject(files?: Record<string, string>, options?: Options): Promise<string> {
  const cwd = files ? makeProject(files) : makeCrowd();
  await wait(SETTLED);
  await check(cwd, options);
  return cwd;
}

describe("a check that remembers the last one", () => {
  test("looks at no file when nothing changed, and says the same", async () => {
    const cwd = await checkedProject();
    const kept = statSync(cacheFile(cwd)).ino;
    // A string that is there too often is looked up, to say on which line it is
    const rules = RULES.filter((rule) => rule.type !== "no-repeats" || rule.of !== "strings");
    const again = await check(cwd, { rules });
    assert.deepStrictEqual(again.looked, []);
    assert.deepStrictEqual(again.result, await fresh(cwd, { rules }));

    assert.deepStrictEqual((await check(cwd)).result, await fresh(cwd));
    assert.deepStrictEqual((await check(cwd, { threads: 3 })).result, await fresh(cwd));
    // And writes nothing
    assert.strictEqual(statSync(cacheFile(cwd)).ino, kept);
  });

  test("looks again at a file that was edited, and only at that one", async () => {
    const rules = ONE_BY_ONE.filter((rule) => rule.type !== "no-repeats");
    const cwd = await checkedProject(undefined, { rules });
    writeFiles(cwd, { "src/f1.ts": "// Hello\nexport const a = 1;\n" });
    const { result, looked } = await check(cwd, { rules });
    assert.deepStrictEqual(looked, ["src/f1.ts"]);
    assert.deepStrictEqual(result, await fresh(cwd, { rules }));
    assert.ok(result.byRule["no-comments"]!.results.some(({ file, line }) => file === "src/f1.ts" && line === 1));
    assert.ok(!result.byRule["no-fetch"]!.results.some(({ file }) => file === "src/f1.ts"));

    await wait(SETTLED);
    await check(cwd, { rules });
    assert.deepStrictEqual((await check(cwd, { rules })).looked, []);
  });

  test("sees that a file is there now, also one that no rule looks at", async () => {
    const options = { rules: RULES.filter((rule) => rule.id === "needs-test"), exclude: ["**/*.test.ts"] };
    const cwd = await checkedProject({ "src/a.ts": "1;\n", "src/b.ts": "1;\n", "src/b.test.ts": "1;\n" }, options);
    assert.deepStrictEqual((await check(cwd, options)).result.results.map(({ file }) => file), ["src/a.ts"]);
    renameSync(join(cwd, "src/b.test.ts"), join(cwd, "src/a.test.ts"));
    assert.deepStrictEqual((await check(cwd, options)).result.results.map(({ file }) => file), ["src/b.ts"]);
  });

  test("sees an edit that keeps the size and the time of the file", async () => {
    const rule: CustomRule = { type: "only-in", id: "no-fetch", severity: "error", files: "**/*.ts", code: "fetch\\(", message: "No fetch" };
    const cwd = await checkedProject({ "a.ts": "search(1);\n" }, { rules: [rule] });
    const reference = join(cwd, "reference");
    assert.strictEqual(spawnSync("cp", ["-p", join(cwd, "a.ts"), reference]).status, 0);
    writeFiles(cwd, { "a.ts": "fetch( 1);\n" });
    assert.strictEqual(spawnSync("touch", ["-r", reference, join(cwd, "a.ts")]).status, 0);
    assert.strictEqual((await check(cwd, { rules: [rule] })).result.results.length, 1);
  });

  test("never trusts a file that changed right before the check", () => {
    const path = join(makeProject({ "a.ts": "fetch(1);\n" }), "a.ts");
    const { ctimeMs } = statSync(path);
    assert.strictEqual(stampOf(path, ctimeMs + 10), null);
    assert.notStrictEqual(stampOf(path, ctimeMs + 2100), null);
    // A clock that was set back
    assert.strictEqual(stampOf(path, ctimeMs - 60_000), null);
    assert.strictEqual(stampOf(join(path, "not-there"), ctimeMs), null);
  });

  test("after any edits, says what a check of everything says", async () => {
    const cwd = await checkedProject();
    const at = (path: string): string => join(cwd, path);
    const steps: [string, () => void][] = [
      ["a new file", () => writeFiles(cwd, { "src/ui/New.tsx": 'import { load1 } from "../f1.ts";\nexport const New = () => <p className="flex gap-2">{fetch("two words 1")}</p>;\n' })],
      ["a test that was missing", () => writeFiles(cwd, { "src/f2.test.ts": "load2(1);\n" })],
      ["a deleted file", () => rmSync(at("src/f9.ts"))],
      ["a deleted test", () => rmSync(at("src/f2.test.ts"))],
      ["a renamed file", () => renameSync(at("src/f3.ts"), at("src/a3.ts"))],
      ["a file in another folder", () => renameSync(at("src/ui/View0.tsx"), at("src/pages/View0.tsx"))],
      ["the first of the copies", () => writeFiles(cwd, { "src/f0.ts": readFileSync(at("src/f0.ts"), "utf8").replace("c * c", "c + c") })],
      ["another copy, before the others", () => writeFiles(cwd, { "src/a.ts": readFileSync(at("src/f18.ts"), "utf8") })],
      ["a changed import", () => writeFiles(cwd, { "src/ui/View3.tsx": 'import type { a } from "./View6.tsx";\nexport const View3 = () => null;\n' })],
      ["an empty file", () => writeFiles(cwd, { "src/f5.ts": "" })],
      ["a file that lost its only string", () => writeFiles(cwd, { "src/f6.ts": "export const x = 1;\n" })],
    ];
    for (const [name, edit] of steps) {
      edit();
      assert.deepStrictEqual((await check(cwd)).result, await fresh(cwd), name);
      await wait(SETTLED);
      assert.deepStrictEqual((await check(cwd)).result, await fresh(cwd), `${name}, once more`);
    }
  });

  test("other excludes and other rules see what they should", async () => {
    const cwd = await checkedProject();
    const exclude = ["src/ui/**"];
    assert.deepStrictEqual((await check(cwd, { exclude })).result, await fresh(cwd, { exclude }));
    assert.deepStrictEqual((await check(cwd)).result, await fresh(cwd));
  });

  test("a rule that changed looks at every file again, and the others don't", async () => {
    const [first, ...others] = ONE_BY_ONE.filter((rule) => rule.type !== "no-repeats");
    const cwd = await checkedProject({ "a.ts": "fetch(1);\n", "src/b.ts": "fetch(1);\n", "c.css": "" }, { rules: [first!, ...others] });
    assert.deepStrictEqual((await check(cwd, { rules: [first!, ...others] })).looked, []);
    const changed = { ...first!, files: "**/*.ts" };
    const { result, looked } = await check(cwd, { rules: [changed, ...others] });
    assert.deepStrictEqual(looked, ["a.ts", "src/b.ts"]);
    assert.deepStrictEqual(result.byRule["no-fetch"]!.results.map(({ file }) => file), ["a.ts", "src/b.ts"]);
  });

  test("with --since, uses what is remembered and leaves it as it is", async () => {
    const cwd = await checkedProject();
    const kept = readFileSync(cacheFile(cwd));
    writeFiles(cwd, { "src/f1.ts": "fetch(1); // Note\n" });
    const changedFiles = new Set(["src/f1.ts", "src/f12.ts", "src/ui/View6.tsx"]);
    const { result } = await check(cwd, { changedFiles });
    assert.ok(result.results.length > 0);
    assert.deepStrictEqual(result, await fresh(cwd, { changedFiles }));
    assert.ok(readFileSync(cacheFile(cwd)).equals(kept));
    assert.deepStrictEqual((await check(cwd)).result, await fresh(cwd));
  });

  test("a file that can't be read is told every time", async (t) => {
    const cwd = makeCrowd();
    chmodSync(join(cwd, "src/f3.ts"), 0o000);
    await wait(SETTLED);
    const { unreadable, result } = await check(cwd);
    if (unreadable.length === 0) return t.skip("every file can be read here");
    const again = await check(cwd);
    assert.deepStrictEqual(again.unreadable, ["src/f3.ts"]);
    assert.deepStrictEqual(again.result, result);
  });
});

describe("what is kept", () => {
  test("is never used by another Chaperone", async () => {
    const rules = [ONE_BY_ONE[0]!];
    const cwd = await checkedProject({ "src/a.ts": "fetch(1);\n" }, { rules });
    assert.deepStrictEqual((await check(cwd, { rules })).looked, []);
    const [by, ...rest] = readFileSync(cacheFile(cwd), "latin1").split(" ");
    writeFileSync(cacheFile(cwd), ["0".repeat(by!.length), ...rest].join(" "), "latin1");
    assert.deepStrictEqual((await check(cwd, { rules })).looked, ["src/a.ts"]);
  });

  test("names the code that made it", () => {
    const code = makeProject({ "cli.js": "1;\n", "check/rule.js": "1;\n" });
    const before = maker(code);
    assert.strictEqual(maker(code), before);
    writeFiles(code, { "check/rule.js": "12;\n" });
    const edited = maker(code);
    assert.notStrictEqual(edited, before);
    writeFiles(code, { "check/new.js": "" });
    assert.notStrictEqual(maker(code), edited);
  });

  test("is ignored when it is damaged, wherever that is", async () => {
    const cwd = await checkedProject();
    const expected = await fresh(cwd);
    const kept = readFileSync(cacheFile(cwd));
    const text = kept.indexOf("\n") + 1;
    const lists = text + Number(kept.toString("latin1", 0, text).split(" ")[1]);
    assert.ok(lists < kept.length);
    const flipped = (at: number): Buffer => {
      const damaged = Buffer.from(kept);
      damaged[at]! ^= 1;
      return damaged;
    };
    const damages = [
      Buffer.alloc(0),
      Buffer.from("\n"),
      Buffer.from("not a cache"),
      kept.subarray(0, 30),
      kept.subarray(0, text),
      kept.subarray(0, text + 100),
      kept.subarray(0, lists),
      kept.subarray(0, kept.length - 1),
      ...[0, 41, 43, text - 2, text - 1, text, text + 20, (text + lists) >> 1, lists - 1, lists, (lists + kept.length) >> 1, kept.length - 1].map(flipped),
    ];
    for (const [place, damaged] of damages.entries()) {
      writeFileSync(cacheFile(cwd), damaged);
      assert.deepStrictEqual((await check(cwd)).result, expected, `damage ${place}`);
    }
    // And it is whole again after that
    assert.deepStrictEqual((await check(cwd, { rules: [RULES[0]!] })).looked, []);
  });

  test("a folder that can't be written to is no problem", async () => {
    const cwd = makeCrowd();
    writeFiles(cwd, { cache: "a file\n" });
    assert.deepStrictEqual((await check(cwd)).result, await fresh(cwd));
  });

  test("goes in the nearest node_modules, and not above the repository", () => {
    const cwd = makeProject({ "node_modules/x": "", "apps/web/a.ts": "", "other/.git/HEAD": "", "other/a.ts": "" });
    const folder = join(cwd, "node_modules", ".cache", "chaperone");
    assert.strictEqual(memoryFolder(cwd), folder);
    assert.strictEqual(memoryFolder(join(cwd, "apps/web")), folder);
    assert.strictEqual(memoryFolder(join(cwd, "other")), null);
  });
});

describe("chaperone check", () => {
  test("remembers, but not with --no-cache, not on CI, and not without node_modules", () => {
    const config = { version: "1.0.0", rules: { custom: [RULES[0]] } };
    const cwd = makeProject({ ".chaperone.json": JSON.stringify(config), "src/a.ts": "fetch(1);\n", ".git/HEAD": "" });
    const cli = (env: Record<string, string> = {}, ...flags: string[]) => {
      const { CI: _, ...rest } = process.env;
      const run = spawnSync(process.execPath, [join(import.meta.dirname, "../../cli.ts"), "check", "--format", "json", ...flags], {
        cwd,
        encoding: "utf8",
        env: { ...rest, CHAPERONE_IGNORE_PIN: "1", CHAPERONE_NO_UPDATE_CHECK: "1", ...env },
      });
      assert.strictEqual(run.status, 1, run.stderr);
      assert.strictEqual(JSON.parse(run.stdout).results.length, 1);
    };
    const cache = join(cwd, "node_modules/.cache");
    cli();
    assert.ok(!existsSync(join(cwd, "node_modules")));
    mkdirSync(join(cwd, "node_modules"));
    cli({}, "--no-cache");
    cli({ CI: "true" });
    assert.ok(!existsSync(cache));
    cli();
    assert.strictEqual(readdirSync(join(cache, "chaperone")).length, 1);
    cli();
  });
});
