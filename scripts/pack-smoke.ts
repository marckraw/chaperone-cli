/**
 * The packed package, as a user gets it: `npm pack` (which builds dist/ first, through prepack),
 * then the tarball installed into a fresh folder with `npm i <tarball>`, and its `chaperone` run
 * there. CI runs it on every Node of the test matrix; locally:
 *
 *   npm run smoke:pack
 *
 * Fails when the tarball holds anything but dist/, README.md, LICENSE and package.json (no src/,
 * no tests, no test helpers), when `chaperone --version` does not print the package's version, when
 * `chaperone check` does not run a config that extends a built-in preset, or when the programmatic
 * API (`import { check } from "chaperone-cli"`) does not load.
 *
 * TypeScript is an optional peer: in a project without it, installing the package must add no
 * TypeScript and the rules that read code with its compiler API must report that it is missing; in
 * a project with its own, that copy must be the only one, and those rules must run with it. Needs
 * the network: npm installs the package's dependencies, and TypeScript, from the registry.
 */

import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isMain } from "../tools/is-main.ts";

/** What the tarball may hold besides dist/. npm adds these three to every package. */
const ALLOWED_FILES = new Set(["package.json", "README.md", "LICENSE"]);
/** Files the package cannot work without. */
const REQUIRED_FILES = ["dist/cli.js", "dist/index.js", "dist/index.d.ts", "dist/presets/index.js"];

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

/** The TypeScript a project installs for itself, in the supported peer range. */
const PROJECT_TYPESCRIPT = "6.0.3";

/** A rule that reads code with the TypeScript compiler API, and its files; `registered` makes it pass. */
function writeTypeScriptFixture(dir: string, registered: boolean): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, ".chaperone.json"),
    JSON.stringify(
      {
        rules: {
          typescript: { enabled: false },
          custom: [
            { type: "registered-in-map", id: "registered", severity: "error", files: "src/**/*.sb.ts", mapFile: "src/component-list.ts" },
          ],
        },
      },
      null,
      2
    )
  );
  writeFileSync(join(dir, "src", "hero.sb.ts"), 'export default { name: "hero" };\n');
  writeFileSync(join(dir, "src", "component-list.ts"), `export default { ${registered ? "hero: 1" : "other: 1"} };\n`);
}

/** The version of every `typescript` package under the project's node_modules, nested ones included. */
function installedTypeScripts(project: string): string[] {
  return readdirSync(join(project, "node_modules"), { recursive: true, encoding: "utf8" })
    .filter((path) => /(^|[\\/]node_modules[\\/])typescript[\\/]package\.json$/.test(path))
    .map((path) => {
      const manifest: unknown = JSON.parse(readFileSync(join(project, "node_modules", path), "utf8"));
      return typeof manifest === "object" && manifest !== null && "version" in manifest ? String(manifest.version) : `? (${path})`;
    })
    .sort();
}

function freshProject(work: string, name: string): string {
  const project = join(work, name);
  mkdirSync(project);
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module" }));
  return project;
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

    const project = freshProject(work, "project");
    console.log(`npm i ${packed.filename} (in a fresh folder, without TypeScript)`);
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

    assert.deepEqual(installedTypeScripts(project), [], "installing chaperone-cli added TypeScript to a project without it");
    console.log("  no TypeScript installed: it is an optional peer");
    writeTypeScriptFixture(project, true);
    const missing = run("npx", ["--no", "--", "chaperone", "check", "--format", "json"], project, 1);
    assert.ok(
      missing.stdout.includes("Cannot check registration: TypeScript is not installed"),
      `registered-in-map did not report the missing TypeScript:\n${missing.stdout}\n${missing.stderr}`
    );
    console.log("  chaperone check: registered-in-map reports that TypeScript is not installed");

    const withTypeScript = freshProject(work, "with-typescript");
    console.log(`npm i -D typescript@${PROJECT_TYPESCRIPT}, then npm i ${packed.filename} (in a fresh folder)`);
    run("npm", ["i", "-D", "--no-audit", "--no-fund", `typescript@${PROJECT_TYPESCRIPT}`], withTypeScript);
    run("npm", ["i", "--no-audit", "--no-fund", join(work, packed.filename)], withTypeScript);
    assert.deepEqual(installedTypeScripts(withTypeScript), [PROJECT_TYPESCRIPT], "the project's TypeScript is not the only one");
    console.log(`  one TypeScript installed: the project's ${PROJECT_TYPESCRIPT}`);
    writeTypeScriptFixture(withTypeScript, false);
    const unregistered = run("npx", ["--no", "--", "chaperone", "check", "--format", "json"], withTypeScript, 1);
    assert.ok(
      unregistered.stdout.includes('Schema \\"hero\\" is not registered'),
      `registered-in-map did not find the unregistered schema:\n${unregistered.stdout}\n${unregistered.stderr}`
    );
    writeTypeScriptFixture(withTypeScript, true);
    run("npx", ["--no", "--", "chaperone", "check"], withTypeScript);
    console.log("  chaperone check: registered-in-map runs with the project's TypeScript");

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
