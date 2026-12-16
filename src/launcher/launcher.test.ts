import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import { cleanupProjects, makeProject, writeFiles } from "../testing/fixtures.ts";
import { VERSION } from "../version.ts";

const CLI = join(import.meta.dirname, "..", "cli.ts");
const OTHER_VERSION = "99.0.1";
const ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CHAPERONE_")));

afterEach(cleanupProjects);

function run(
  cwd: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; entry?: string; machineConfig?: string } = {}
) {
  const configHome = makeProject(
    options.machineConfig === undefined ? {} : { "chaperone/config.json": options.machineConfig }
  );
  const result = spawnSync(process.execPath, [options.entry ?? CLI, ...args], {
    cwd,
    encoding: "utf8",
    input: "forwarded stdin",
    env: {
      ...ENV,
      NODE_OPTIONS: [ENV["NODE_OPTIONS"], "--disable-warning=ExperimentalWarning"].filter(Boolean).join(" "),
      XDG_CONFIG_HOME: configHome,
      CHAPERONE_NO_UPDATE_CHECK: "1",
      ...options.env,
    },
    timeout: 10_000,
  });
  assert.ifError(result.error);
  return result;
}

function config(pin?: string): string {
  return JSON.stringify({ version: "1.0.0", chaperoneVersion: pin, rules: { custom: [] } });
}

function install(cwd: string, version: string, bin: string): void {
  writeFiles(cwd, {
    "node_modules/chaperone-cli/package.json": JSON.stringify({ name: "chaperone-cli", version, bin: { chaperone: "dist/cli.cjs" } }),
    "node_modules/chaperone-cli/dist/cli.cjs": bin,
  });
}

test("a matching legacy pin runs the check and prints one migration note", () => {
  const cwd = makeProject({ ".chaperone.json": config(`v${VERSION}`) });
  const check = run(cwd, ["check", "--format", "json"]);
  assert.equal(check.status, 0);
  assert.equal(JSON.parse(check.stdout).success, true);
  assert.equal(check.stderr, 'chaperone: remove "chaperoneVersion" from .chaperone.json: the version now lives in package.json.\n');

  const version = run(cwd, ["--version"]);
  assert.equal(version.status, 0);
  assert.equal(version.stdout, `chaperone v${VERSION} (pinned in .chaperone.json: remove the field)\n`);
});

test("a different legacy pin exits before checks and keeps the JSON error contract", () => {
  const cwd = makeProject({ ".chaperone.json": config(OTHER_VERSION) });
  const text = run(cwd, ["check"]);
  assert.equal(text.status, 2);
  assert.equal(text.stdout, "");
  const message = `this repository pins ${OTHER_VERSION} in .chaperone.json; with chaperone-cli the version lives in package.json: ` +
    `install chaperone-cli@${OTHER_VERSION} (npm i -D chaperone-cli@${OTHER_VERSION}) and remove the field`;
  assert.equal(text.stderr, `chaperone: ${message}\n`);

  const json = run(cwd, ["check", "--format", "json"]);
  assert.equal(json.status, 2);
  assert.equal(json.stderr, text.stderr);
  assert.deepEqual(JSON.parse(json.stdout), { success: false, error: "pinned-version-unavailable", exitCode: 2, message });
});

test("CHAPERONE_IGNORE_PIN sets a different pin aside with a note", () => {
  const cwd = makeProject({ ".chaperone.json": config(OTHER_VERSION) });
  const result = run(cwd, ["check", "--format", "json"], { env: { CHAPERONE_IGNORE_PIN: "1" } });
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).success, true);
  assert.equal(result.stderr, `chaperone: CHAPERONE_IGNORE_PIN is set: running ${VERSION}, ignoring ${OTHER_VERSION} (pinned in .chaperone.json).\n`);
});

test("the config loader still diagnoses an invalid pin", () => {
  const cwd = makeProject({ ".chaperone.json": config("^1.2.3") });
  const result = run(cwd, ["check", "--format", "json"]);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /must be an exact version/);
  assert.doesNotMatch(result.stdout, /pinned-version-unavailable/);
});

