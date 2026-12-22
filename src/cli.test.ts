import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assertMatchObject } from "./testing/assert.ts";
import { cleanupProjects, makeProject, writeFiles } from "./testing/fixtures.ts";

const CLI = join(import.meta.dirname, "cli.ts");

afterEach(cleanupProjects);

interface CliRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * Run this checkout's CLI. No CHAPERONE_* variable leaks in, and the machine config file is an
 * empty directory's, so a legacy machine default cannot add a note to stderr.
 */
function runCli(args: string[], cwd: string, env: Record<string, string> = {}): CliRun {
  // Colour settings don't leak in either (and Node warns on stderr when both are set).
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("CHAPERONE_") && key !== "NO_COLOR" && key !== "FORCE_COLOR")
  );
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    // The large-report test prints about 1.5 MB, over spawnSync's 1 MiB default.
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...inherited,
      XDG_CONFIG_HOME: makeProject(),
      CHAPERONE_NO_UPDATE_CHECK: "1",
      ...env,
    },
  });
  // A run that did not exit on its own (a signal, a spawn error, a full buffer) is never an exit code.
  if (result.status === null) {
    throw new Error(`the CLI did not exit: signal ${result.signal ?? "none"}, ${result.error?.message ?? "no error"}\n${result.stderr}`);
  }
  return {
    exitCode: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

/** A project with these rules in .chaperone.json. */
function projectWithRules(rules: unknown[], files: Record<string, string> = {}): string {
  return makeProject({
    ".chaperone.json": JSON.stringify({ version: "1.0.0", rules: { custom: rules } }),
    ...files,
  });
}

const NO_TODO = {
  type: "only-in",
  id: "no-todo",
  severity: "error",
  files: "src/**/*.ts",
  code: "TODO", in: "file",
  message: "No TODOs",
};

const NO_FIXME_WARNING = { ...NO_TODO, id: "no-fixme", severity: "warning", code: "FIXME", in: "file", message: "No FIXMEs" };

describe("chaperone check exit codes", () => {
  test("exits 0 when everything passes", () => {
    const cwd = projectWithRules([NO_TODO], { "src/a.ts": "export const a = 1;\n" });
    assert.strictEqual(runCli(["check"], cwd).exitCode, 0);
  });

  test("exits 1 when the check finds errors", () => {
    const cwd = projectWithRules([NO_TODO], { "src/a.ts": "// TODO\n" });
    assert.strictEqual(runCli(["check"], cwd).exitCode, 1);
  });

  test("prints all of a large report to a pipe before it exits", () => {
    // Node writes to a pipe asynchronously on macOS: exiting before stdout drains would cut the
    // report off at 64 KB.
    const files = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`src/f${index}.ts`, "// TODO\n".repeat(5)]));
    const run = runCli(["check", "--format", "json"], projectWithRules([NO_TODO], files));
    assert.strictEqual(run.exitCode, 1);
    assert.ok(run.stdout.length > 200_000);
    assert.strictEqual(JSON.parse(run.stdout).results.length, 1500);
  });

  test("exits 2 on an invalid configuration and reports every problem", () => {
    const cwd = projectWithRules([
      { ...NO_TODO, severity: "eror" },
      { id: "old", type: "relationship", severity: "error" },
    ]);
    const run = runCli(["check"], cwd);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes('did you mean "error"'));
    assert.ok(run.stderr.includes("removed in chaperone 0.5.0"));
    assert.strictEqual(run.stdout, "");
  });

  test("exits 2 on unknown options, bad formats and unknown commands", () => {
    const cwd = projectWithRules([NO_TODO]);
    assert.strictEqual(runCli(["check", "--bogus"], cwd).exitCode, 2);
    assert.strictEqual(runCli(["check", "--format", "xml"], cwd).exitCode, 2);
    assert.strictEqual(runCli(["check", "--format"], cwd).exitCode, 2);
    assert.strictEqual(runCli(["frobnicate"], cwd).exitCode, 2);
  });

  test("exits 2, not 1, when a command crashes", () => {
    const cwd = projectWithRules([NO_TODO], {
      // Make the commands module throw while it loads, as an unexpected crash would.
      "crash.mjs":
        'import { registerHooks } from "node:module";\n' +
        'registerHooks({ load(url, context, nextLoad) { if (/src\\/main\\.ts$/.test(url)) throw new Error("simulated crash"); return nextLoad(url, context); } });\n',
    });
    const result = spawnSync(process.execPath, ["--import", pathToFileURL(join(cwd, "crash.mjs")).href, CLI, "check"], {
      cwd,
      encoding: "utf8",
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CHAPERONE_"))),
        XDG_CONFIG_HOME: makeProject(),
        CHAPERONE_NO_UPDATE_CHECK: "1",
      },
    });
    assert.strictEqual(result.status, 2);
    assert.ok(result.stderr.includes("chaperone: Error: simulated crash"));
  });
});

describe("chaperone check --fix", () => {
  test("was removed: it exits 2 and says what to run, instead of fixing nothing", () => {
    const cwd = projectWithRules([NO_TODO], { "src/a.ts": "export const a = 1;\n" });
    const run = runCli(["check", "--fix"], cwd);
    assert.strictEqual(run.exitCode, 2);
    assert.strictEqual(run.stdout, "");
    assert.ok(run.stderr.includes("--fix was removed in 0.15.0"));
    assert.ok(run.stderr.includes("eslint --fix . && prettier --write ."));

    const json = runCli(["check", "--fix", "--format", "json"], cwd);
    assert.strictEqual(json.exitCode, 2);
    assertMatchObject(JSON.parse(json.stdout), { success: false, error: "usage", exitCode: 2 });
  });
});

