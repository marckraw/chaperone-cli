/**
 * The packed package, as a user gets it: `npm pack` (which builds dist/ first, through prepack),
 * then the tarball installed into a fresh folder with `npm i <tarball>`, and its `chaperone` run
 * there. CI runs it on every Node of the test matrix; locally:
 *
 *   npm run smoke:pack
 *
 * Fails when the tarball holds anything but dist/, README.md, LICENSE and package.json (no src/,
 * no tests, no test helpers), when `chaperone --version` does not print the package's version, when
 * `chaperone check` does not run a config that extends a built-in preset, when it can't check a
 * project large enough for several threads (they start from a file of the package), or when the programmatic
 * API (`import { check } from "chaperone-cli"`) does not load. Needs the network: npm installs the
 * package's dependencies from the registry.
 */

import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FILES_A_THREAD } from "../src/check/run/threads.ts";
import { isMain } from "../tools/is-main.ts";

/** What the tarball may hold besides dist/. npm adds these three to every package. */
const ALLOWED_FILES = new Set(["package.json", "README.md", "LICENSE"]);
/** Files the package cannot work without. */
const REQUIRED_FILES = ["dist/cli.js", "dist/index.js", "dist/index.d.ts", "dist/presets/index.js", "dist/check/run/worker.js"];

/** Why the tarball's file list is wrong, one line per problem; empty when it is right. */
export function tarballProblems(paths: readonly string[]): string[] {
  const problems: string[] = [];
  for (const path of paths) {
    if (!path.startsWith("dist/") && !ALLOWED_FILES.has(path)) problems.push(`not part of the package: ${path}`);
    if (/\.test\.[cm]?[jt]s$|\.test\.d\.ts$/.test(path)) problems.push(`a test: ${path}`);
    if (path.startsWith("dist/testing/") || path.includes("/__fixtures__/") || path.includes("/fixtures/")) {
      problems.push(`a test helper or fixture: ${path}`);
    }
  }
  for (const required of REQUIRED_FILES) {
    if (!paths.includes(required)) problems.push(`missing: ${required}`);
  }
  return problems;
}

interface PackResult {
  filename: string;
  version: string;
  files: Array<{ path: string }>;
}

function isPackResult(value: unknown): value is PackResult {
  if (typeof value !== "object" || value === null) return false;
  if (!("filename" in value) || typeof value.filename !== "string") return false;
  if (!("version" in value) || typeof value.version !== "string") return false;
  if (!("files" in value) || !Array.isArray(value.files)) return false;
  return value.files.every(
    (file: unknown) => typeof file === "object" && file !== null && "path" in file && typeof file.path === "string"
  );
}

// --- I/O ---

const ROOT = dirname(import.meta.dirname);

/**
 * Run a command, failing with its output when it exits with another code than `expect`. npm and
 * npx are .cmd files on Windows, which only a shell can start.
 */
function run(command: string, args: string[], cwd: string, expect = 0): SpawnSyncReturns<string> {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    // A report on thousands of files is longer than the 1 MB that Node keeps by default
    maxBuffer: 2 ** 26,
    shell: process.platform === "win32",
    env: {
      ...process.env,
      // This Chaperone runs, whatever a machine default names, and asks nothing of the network.
      CHAPERONE_IGNORE_PIN: "1",
      CHAPERONE_NO_UPDATE_CHECK: "1",
      CHAPERONE_DEFAULT_VERSION: "",
    },
  });
  if (result.status !== expect) {
    throw new Error(
      [
        `${command} ${args.join(" ")} (in ${cwd}) exited with ${result.status ?? result.signal}, expected ${expect}`,
        result.error?.message ?? "",
        result.stdout,
        result.stderr,
      ].join("\n")
    );
  }
  return result;
}

function pack(destination: string): PackResult {
  const result = run("npm", ["pack", "--json", "--pack-destination", destination], ROOT);
  const parsed: unknown = JSON.parse(result.stdout);
  const first: unknown = Array.isArray(parsed) ? parsed[0] : undefined;
  if (!isPackResult(first)) throw new Error(`npm pack --json gave something unexpected:\n${result.stdout}`);
  return first;
}