test("a different local install wins, starting the search at the chosen config", () => {
  const cwd = makeProject({ ".chaperone.json": config(VERSION) });
  const repo = makeProject({ "config/ci.json": config(OTHER_VERSION) });
  install(repo, OTHER_VERSION, `
    const { readFileSync } = require("node:fs");
    console.log(JSON.stringify({
      args: process.argv.slice(2),
      cwd: process.cwd(),
      env: process.env.LAUNCHER_TEST,
      stdin: readFileSync(0, "utf8"),
      marker: process.env.CHAPERONE_LAUNCHED === "${OTHER_VERSION} spawn " + process.ppid,
    }));
    console.error("local stderr");
    process.exitCode = 17;
  `);

  const args = ["check", "-c", join(repo, "config", "ci.json"), "--format", "json", "--since", "two words"];
  const result = run(cwd, args, { env: { LAUNCHER_TEST: "forwarded env" } });
  assert.equal(result.status, 17);
  assert.equal(result.stderr, "local stderr\n");
  assert.deepEqual(JSON.parse(result.stdout), { args, cwd: realpathSync(cwd), env: "forwarded env", stdin: "forwarded stdin", marker: true });
});

test("a launcher that has received a handoff marker enforces the pin without handing off again", () => {
  const cwd = makeProject({
    ".chaperone.json": config(OTHER_VERSION),
    "parent.cjs": `
      const { spawnSync } = require("node:child_process");
      const child = spawnSync(process.execPath, [${JSON.stringify(CLI)}, ...process.argv.slice(2)], {
        stdio: "inherit",
        env: { ...process.env, CHAPERONE_LAUNCHED: "${VERSION} spawn " + process.pid },
      });
      process.exitCode = child.status;
    `,
  });
  install(cwd, OTHER_VERSION, "process.exitCode = 17;");
  const result = run(cwd, ["check", "--format", "json"], { entry: join(cwd, "parent.cjs") });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /this repository pins/);
  assert.match(result.stdout, /"error": "pinned-version-unavailable"/);
});

test("a handed-off CLI's terminating signal passes through", { skip: process.platform === "win32" }, () => {
  const cwd = makeProject();
  install(cwd, OTHER_VERSION, 'process.kill(process.pid, "SIGTERM");');
  const result = run(cwd, ["--version"]);
  assert.equal(result.status, null);
  assert.equal(result.signal, "SIGTERM");
});

test("a same-version local install runs the original CLI", () => {
  const cwd = makeProject();
  install(cwd, VERSION, "process.exitCode = 17;");
  const result = run(cwd, ["--version"]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, `chaperone v${VERSION} (global; local install has the same version)\n`);
});

test("a linked package root is recognized as the running local install", () => {
  const cwd = makeProject();
  mkdirSync(join(cwd, "node_modules"));
  const packageRoot = resolve(import.meta.dirname, "../..");
  symlinkSync(packageRoot, join(cwd, "node_modules", "chaperone-cli"), "junction");

  const result = run(cwd, ["--version"]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, `chaperone v${VERSION} (local install)\n`);
});

test("version describes a global install with no repo install", () => {
  const result = run(makeProject(), ["--version"]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, `chaperone v${VERSION} (global; this repository has no chaperone-cli in node_modules)\n`);
});

test("retired commands explain their replacements and exit 2", () => {
  const cwd = makeProject({ ".chaperone.json": config(OTHER_VERSION) });
  for (const [command, advice] of [
    ["pin", "npm i -D chaperone-cli@<version>"],
    ["default", "npm i -g chaperone-cli@<version>"],
    ["cache", "You can delete the old binaries' cache in ~/.cache/chaperone"],
  ] as const) {
    const result = run(cwd, [command]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`"chaperone ${command}" has been retired`));
    assert.ok(result.stderr.includes(advice));
  }
});

test("legacy machine defaults naming another version emit one stderr note", () => {
  const cwd = makeProject();
  const machineConfig = JSON.stringify({ defaultVersion: OTHER_VERSION });
  const env = run(cwd, ["--version"], { machineConfig, env: { CHAPERONE_DEFAULT_VERSION: "98.0.0" } });
  assert.equal(env.status, 0);
  assert.equal(env.stderr, "chaperone: CHAPERONE_DEFAULT_VERSION specifies 98.0.0 and is no longer read: npm installations choose the Chaperone version.\n");
  assert.ok(env.stdout.startsWith(`chaperone v${VERSION} `));

  const file = run(cwd, ["--version"], { machineConfig, env: { CHAPERONE_DEFAULT_VERSION: VERSION } });
  assert.equal(file.status, 0);
  assert.match(file.stderr, /^chaperone: defaultVersion in .* specifies 99\.0\.1 and is no longer read: npm installations choose the Chaperone version\.\n$/);

  const same = run(cwd, ["--version"], { machineConfig: JSON.stringify({ defaultVersion: `v${VERSION}` }) });
  assert.equal(same.stderr, "");
});