describe("a baseline from before 0.15.0", () => {
  test("still loads; baseline removes the entries of the tools Chaperone no longer runs, and keeps the rest", () => {
    const cwd = projectWithRules([NO_TODO], { "src/a.ts": "// TODO one\n" });
    assert.strictEqual(runCli(["baseline"], cwd).exitCode, 0);
    const file = join(cwd, ".chaperone-baseline.json");
    const baseline = JSON.parse(readFileSync(file, "utf-8"));
    const kept = [...baseline.entries];
    baseline.entries.push({ rule: "prettier/format", file: "src/a.ts", fingerprint: "0123456789abcdef", message: "Not formatted" });
    writeFiles(cwd, { ".chaperone-baseline.json": JSON.stringify(baseline) });

    const checked = runCli(["check"], cwd);
    assert.strictEqual(checked.exitCode, 0);
    assert.ok(checked.stdout.includes("1 entry is from TypeScript, ESLint or Prettier, which Chaperone no longer runs"));

    const shrunk = runCli(["baseline"], cwd);
    assert.strictEqual(shrunk.exitCode, 0);
    assert.ok(shrunk.stdout.includes("Removed 1 entry from TypeScript, ESLint or Prettier"));
    assert.deepStrictEqual(JSON.parse(readFileSync(file, "utf-8")).entries, kept);
  });
});

describe("chaperone check machine output", () => {
  test("--format json prints nothing but parseable JSON on stdout", () => {
    const cwd = projectWithRules([NO_TODO], { "src/a.ts": "// TODO\n" });
    const run = runCli(["check", "--format", "json"], cwd);
    assert.strictEqual(run.stdout.startsWith("{"), true);
    const parsed = JSON.parse(run.stdout);
    assert.strictEqual(parsed.success, false);
    assert.strictEqual(parsed.summary.totalErrors, 1);
  });

  test("--format json reports configuration errors as JSON too", () => {
    const cwd = projectWithRules([{ ...NO_TODO, files: undefined }]);
    const run = runCli(["check", "--format", "json"], cwd);
    assert.strictEqual(run.exitCode, 2);
    const parsed = JSON.parse(run.stdout);
    assert.strictEqual(parsed.error, "invalid-config");
    assert.strictEqual(parsed.diagnostics[0].message, 'missing required field "files"');
  });

  test("no ANSI escape codes when stdout is not a terminal", () => {
    const cwd = projectWithRules([NO_TODO], { "src/a.ts": "// TODO\n" });
    for (const format of ["text", "json", "ai"]) {
      const run = runCli(["check", "--format", format], cwd);
      assert.ok(!run.stdout.includes("\x1b"));
    }
  });

  test("FORCE_COLOR colours text output", () => {
    const cwd = projectWithRules([NO_TODO], { "src/a.ts": "// TODO\n" });
    assert.ok(runCli(["check"], cwd, { FORCE_COLOR: "1" }).stdout.includes("\x1b["));
  });

  test("--quiet lists only errors in every format", () => {
    const cwd = projectWithRules([NO_TODO, NO_FIXME_WARNING], { "src/a.ts": "// TODO\n// FIXME\n" });

    const json = JSON.parse(runCli(["check", "--format", "json", "--quiet"], cwd).stdout);
    assert.deepStrictEqual(json.results.map((result: { rule: string }) => result.rule), ["only-in/no-todo"]);
    assert.strictEqual(json.summary.totalWarnings, 1);

    const ai = runCli(["check", "--format", "ai", "--quiet"], cwd).stdout;
    assert.ok(ai.includes("only-in/no-todo"));
    assert.ok(!ai.includes("only-in/no-fixme"));

    const text = runCli(["check", "--quiet"], cwd).stdout;
    assert.ok(text.includes("only-in/no-todo"));
    assert.ok(!text.includes("only-in/no-fixme"));
  });
});

describe("chaperone check visibility", () => {
  test("a rule whose glob matches nothing is reported, and PASSED says so", () => {
    const cwd = projectWithRules([{ ...NO_TODO, id: "vue-only", files: "src/**/*.vue" }], {
      "src/a.ts": "export const a = 1;\n",
    });

    const json = JSON.parse(runCli(["check", "--format", "json"], cwd).stdout);
    assert.strictEqual(json.status, "passed-with-gaps");
    assert.strictEqual(json.rules.length, 1);
    assertMatchObject(json.rules[0], { id: "vue-only", status: "no-files", filesChecked: 0 });

    const text = runCli(["check"], cwd).stdout;
    assert.ok(text.includes("PASSED, but not everything was checked"));
    assert.ok(text.includes('"files" glob "src/**/*.vue" matched no files'));

    const ai = runCli(["check", "--format", "ai"], cwd).stdout;
    assert.ok(ai.includes('Rule "vue-only" (only-in): "files" glob "src/**/*.vue" matched no files'));
  });
});