/** A project with a .chaperone.json that extends a built-in preset; `withTest` makes it pass. */
function writeFixture(dir: string, withTest: boolean): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, ".chaperone.json"),
    JSON.stringify({ extends: ["chaperone/pure-functions"], rules: { typescript: { enabled: false } } }, null, 2)
  );
  writeFileSync(join(dir, "src", "math.pure.ts"), "export const add = (a: number, b: number): number => a + b;\n");
  const test = join(dir, "src", "math.pure.test.ts");
  if (withTest) writeFileSync(test, 'import { add } from "./math.pure.ts";\nadd(1, 2);\n');
  else rmSync(test, { force: true });
}

/** A project large enough for the check to start threads, with one thing to find in every file. */
function writeLargeFixture(dir: string, files: number): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  const rule = { type: "only-in", id: "no-fetch", severity: "error", files: "src/**", code: "fetch\\(", message: "No fetch" };
  writeFileSync(join(dir, ".chaperone.json"), JSON.stringify({ version: "1.0.0", rules: { custom: [rule] } }));
  for (let index = 0; index < files; index++) writeFileSync(join(dir, "src", `f${index}.ts`), "fetch(1);\n");
}

function main(): void {
  const work = mkdtempSync(join(tmpdir(), "chaperone-pack-smoke-"));
  try {
    console.log("npm pack");
    const packed = pack(work);
    const paths = packed.files.map((file) => file.path).sort();
    const problems = tarballProblems(paths);
    assert.deepEqual(problems, [], `The tarball is wrong:\n${problems.join("\n")}`);
    console.log(`  ${packed.filename}: ${paths.length} files, only dist/ and ${[...ALLOWED_FILES].join(", ")}`);

    const project = join(work, "project");
    mkdirSync(project);
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module" }));
    console.log(`npm i ${packed.filename} (in a fresh folder)`);
    run("npm", ["i", "--no-audit", "--no-fund", join(work, packed.filename)], project);

    // --no: run the installed chaperone, never download a package of that name. --: the rest is
    // chaperone's (npx would take --version as its own).
    const version = run("npx", ["--no", "--", "chaperone", "--version"], project).stdout.trim();
    assert.match(version, new RegExp(`(^|\\s)v?${packed.version.replaceAll(".", "\\.")}(\\s|$)`), `chaperone --version printed "${version}"`);
    console.log(`  chaperone --version: ${version}`);

    writeFixture(project, false);
    const failing = run("npx", ["--no", "--", "chaperone", "check", "--format", "json"], project, 1);
    assert.ok(
      failing.stdout.includes("preset/pure-files-need-tests"),
      `chaperone check did not report the preset's rule:\n${failing.stdout}\n${failing.stderr}`
    );
    console.log("  chaperone check: the built-in preset chaperone/pure-functions finds the missing test");

    writeFixture(project, true);
    run("npx", ["--no", "--", "chaperone", "check"], project);
    console.log("  chaperone check: passes once the test is there");

    const large = join(project, "large");
    writeLargeFixture(large, FILES_A_THREAD);
    const threaded = run("npx", ["--no", "--", "chaperone", "check", "--format", "json"], large, 1);
    assert.equal(JSON.parse(threaded.stdout).summary.totalErrors, FILES_A_THREAD);
    console.log(`  chaperone check: several threads find all there is in ${FILES_A_THREAD} files`);

    const api = run(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        'const api = await import("chaperone-cli"); console.log(JSON.stringify({ version: api.VERSION, check: typeof api.check }));',
      ],
      project
    );
    assert.deepEqual(JSON.parse(api.stdout), { version: packed.version, check: "function" });
    console.log('  import { check, VERSION } from "chaperone-cli": loads');

    console.log("Pack smoke test passed.");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