describe("chaperone init", () => {
  test("records the tools it found, and leaves out the newer ones it did not", () => {
    const cwd = makeProject({ "biome.json": "{}", "src/a.ts": "export const a = 1;\n" });
    const run = runCli(["init", "--yes"], cwd);
    assert.strictEqual(run.exitCode, 0);
    assert.ok(run.stdout.includes("✓ Biome (biome.json)"));
    assert.ok(!run.stdout.includes("not found"));
    const { project } = JSON.parse(readFileSync(join(cwd, ".chaperone.json"), "utf-8"));
    assert.deepStrictEqual(project, {
      typescript: { detected: false },
      eslint: { detected: false },
      prettier: { detected: false },
      biome: { detected: true, configPath: "biome.json" },
      packageManager: null,
    });
    assert.deepStrictEqual(JSON.parse(runCli(["check", "--format", "json"], cwd).stdout).diagnostics, []);
  });

  test("--yes adds the presets that fit, without the rules the linter has, and the first check passes", () => {
    const cwd = makeProject({
      "package.json": JSON.stringify({ bin: "dist/cli.js", files: ["dist"], engines: { node: ">=24" }, scripts: { prepack: "tsc" }, dependencies: { expo: "1" } }),
      ".oxlintrc.json": '{ "rules": { "no-console": "error" } }',
      "src/cli.ts": "console.log(1);\n",
      "src/token.ts": "export const token = process.env.TOKEN;\n",
    });
    const run = runCli(["init", "--yes"], cwd);
    assert.strictEqual(run.exitCode, 0);
    assert.match(run.stdout, /Why: package\.json has a "bin", and src\/cli\.ts runs it/);
    const config = JSON.parse(readFileSync(join(cwd, ".chaperone.json"), "utf-8"));
    assert.deepStrictEqual(config.extends, [
      { preset: "chaperone/cli", settings: { entry: ["src/cli.ts"], readsEnvIn: ["src/token.ts"] } },
      "chaperone/npm-package",
      "chaperone/react-native-expo",
    ]);
    assert.deepStrictEqual(config.rules, { custom: [{ id: "preset/no-console-log", disabled: true }] });

    const check = runCli(["check", "--format", "json"], cwd);
    assert.strictEqual(check.exitCode, 0);
    assert.deepStrictEqual(JSON.parse(check.stdout).diagnostics, []);
  });

  test("writes a config that loads without warnings, and a check that says it has no rules yet", () => {
    const cwd = makeProject({ "tsconfig.json": "{}", "src/a.ts": "export const a = 1;\n" });
    assert.strictEqual(runCli(["init", "--yes"], cwd).exitCode, 0);
    assert.strictEqual(JSON.parse(readFileSync(join(cwd, ".chaperone.json"), "utf-8")).chaperoneVersion, undefined);

    const json = JSON.parse(runCli(["check", "--format", "json"], cwd).stdout);
    assert.deepStrictEqual(json.diagnostics, []);
    assert.deepStrictEqual(json.gaps, ["no rules ran, so nothing was checked"]);
    assert.strictEqual(runCli(["init", "--yes"], cwd).exitCode, 2);
  });
});

describe("chaperone analyze", () => {
  test("was removed: it exits 2 and points to the README", () => {
    const cwd = projectWithRules([NO_TODO], {
      ".chaperone.json": JSON.stringify({
        version: "1.0.0",
        aiInstructions: { autoDetect: true, files: ["CLAUDE.md"], extractRules: true },
        rules: { custom: [{ ...NO_TODO, source: "CLAUDE.md", originalText: "No TODOs." }] },
      }),
    });
    const result = runCli(["analyze", "--dry-run"], cwd);
    assert.strictEqual(result.exitCode, 2);
    assert.match(result.stderr, /chaperone analyze was removed in 0\.14\.0/);
    assert.match(result.stderr, /README lists every rule type/);
  });

  test("its config fields still load, without diagnostics", () => {
    const cwd = projectWithRules([], {
      ".chaperone.json": JSON.stringify({
        version: "1.0.0",
        aiInstructions: { autoDetect: true, files: ["CLAUDE.md"], extractRules: true },
        rules: { custom: [{ ...NO_TODO, source: "CLAUDE.md", originalText: "No TODOs." }] },
      }),
    });
    const result = runCli(["check", "--format", "json"], cwd);
    assert.strictEqual(result.exitCode, 0);
    assert.deepStrictEqual(JSON.parse(result.stdout).diagnostics, []);
  });
});

describe("chaperone check --since", () => {
  const git = (cwd: string, ...args: string[]) =>
    spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd });

  test("limits custom rules to files changed since the ref", () => {
    const cwd = projectWithRules([NO_TODO], { "src/old.ts": "// TODO old\n", "src/edited.ts": "export {};\n" });
    git(cwd, "init", "-q");
    git(cwd, "add", ".");
    git(cwd, "commit", "-q", "-m", "init");
    writeFileSync(join(cwd, "src/edited.ts"), "// TODO edited\n");
    writeFileSync(join(cwd, "src/new.ts"), "// TODO new\n");

    const full = JSON.parse(runCli(["check", "--format", "json"], cwd).stdout);
    assert.strictEqual(full.summary.totalErrors, 3);

    const run = runCli(["check", "--format", "json", "--since", "HEAD"], cwd);
    const json = JSON.parse(run.stdout);
    assert.deepStrictEqual(json.results.map((result: { file: string }) => result.file).sort(), [
      "src/edited.ts",
      "src/new.ts",
    ]);
    assert.deepStrictEqual(json.since, { ref: "HEAD", changedFiles: 2 });
    assert.ok(json.gaps.includes("custom rules only checked the 2 file(s) changed since HEAD"));
    assert.strictEqual(run.exitCode, 1);
  });

  test("exits 2 for an unknown ref or outside a git repository", () => {
    const cwd = projectWithRules([NO_TODO]);
    assert.ok(runCli(["check", "--since", "HEAD"], cwd).stderr.includes("not inside one"));
    git(cwd, "init", "-q");
    const run = runCli(["check", "--since", "no-such-ref"], cwd);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes('unknown git ref "no-such-ref"'));
  });
});

describe("chaperone check --cwd", () => {
  test("exits 2 when the directory does not exist", () => {
    const run = runCli(["check", "--cwd", "/definitely/not/here", "--format", "json"], makeProject());
    assert.strictEqual(run.exitCode, 2);
    assert.ok(JSON.parse(run.stdout).message.includes("directory not found"));
  });
});

describe("chaperone baseline", () => {
  const BASELINE = ".chaperone-baseline.json";
  const readBaseline = (cwd: string) =>
    JSON.parse(readFileSync(join(cwd, BASELINE), "utf-8")) as { entries: Array<{ file: string }> };

  /** Two existing violations, with the baseline written */
  function legacyProject(): string {
    const cwd = projectWithRules([NO_TODO], {
      "src/a.ts": "export const a = 1; // TODO legacy a\n",
      "src/b.ts": "// TODO legacy b\nexport const b = 2;\n",
    });
    const run = runCli(["baseline"], cwd);
    assert.strictEqual(run.exitCode, 0);
    assert.ok(run.stdout.includes(`Created ${BASELINE}: 2 entries (2 violations).`));
    // A new baseline lists every entry it records
    assert.ok(run.stdout.includes("  + only-in/no-todo  src/a.ts  No TODOs\n  + only-in/no-todo  src/b.ts  No TODOs"));
    return cwd;
  }

  test("check passes over the baselined violations", () => {
    const cwd = legacyProject();
    const run = runCli(["check"], cwd);
    assert.strictEqual(run.exitCode, 0);
    assert.ok(run.stdout.includes("Baselined: 2 (2 errors), not counted"));
  });

  test("a new violation fails the check, which names only the new one", () => {
    const cwd = legacyProject();
    writeFileSync(join(cwd, "src/c.ts"), "// TODO new\n");

    const run = runCli(["check"], cwd);
    assert.strictEqual(run.exitCode, 1);
    assert.ok(run.stdout.includes("src/c.ts:1"));
    assert.ok(!run.stdout.includes("src/a.ts:1"));
    assert.ok(!run.stdout.includes("src/b.ts:1"));

    const json = JSON.parse(runCli(["check", "--format", "json"], cwd).stdout);
    assert.deepStrictEqual(json.results.map((result: { file: string }) => result.file), ["src/c.ts"]);
    assert.strictEqual(json.summary.totalErrors, 1);
    assert.strictEqual(json.baseline.baselined.errors, 2);
    assert.deepStrictEqual(json.baseline.baselined.results.map((result: { file: string }) => result.file).sort(), [
      "src/a.ts",
      "src/b.ts",
    ]);

    const ai = runCli(["check", "--format", "ai"], cwd).stdout;
    assert.ok(ai.includes("**src/c.ts:1:4**"));
    assert.ok(!ai.includes("**src/a.ts"));
    assert.ok(ai.includes("**Baselined:** 2 (2 errors), not counted and not listed"));
  });

  test("fixing an old violation passes and reports the stale entry; baseline then shrinks the file", () => {
    const cwd = legacyProject();
    writeFileSync(join(cwd, "src/a.ts"), "export const a = 1;\n");

    const run = runCli(["check"], cwd);
    assert.strictEqual(run.exitCode, 0);
    assert.ok(run.stdout.includes("1 stale entry no longer occurs"));
    assert.ok(run.stdout.includes("only-in/no-todo  src/a.ts  No TODOs"));
    const json = JSON.parse(runCli(["check", "--format", "json"], cwd).stdout);
    assert.deepStrictEqual(json.baseline.stale.map((entry: { file: string }) => entry.file), ["src/a.ts"]);
    assert.ok(runCli(["check", "--format", "ai"], cwd).stdout.includes("1 stale entry no longer occurs"));

    const shrink = runCli(["baseline"], cwd);
    assert.strictEqual(shrink.exitCode, 0);
    assert.ok(shrink.stdout.includes("Removed 1 entry that no longer occurs:\n  - only-in/no-todo  src/a.ts  No TODOs"));
    assert.deepStrictEqual(readBaseline(cwd).entries.map((entry) => entry.file), ["src/b.ts"]);
    assert.ok(!runCli(["check"], cwd).stdout.includes("stale"));
  });

  test("growing the baseline is refused unless --allow-growth, which prints what it added", () => {
    const cwd = legacyProject();
    writeFileSync(join(cwd, "src/c.ts"), "// TODO new\n");

    const refused = runCli(["baseline"], cwd);
    assert.strictEqual(refused.exitCode, 1);
    assert.ok(refused.stdout.includes("Not added: 1 violation is not in the baseline, and the baseline only shrinks:"));
    assert.ok(refused.stdout.includes("! only-in/no-todo  src/c.ts  No TODOs"));
    assert.strictEqual(readBaseline(cwd).entries.length, 2);

    const grown = runCli(["baseline", "--allow-growth"], cwd);
    assert.strictEqual(grown.exitCode, 0);
    assert.ok(grown.stdout.includes("Added 1 entry (--allow-growth):\n  + only-in/no-todo  src/c.ts  No TODOs"));
    assert.strictEqual(readBaseline(cwd).entries.length, 3);
    assert.strictEqual(runCli(["check"], cwd).exitCode, 0);
  });

  test("deleting the committed baseline cannot grow it: baseline starts from HEAD", () => {
    const cwd = legacyProject();
    const git = (...args: string[]) =>
      spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd });
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "init");

    rmSync(join(cwd, BASELINE));
    writeFileSync(join(cwd, "src/c.ts"), "// TODO new\n");
    const run = runCli(["baseline"], cwd);
    assert.strictEqual(run.exitCode, 1);
    assert.ok(run.stdout.includes("missing from the working tree: starting from the one committed at HEAD"));
    assert.ok(run.stdout.includes("! only-in/no-todo  src/c.ts  No TODOs"));
    assert.deepStrictEqual(readBaseline(cwd).entries.map((entry) => entry.file), ["src/a.ts", "src/b.ts"]);
    assert.strictEqual(runCli(["check"], cwd).exitCode, 1);
  });

  describe("a rule that cannot check", () => {
    const META = { type: "package-json", id: "meta", severity: "error", fields: { description: true } };

    test("leaves the baseline alone: baseline exits 2, check keeps the entry as unverified", () => {
      const cwd = projectWithRules([META], { "package.json": '{ "name": "x" }\n' });
      assert.strictEqual(runCli(["baseline"], cwd).exitCode, 0);
      const before = readFileSync(join(cwd, BASELINE), "utf-8");

      writeFileSync(join(cwd, "package.json"), "{ not json");
      const run = runCli(["baseline"], cwd);
      assert.strictEqual(run.exitCode, 2);
      assert.ok(run.stderr.includes("package-json/meta could not check (package.json): Failed to parse package.json"));
      assert.strictEqual(readFileSync(join(cwd, BASELINE), "utf-8"), before);

      const check = runCli(["check", "--format", "json"], cwd);
      assert.strictEqual(check.exitCode, 1);
      const json = JSON.parse(check.stdout);
      assert.ok(json.results[0].message.includes("Failed to parse package.json"));
      assert.deepStrictEqual(json.baseline.stale, []);
      assert.deepStrictEqual(json.baseline.unverified.map((entry: { rule: string }) => entry.rule), ["package-json/meta"]);

      // Fixed again, the legacy violation is still baselined
      writeFileSync(join(cwd, "package.json"), '{ "name": "x" }\n');
      assert.strictEqual(runCli(["check"], cwd).exitCode, 0);
    });

    test("is never baselined: creating the baseline exits 2 and writes nothing", () => {
      const cwd = projectWithRules([META], { "package.json": "{ not json" });
      const run = runCli(["baseline"], cwd);
      assert.strictEqual(run.exitCode, 2);
      assert.strictEqual(existsSync(join(cwd, BASELINE)), false);
    });
  });

  describe("a command rule's result list", () => {
    // Stands in for `bb check placeable`: prints results.json, and exits 1 unless it lists nothing.
    const PLACEABLE = {
      type: "command",
      id: "placeable",
      severity: "error",
      command: process.execPath,
      args: [
        "-e",
        'const text = require("fs").readFileSync("results.json", "utf8"); process.stdout.write(text); ' +
          "let listed = 1; try { listed = JSON.parse(text).results.length; } catch {} process.exit(listed ? 1 : 0);",
      ],
      output: "results",
    };
    const result = (component: string, message = `${component} is not placeable`) => ({
      file: `src/components/${component}/${component}.sb.ts`,
      message,
      fingerprint: `placeable:${component}`,
    });
    const listing = (...results: unknown[]) => JSON.stringify({ results });

    test("baselining one result does not hide a second one", () => {
      const cwd = projectWithRules([PLACEABLE], { "results.json": listing(result("FanStack")) });
      const created = runCli(["baseline"], cwd);
      assert.strictEqual(created.exitCode, 0);
      assert.ok(created.stdout.includes("+ command/placeable  src/components/FanStack/FanStack.sb.ts  FanStack is not placeable"));
      assert.strictEqual(runCli(["check"], cwd).exitCode, 0);

      // Its message changed, but its fingerprint did not: still baselined. Hero is new.
      writeFileSync(join(cwd, "results.json"), listing(result("FanStack", "FanStack has no slot"), result("Hero")));
      const check = runCli(["check", "--format", "json"], cwd);
      assert.strictEqual(check.exitCode, 1);
      const json = JSON.parse(check.stdout);
      assert.deepStrictEqual(json.results.map((entry: { file: string }) => entry.file), ["src/components/Hero/Hero.sb.ts"]);
      assert.deepStrictEqual(json.baseline.baselined.results.map((entry: { file: string }) => entry.file), [
        "src/components/FanStack/FanStack.sb.ts",
      ]);

      // The baseline only shrinks: Hero is refused, not recorded
      const refused = runCli(["baseline"], cwd);
      assert.strictEqual(refused.exitCode, 1);
      assert.deepStrictEqual(readBaseline(cwd).entries.map((entry) => entry.file), ["src/components/FanStack/FanStack.sb.ts"]);

      // Fixing FanStack makes its entry stale, and baseline removes it
      writeFileSync(join(cwd, "results.json"), listing());
      const fixed = runCli(["check", "--format", "json"], cwd);
      assert.strictEqual(fixed.exitCode, 0);
      assert.deepStrictEqual(JSON.parse(fixed.stdout).baseline.stale.map((entry: { file: string }) => entry.file), [
        "src/components/FanStack/FanStack.sb.ts",
      ]);
      assert.strictEqual(runCli(["baseline"], cwd).exitCode, 0);
      assert.deepStrictEqual(readBaseline(cwd).entries, []);
    });

    test("without a fingerprint, two results in one file are two entries, matched by message and line", () => {
      const FILE = "src/components/FanStack/fan-stack.sb.ts";
      const unnamed = (message: string, line?: number) => ({ file: FILE, message, ...(line && { line }) });
      const cwd = projectWithRules([PLACEABLE], {
        [FILE]: 'export default {\n  name: "fan-stack",\n  slots: [],\n};\n',
        "results.json": listing(unnamed("FanStack is not placeable", 2)),
      });
      assert.strictEqual(runCli(["baseline"], cwd).exitCode, 0);

      // A second result in the same file is new; the first stays baselined
      writeFileSync(join(cwd, "results.json"), listing(unnamed("FanStack has no slots", 3), unnamed("FanStack is not placeable", 2)));
      let json = JSON.parse(runCli(["check", "--format", "json"], cwd).stdout);
      assert.deepStrictEqual(json.results.map((entry: { message: string }) => entry.message), ["FanStack has no slots"]);
      assert.deepStrictEqual(json.baseline.baselined.results.map((entry: { message: string }) => entry.message), ["FanStack is not placeable"]);

      // Both recorded: two entries in one file
      assert.strictEqual(runCli(["baseline", "--allow-growth"], cwd).exitCode, 0);
      assert.deepStrictEqual(readBaseline(cwd).entries.map((entry) => entry.file), [FILE, FILE]);
      assert.strictEqual(runCli(["check"], cwd).exitCode, 0);

      // Moving a result keeps it baselined while its line's text is the same; rewording one makes it new
      writeFileSync(join(cwd, FILE), '// moved\nexport default {\n  name: "fan-stack",\n  slots: [],\n};\n');
      writeFileSync(join(cwd, "results.json"), listing(unnamed("FanStack is not placeable", 3), unnamed("FanStack has no slot at all", 4)));
      json = JSON.parse(runCli(["check", "--format", "json"], cwd).stdout);
      assert.deepStrictEqual(json.results.map((entry: { message: string }) => entry.message), ["FanStack has no slot at all"]);
      assert.deepStrictEqual(json.baseline.stale.map((entry: { message: string }) => entry.message), ["FanStack has no slots"]);
    });

    test("a list the command cannot produce leaves its entries unverified", () => {
      const cwd = projectWithRules([PLACEABLE], { "results.json": listing(result("FanStack")) });
      assert.strictEqual(runCli(["baseline"], cwd).exitCode, 0);
      writeFileSync(join(cwd, "results.json"), "Error: cannot load the component map");
      const check = runCli(["check", "--format", "json"], cwd);
      assert.strictEqual(check.exitCode, 1);
      const json = JSON.parse(check.stdout);
      assert.ok(json.results[0].message.includes("Cannot read results"));
      assert.deepStrictEqual(json.baseline.stale, []);
      assert.deepStrictEqual(json.baseline.unverified.map((entry: { file: string }) => entry.file), ["src/components/FanStack/FanStack.sb.ts"]);
      assert.strictEqual(runCli(["baseline"], cwd).exitCode, 2);
    });
  });

  test("--no-baseline reports every violation", () => {
    const cwd = legacyProject();
    const run = runCli(["check", "--no-baseline"], cwd);
    assert.strictEqual(run.exitCode, 1);
    assert.ok(!run.stdout.includes("Baselined"));
  });

  describe("a count rule with a custom message, baselined by Chaperone 0.14.2", () => {
    const SHORT_FILES = {
      type: "files",
      id: "short-files",
      severity: "error",
      files: "src/**/*.ts",
      maxLines: 5,
      message: "Split this file",
    };
    // What chaperone-cli 0.14.2 wrote for this rule and an 8-line src/legacy.ts: no count in it
    const ENTRY_0_14_2 = { rule: "files/short-files", file: "src/legacy.ts", fingerprint: "77de199bac06d020", message: "Split this file" };
    const LEGACY = "export const a = 1;\nexport const b = 2;\n// 3\n// 4\n// 5\n// 6\n// 7\n// 8\n";

    test("check still passes and says so; baseline records the count, and then growth fails", () => {
      const cwd = projectWithRules([SHORT_FILES], {
        "src/legacy.ts": LEGACY,
        [BASELINE]: JSON.stringify({ version: 1, entries: [ENTRY_0_14_2] }),
      });

      const text = runCli(["check"], cwd);
      assert.strictEqual(text.exitCode, 0);
      assert.ok(
        text.stdout.includes(
          "1 entry was written by Chaperone 0.14.2 or older without its count, so it covers any count; run chaperone baseline to record it:\n" +
            "      files/short-files  src/legacy.ts  Split this file"
        ),
        text.stdout
      );
      const json = JSON.parse(runCli(["check", "--format", "json"], cwd).stdout);
      assert.strictEqual(json.success, true);
      assert.deepStrictEqual(json.baseline.unsized, [ENTRY_0_14_2]);
      assert.deepStrictEqual(json.baseline.stale, []);
      assert.deepStrictEqual(json.baseline.baselined.results.map((result: { message: string }) => result.message), ["Split this file"]);

      const recorded = runCli(["baseline"], cwd);
      assert.strictEqual(recorded.exitCode, 0);
      assert.ok(
        recorded.stdout.includes(
          "Recorded the count of 1 entry written by Chaperone 0.14.2 or older, which covered its violation at any count:\n" +
            "  ~ files/short-files  src/legacy.ts  Split this file (File exceeds maximum of 5 lines (has 8))"
        ),
        recorded.stdout
      );
      assert.deepStrictEqual(readBaseline(cwd).entries.map((entry) => entry.file), ["src/legacy.ts"]);
      assert.deepStrictEqual(JSON.parse(runCli(["check", "--format", "json"], cwd).stdout).baseline.unsized, []);
      assert.ok(runCli(["baseline"], cwd).stdout.includes("is up to date"));

      writeFileSync(join(cwd, "src/legacy.ts"), `${LEGACY}// 9\n`);
      const worse = runCli(["check", "--format", "json"], cwd);
      assert.strictEqual(worse.exitCode, 1);
      const results = JSON.parse(worse.stdout).results;
      assert.deepStrictEqual(results.map((result: { message: string }) => result.message), ["Split this file"]);
      assert.deepStrictEqual(results[0].context, { expectedValue: "<= 5", actualValue: "9" });
    });
  });

  test("an invalid baseline exits 2, as JSON too", () => {
    const cwd = projectWithRules([NO_TODO], { "src/a.ts": "", [BASELINE]: "not json" });
    const run = runCli(["check", "--format", "json"], cwd);
    assert.strictEqual(run.exitCode, 2);
    assert.strictEqual(JSON.parse(run.stdout).error, "invalid-baseline");
    assert.strictEqual(runCli(["baseline"], cwd).exitCode, 2);
  });
});

describe("Backbase rule canaries", () => {
  const reserved = {
    type: "reserved-names", id: "no-backpack-shadowing", severity: "error",
    package: "@ef-global/backpack", files: "src/components/**/*.{ts,tsx}",
  };
  const registered = {
    type: "registered-in-map", id: "schema-is-registered", severity: "error",
    files: "src/**/*.sb.ts", mapFile: "src/components/component-list.ts",
  };
  const fixtures = {
    "node_modules/@ef-global/backpack/package.json": '{"exports":{".":{"types":"./index.d.ts"}}}',
    "node_modules/@ef-global/backpack/index.d.ts": "export declare const Button: unknown;",
    "src/components/CustomHero.tsx": "export const CustomHero = () => <section />;",
    "src/hero.sb.ts": 'export default { name: "hero", schema: {} };',
    "src/components/component-list.ts": 'const LocalComponents = { hero: 1 }; export default { ...LocalComponents };',
  };

  for (const format of ["json", "ai"]) {
    test(`reserved-names canary fails in ${format} and passes after renaming`, () => {
      const cwd = projectWithRules([reserved], { ...fixtures, "src/components/Button.tsx": "export const Button = () => <button />;" });
      const failed = runCli(["check", "--format", format], cwd);
      assert.strictEqual(failed.exitCode, 1);
      assert.ok(failed.stdout.includes("no-backpack-shadowing"));
      assert.ok(failed.stdout.includes("Button"));
      if (format === "json") {
        assert.strictEqual(JSON.parse(failed.stdout).results.length, 1);
        assert.strictEqual(JSON.parse(failed.stdout).results[0].rule, "reserved-names/no-backpack-shadowing");
      }
      const clean = projectWithRules([reserved], fixtures);
      assert.strictEqual(runCli(["check", "--format", format], clean).exitCode, 0);
    });
  }

  for (const format of ["json", "ai"]) {
    test(`registered-in-map canary fails in ${format} and passes after registration`, () => {
      const cwd = projectWithRules([registered], { ...fixtures, "src/components/component-list.ts": "export default {};" });
      const failed = runCli(["check", "--format", format], cwd);
      assert.strictEqual(failed.exitCode, 1);
      assert.ok(failed.stdout.includes("schema-is-registered"));
      assert.ok(failed.stdout.includes("hero"));
      if (format === "json") {
        assert.strictEqual(JSON.parse(failed.stdout).results.length, 1);
        assert.strictEqual(JSON.parse(failed.stdout).results[0].rule, "registered-in-map/schema-is-registered");
      }
      const clean = projectWithRules([registered], fixtures);
      assert.strictEqual(runCli(["check", "--format", format], clean).exitCode, 0);
    });
  }

  describe("native rule baselines", () => {
    const BASELINE = ".chaperone-baseline.json";
    const packageExports = { "node_modules/@ef-global/backpack/index.d.ts": "export declare const Button: unknown; export declare const Card: unknown;" };
    const cases: Array<{
      name: string;
      rule: unknown;
      legacyFiles: Record<string, string>;
      newFile: [string, string];
      breakRule(cwd: string): void;
      repairFiles: Record<string, string>;
      errorText: string;
    }> = [
      {
        name: "reserved-names",
        rule: reserved,
        legacyFiles: {
          ...packageExports,
          "src/components/Button.tsx": "export const Button = () => <button />;",
          "src/components/legacy/Card.tsx": "export const Card = () => <article />;",
        },
        newFile: ["src/components/Card.tsx", "export const Card = () => <article />;"],
        breakRule: (cwd) => rmSync(join(cwd, "node_modules/@ef-global/backpack"), { recursive: true }),
        repairFiles: { ...packageExports, "node_modules/@ef-global/backpack/package.json": fixtures["node_modules/@ef-global/backpack/package.json"] },
        errorText: "Cannot check reserved names:",
      },
      {
        name: "registered-in-map",
        rule: registered,
        legacyFiles: {
          "src/card.sb.ts": 'export default { name: "card" };',
          "src/components/component-list.ts": "export default {};",
        },
        newFile: ["src/footer.sb.ts", 'export default { name: "footer" };'],
        breakRule: (cwd) => writeFileSync(join(cwd, "src/components/component-list.ts"), "export default { hero: ;"),
        repairFiles: { "src/components/component-list.ts": "export default {};" },
        errorText: "Cannot check registration:",
      },
    ];

    for (const scenario of cases) {
      describe(scenario.name, () => {
        function legacyProject(): string {
          const cwd = projectWithRules([scenario.rule], { ...fixtures, ...scenario.legacyFiles });
          assert.strictEqual(runCli(["baseline"], cwd).exitCode, 0);
          assert.strictEqual(JSON.parse(readFileSync(join(cwd, BASELINE), "utf8")).entries.length, 2);
          return cwd;
        }

        test("baselined violations pass", () => {
          const cwd = legacyProject();
          const checked = runCli(["check", "--format", "json"], cwd);
          assert.strictEqual(checked.exitCode, 0);
          const output = JSON.parse(checked.stdout);
          assert.deepStrictEqual(output.results, []);
          assert.strictEqual(output.baseline.baselined.errors, 2);
          assert.deepStrictEqual(output.baseline.unverified, []);
        });

        test("a new violation fails while the old violations remain baselined", () => {
          const cwd = legacyProject();
          writeFiles(cwd, { [scenario.newFile[0]]: scenario.newFile[1] });
          const checked = runCli(["check", "--format", "json"], cwd);
          assert.strictEqual(checked.exitCode, 1);
          const output = JSON.parse(checked.stdout);
          assert.deepStrictEqual(output.results.map((result: { file: string }) => result.file), [scenario.newFile[0]]);
          assert.strictEqual(output.baseline.baselined.errors, 2);
        });

        test("rule errors keep every entry unverified and baseline exits 2 without writing", () => {
          const cwd = legacyProject();
          const path = join(cwd, BASELINE);
          const before = readFileSync(path, "utf8");
          const stat = statSync(path);
          const entries = JSON.parse(before).entries;
          writeFiles(cwd, { [scenario.newFile[0]]: scenario.newFile[1] });
          scenario.breakRule(cwd);

          const checked = runCli(["check", "--format", "json"], cwd);
          assert.strictEqual(checked.exitCode, 1);
          const output = JSON.parse(checked.stdout);
          assert.strictEqual(output.results.some((result: { message: string }) => result.message.startsWith(scenario.errorText)), true);
          assert.deepStrictEqual(output.baseline.stale, []);
          assert.deepStrictEqual(output.baseline.unverified, entries);
          for (const args of [["baseline"], ["baseline", "--allow-growth"]]) {
            const refused = runCli(args, cwd);
            assert.strictEqual(refused.exitCode, 2);
            assert.ok(refused.stderr.includes(scenario.errorText));
            assert.strictEqual(readFileSync(path, "utf8"), before);
            assert.strictEqual(statSync(path).ino, stat.ino);
            assert.strictEqual(statSync(path).mtimeMs, stat.mtimeMs);
          }
          // Repairing the rule still exposes the new violation; its error was never recorded.
          writeFiles(cwd, scenario.repairFiles);
          const recovered = runCli(["check", "--format", "json"], cwd);
          assert.strictEqual(recovered.exitCode, 1);
          assert.deepStrictEqual(JSON.parse(recovered.stdout).results.map((result: { file: string }) => result.file), [scenario.newFile[0]]);
        });

        test("rule errors cannot create a baseline, even with --allow-growth", () => {
          const cwd = projectWithRules([scenario.rule], { ...fixtures, ...scenario.legacyFiles });
          scenario.breakRule(cwd);
          for (const args of [["baseline"], ["baseline", "--allow-growth"]]) {
            assert.strictEqual(runCli(args, cwd).exitCode, 2);
            assert.strictEqual(existsSync(join(cwd, BASELINE)), false);
          }
        });
      });
    }

    for (const missing of [
      'export * from "@missing/peer";',
      'export { Card } from "@missing/peer";',
    ]) {
      test(`zero readable names from missing peers cannot pass or update a baseline`, () => {
        const cwd = projectWithRules([reserved], {
          ...fixtures, ...packageExports,
          "src/components/Button.tsx": "export const Button = () => <button />;",
        });
        assert.strictEqual(runCli(["baseline"], cwd).exitCode, 0);
        const path = join(cwd, BASELINE);
        const before = readFileSync(path, "utf8");
        const inode = statSync(path).ino;
        writeFiles(cwd, { "src/components/Card.tsx": "export const Card = () => <article />;" });
        writeFileSync(join(cwd, "node_modules/@ef-global/backpack/index.d.ts"), missing);

        const checked = runCli(["check", "--format", "json"], cwd);
        assert.strictEqual(checked.exitCode, 1);
        const output = JSON.parse(checked.stdout);
        assert.strictEqual(output.results[0].severity, "error");
        assert.ok(output.results[0].message.includes("No exported names could be read"));
        assert.ok(output.results[0].message.includes("@missing/peer"));
        assert.deepStrictEqual(output.baseline.stale, []);
        assert.deepStrictEqual(output.baseline.unverified, JSON.parse(before).entries);
        for (const args of [["baseline"], ["baseline", "--allow-growth"]]) {
          assert.strictEqual(runCli(args, cwd).exitCode, 2);
          assert.strictEqual(readFileSync(path, "utf8"), before);
          assert.strictEqual(statSync(path).ino, inode);
        }
        rmSync(path);
        assert.strictEqual(runCli(["baseline"], cwd).exitCode, 2);
        assert.strictEqual(existsSync(path), false);
      });
    }
  });

});
