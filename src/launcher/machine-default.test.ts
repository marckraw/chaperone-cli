/**
 * The machine default end to end: `node src/cli.ts` (this checkout, as the installed chaperone)
 * where nothing is pinned and the machine default names a version, against a local release server
 * serving fake binaries. HOME (where the machine config file is), the cache and
 * CHAPERONE_DEFAULT_VERSION are the sandbox's: nothing here reads or writes the real ones, and
 * nothing downloads from GitHub.
 */

import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../testing/assert.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import {
  ASSET,
  cachedFiles,
  fakeBinary,
  hasTerminal,
  installIntoCache,
  launcherBinary,
  machineConfigPath,
  offlineUrl,
  report,
  runChaperone,
  runOnTerminal,
  sandbox,
  startReleaseServer,
  writeMachineConfig,
  type ReleaseServer,
  type Run,
  type RunOptions,
  type Sandbox,
} from "../testing/fake-releases.ts";
import { VERSION } from "../version.ts";

const CLI = join(import.meta.dirname, "..", "cli.ts");
const SKIP_POSIX = process.platform === "win32";
const SKIP_TERMINAL = !(hasTerminal);
// Each test starts several processes: give a slow CI runner room.
const SLOW = 20_000;

const servers: ReleaseServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  cleanupProjects();
});

async function serve(...args: Parameters<typeof startReleaseServer>): Promise<ReleaseServer> {
  const server = await startReleaseServer(...args);
  servers.push(server);
  return server;
}

/** Run this checkout's launcher (`node src/cli.ts`) as the installed chaperone. */
function chaperone(box: Sandbox, url: string, args: string[], options: RunOptions = {}): Promise<Run> {
  return runChaperone([process.execPath, CLI], box, url, args, options);
}

/** The machine config file as messages show it: under the sandbox's HOME, so `~/...`. */
function label(box: Sandbox): string {
  return process.platform === "win32" ? machineConfigPath(box) : "~/.config/chaperone/config.json";
}

/** A sandbox whose project pins nothing, with a machine default in its config file. */
function withDefault(version: string): Sandbox {
  const box = sandbox(null);
  writeMachineConfig(box, { defaultVersion: version });
  return box;
}

describe("running the machine default", () => {
  test("where nothing is pinned: downloaded, verified, cached and run in this process, with the same arguments", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = withDefault("0.8.0");
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0") } });
    const args = ["check", "--format", "json", "two words", "", "--weird=a=b"];

    const run = await chaperone(box, server.url, args, { env: { FAKE_EXIT: "1" } });

    assert.ok(run.stderr.includes(`verified ${ASSET} 0.8.0`));
    assert.strictEqual(run.exitCode, 1);
    // exec, exactly as for a pin: same pid, the recursion guard's marker, no update notice
    assertMatchObject(report(run), { label: "0.8.0", argv: args, pid: run.pid, launched: `0.8.0 exec ${run.pid}`, noUpdateCheck: "1" });
    assert.deepStrictEqual(server.requests, ["/v0.8.0/SHA256SUMS.txt", `/v0.8.0/${ASSET}`]);
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), [ASSET]);

    // From then on from the cache: offline, and without a word on stderr
    const again = await chaperone(box, offlineUrl(), ["check"]);
    assert.strictEqual(report(again).label, "0.8.0");
    assert.strictEqual(again.stderr, "");
  });

  test("also where there is no config at all (chaperone init included)", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = { project: makeProject(), cache: makeProject(), home: makeProject() };
    writeMachineConfig(box, { defaultVersion: "0.8.0" });
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));
    const run = await chaperone(box, offlineUrl(), ["init", "--yes"]);
    assertMatchObject(report(run), { label: "0.8.0", argv: ["init", "--yes"] });
    assert.strictEqual(existsSync(join(box.project, ".chaperone.json")), false);
  });

  test("CHAPERONE_DEFAULT_VERSION wins over the file, and a repository's pin over both", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = withDefault("0.8.0");
    for (const version of ["0.8.0", "0.7.1", "0.9.0"]) installIntoCache(box.cache, version, fakeBinary(version));
    const env = { CHAPERONE_DEFAULT_VERSION: "0.7.1" };

    assert.strictEqual(report(await chaperone(box, offlineUrl(), ["check"])).label, "0.8.0");
    assert.strictEqual(report(await chaperone(box, offlineUrl(), ["check"], { env })).label, "0.7.1");
    // An empty variable is not set: the file decides
    assert.strictEqual(report(await chaperone(box, offlineUrl(), ["check"], { env: { CHAPERONE_DEFAULT_VERSION: "" } })).label, "0.8.0");

    const pinned: Sandbox = { ...sandbox("0.9.0"), cache: box.cache, home: box.home };
    assert.strictEqual(report(await chaperone(pinned, offlineUrl(), ["check"], { env })).label, "0.9.0");
  });

  test("reads $XDG_CONFIG_HOME/chaperone/config.json when XDG_CONFIG_HOME is absolute, else ~/.config", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = withDefault("0.8.0");
    const xdg = makeProject({ "chaperone/config.json": JSON.stringify({ defaultVersion: "0.7.1" }) });
    for (const version of ["0.8.0", "0.7.1"]) installIntoCache(box.cache, version, fakeBinary(version));

    assert.strictEqual(report(await chaperone(box, offlineUrl(), ["check"], { env: { XDG_CONFIG_HOME: xdg } })).label, "0.7.1");
    assert.strictEqual(report(await chaperone(box, offlineUrl(), ["check"], { env: { XDG_CONFIG_HOME: "relative/dir" } })).label, "0.8.0");
  });

  test("a default of this binary's version runs it, without the network", { timeout: SLOW }, async () => {
    const box = withDefault(VERSION);
    const run = await chaperone(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(JSON.parse(run.stdout).success, true);
    assert.strictEqual(run.stderr, "");
    assert.strictEqual((await chaperone(box, offlineUrl(), ["--version"])).stdout, `chaperone v${VERSION} (machine default in ${label(box)})\n`);
  });

  test("the recursion guard holds: a cached default that is not the version it claims fails", { skip: SKIP_POSIX, timeout: 15_000 }, async () => {
    // The "0.8.0" in the cache is really this checkout: without the guard it would exec itself forever.
    const box = withDefault("0.8.0");
    installIntoCache(box.cache, "0.8.0", launcherBinary(CLI));
    const run = await chaperone(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes(`this binary was launched as Chaperone 0.8.0, but it is ${VERSION}`));
    assert.strictEqual(JSON.parse(run.stdout).error, "pinned-version-unavailable");
  });

  test("CHAPERONE_IGNORE_PIN runs this binary instead, and says so, even with an invalid default", { timeout: SLOW }, async () => {
    const box = withDefault("0.8.0");
    const ignore = { CHAPERONE_IGNORE_PIN: "1" };
    const run = await chaperone(box, offlineUrl(), ["check", "--format", "json"], { env: ignore });
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(JSON.parse(run.stdout).success, true);
    assert.ok(run.stderr.includes(`CHAPERONE_IGNORE_PIN is set: running ${VERSION}, not 0.8.0 (the machine default in ${label(box)}).`));

    const invalid = await chaperone(box, offlineUrl(), ["check", "--format", "json"], { env: { ...ignore, CHAPERONE_DEFAULT_VERSION: "latest" } });
    assert.strictEqual(invalid.exitCode, 0);
    assert.ok(invalid.stderr.includes("ignoring the machine default from CHAPERONE_DEFAULT_VERSION, which is invalid"));
  });
});

describe("when the machine default cannot be used", () => {
  test("an invalid default stops the run with exit code 2, saying where it came from", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const fromEnv = await chaperone(box, offlineUrl(), ["check"], { env: { CHAPERONE_DEFAULT_VERSION: "latest" } });
    assert.strictEqual(fromEnv.exitCode, 2);
    assert.strictEqual(fromEnv.stdout, "");
    assert.ok(fromEnv.stderr.includes('chaperone: the machine default from CHAPERONE_DEFAULT_VERSION is invalid: CHAPERONE_DEFAULT_VERSION must be an exact version, such as "0.10.0" (got "latest")'));
    assert.ok(fromEnv.stderr.includes("set CHAPERONE_DEFAULT_VERSION to an exact version, or unset it"));
    assert.ok(fromEnv.stderr.includes("Nothing ran."));

    writeMachineConfig(box, { defaultVersion: "^0.8" });
    const fromFile = await chaperone(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(fromFile.exitCode, 2);
    assert.ok(fromFile.stderr.includes(`the machine default in ${label(box)} is invalid: "defaultVersion" must be an exact version`));
    assert.ok(fromFile.stderr.includes('(did you mean "0.8.0"?)'));
    assertMatchObject(JSON.parse(fromFile.stdout), { success: false, error: "invalid-machine-default", exitCode: 2 });

    writeMachineConfig(box, "{ not json");
    const broken = await chaperone(box, offlineUrl(), ["check"]);
    assert.strictEqual(broken.exitCode, 2);
    assert.ok(broken.stderr.includes(`the machine default in ${label(box)} is invalid: the file is not valid JSON`));
  });

  test("a repository that pins is not affected by an invalid default", { timeout: SLOW }, async () => {
    const pinned = sandbox(VERSION);
    writeMachineConfig(pinned, { defaultVersion: "latest" });
    const unpinned: Sandbox = { ...sandbox(null), home: pinned.home, cache: pinned.cache };

    assert.strictEqual((await chaperone(unpinned, offlineUrl(), ["check"])).exitCode, 2);
    const run = await chaperone(pinned, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(JSON.parse(run.stdout).success, true);
    assert.strictEqual((await chaperone(pinned, offlineUrl(), ["--version"])).stdout, `chaperone v${VERSION} (pinned in .chaperone.json)\n`);
  });

  test("offline without a cached copy: exit code 2, what to do, and never another version", { timeout: SLOW }, async () => {
    const box = withDefault("0.8.0");
    const run = await chaperone(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes(`The machine default in ${label(box)} is Chaperone 0.8.0, which is not in the cache`));
    assert.ok(run.stderr.includes("Nothing ran: Chaperone never falls back to another version."));
    assert.strictEqual(JSON.parse(run.stdout).error, "pinned-version-unavailable");
  });

  test("refuses a download whose checksum does not match", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = withDefault("0.8.0");
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0"), sums: `${"f".repeat(64)}  ${ASSET}\n` } });
    const run = await chaperone(box, server.url, ["check"]);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes(`refused ${ASSET} for Chaperone 0.8.0`));
    assert.strictEqual(run.stdout, "");
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), []);
  });
});

describe("chaperone --version with a machine default", () => {
  test("names the default first, where it comes from, then the launcher", { timeout: SLOW }, async () => {
    const box = withDefault("0.8.0");
    assert.strictEqual((await chaperone(box, offlineUrl(), ["--version"])).stdout, `chaperone v0.8.0 (machine default in ${label(box)}, launched by v${VERSION}; downloaded on first use)\n`);
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));
    assert.strictEqual((await chaperone(box, offlineUrl(), ["version"])).stdout, `chaperone v0.8.0 (machine default in ${label(box)}, launched by v${VERSION})\n`);
    assert.strictEqual((await chaperone(box, offlineUrl(), ["-v"], { env: { CHAPERONE_DEFAULT_VERSION: "v0.8.0" } })).stdout, `chaperone v0.8.0 (machine default from CHAPERONE_DEFAULT_VERSION, launched by v${VERSION})\n`);
  });

  test("an invalid default: the reason, and exit code 2", { timeout: SLOW }, async () => {
    const run = await chaperone(sandbox(null), offlineUrl(), ["--version"], { env: { CHAPERONE_DEFAULT_VERSION: "0.8" } });
    assert.strictEqual(run.exitCode, 2);
    assert.strictEqual(run.stdout, `chaperone v${VERSION} (machine default from CHAPERONE_DEFAULT_VERSION: CHAPERONE_DEFAULT_VERSION must be an exact version, such as "0.10.0" (got "0.8") (did you mean "0.8.0"?))\n`);
  });
});

describe("chaperone default", () => {
  test("downloads and verifies the version first, then writes it, keeping the file's other fields", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox(null);
    const path = writeMachineConfig(box, { someOtherSetting: { keep: true } });
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0") } });

    const set = await chaperone(box, server.url, ["default", "v0.8.0"]);
    assert.strictEqual(set.exitCode, 0);
    assert.strictEqual(set.stdout, `Set the machine default to Chaperone 0.8.0 in ${label(box)}.\n`);
    assert.ok(set.stderr.includes(`verified ${ASSET} 0.8.0`));
    assert.deepStrictEqual(JSON.parse(readFileSync(path, "utf-8")), { defaultVersion: "0.8.0", someOtherSetting: { keep: true } });
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), [ASSET]);

    // Where nothing is pinned, it runs now, from the cache
    assert.strictEqual(report(await chaperone(box, offlineUrl(), ["check"])).label, "0.8.0");

    const again = await chaperone(box, offlineUrl(), ["default", "0.8.0"]);
    assert.strictEqual(again.exitCode, 0);
    assert.strictEqual(again.stdout, `The machine default is already Chaperone 0.8.0 (${label(box)}).\n`);
  });

  test("creates the file, and its directory, when there is none", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const run = await chaperone(box, offlineUrl(), ["default", VERSION]);
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(readFileSync(machineConfigPath(box), "utf-8"), `{\n  "defaultVersion": "${VERSION}"\n}\n`);
  });

  test("shows the default and where it comes from", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const none = await chaperone(box, offlineUrl(), ["default"]);
    assert.strictEqual(none.exitCode, 0);
    assert.ok(none.stdout.startsWith(`No machine default: where nothing is pinned, this chaperone (${VERSION}) runs.`));

    writeMachineConfig(box, { defaultVersion: "0.8.0" });
    const fromFile = await chaperone(box, offlineUrl(), ["default"]);
    assert.strictEqual(fromFile.exitCode, 0);
    assert.ok(fromFile.stdout.startsWith(`Machine default: Chaperone 0.8.0, in ${label(box)}.\n`));

    const fromEnv = await chaperone(box, offlineUrl(), ["default"], { env: { CHAPERONE_DEFAULT_VERSION: "0.7.1" } });
    assert.ok(fromEnv.stdout.startsWith(`Machine default: Chaperone 0.7.1, from CHAPERONE_DEFAULT_VERSION.\n(${label(box)} sets 0.8.0; CHAPERONE_DEFAULT_VERSION overrides it.)\n`));
  });

  test("--clear removes it and keeps the file's other fields; this checkout runs again", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const path = writeMachineConfig(box, { defaultVersion: "0.8.0", someOtherSetting: 1 });

    const clear = await chaperone(box, offlineUrl(), ["default", "--clear"]);
    assert.strictEqual(clear.exitCode, 0);
    assert.strictEqual(clear.stdout, `Removed the machine default (0.8.0) from ${label(box)}. Where nothing is pinned, this chaperone (${VERSION}) runs.\n`);
    assert.deepStrictEqual(JSON.parse(readFileSync(path, "utf-8")), { someOtherSetting: 1 });

    const again = await chaperone(box, offlineUrl(), ["default", "--clear"]);
    assert.strictEqual(again.stdout, `No machine default in ${label(box)}: nothing to remove.\n`);
    const check = await chaperone(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(JSON.parse(check.stdout).success, true);
  });

  test("never writes a version it could not download and verify", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const offline = await chaperone(box, offlineUrl(), ["default", "0.8.0"]);
    assert.strictEqual(offline.exitCode, 2);
    assert.ok(offline.stderr.includes("Setting the machine default to Chaperone 0.8.0, which is not in the cache"));
    assert.ok(offline.stderr.includes(`${label(box)} was not changed.`));
    assert.strictEqual(existsSync(machineConfigPath(box)), false);
  });

  test("refuses a version whose checksum does not match, or that has no release", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox(null);
    const path = writeMachineConfig(box, { defaultVersion: VERSION });
    const before = readFileSync(path, "utf-8");
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0"), sums: `${"f".repeat(64)}  ${ASSET}\n` } });

    const mismatch = await chaperone(box, server.url, ["default", "0.8.0"]);
    assert.strictEqual(mismatch.exitCode, 2);
    assert.ok(mismatch.stderr.includes("does not match SHA256SUMS.txt"));
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), []);

    const missing = await chaperone(box, server.url, ["default", "0.99.0"]);
    assert.strictEqual(missing.exitCode, 2);
    assert.ok(missing.stderr.includes("Chaperone 0.99.0 has no release to download"));
    assert.strictEqual(readFileSync(path, "utf-8"), before);
  });

  test("rejects versions that are not exact, and a version with --clear", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const latest = await chaperone(box, offlineUrl(), ["default", "latest"]);
    assert.strictEqual(latest.exitCode, 2);
    assert.ok(latest.stderr.includes('"defaultVersion" must be an exact version, such as "0.10.0" (got "latest")'));
    assert.ok((await chaperone(box, offlineUrl(), ["default", "^0.8"])).stderr.includes('(did you mean "0.8.0"?)'));
    const both = await chaperone(box, offlineUrl(), ["default", "0.8.0", "--clear"]);
    assert.strictEqual(both.exitCode, 2);
    assert.ok(both.stderr.includes("--clear takes no version"));
    assert.strictEqual(existsSync(machineConfigPath(box)), false);
  });

  test("an invalid default is shown with how to fix it (exit code 2), and setting one fixes it", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    writeMachineConfig(box, { default_version: VERSION });
    const show = await chaperone(box, offlineUrl(), ["default"]);
    assert.strictEqual(show.exitCode, 2);
    assert.ok(show.stderr.includes(`the machine default in ${label(box)} is invalid: unknown field "default_version" (did you mean "defaultVersion"?)`));
    assert.ok(show.stderr.includes('Fix it with "chaperone default <version>", or remove it with "chaperone default --clear".'));

    const fix = await chaperone(box, offlineUrl(), ["default", VERSION]);
    assert.strictEqual(fix.exitCode, 0);
    assert.ok(fix.stdout.includes('replaced the misspelled "default_version"'));
    assert.deepStrictEqual(JSON.parse(readFileSync(machineConfigPath(box), "utf-8")), { defaultVersion: VERSION });
  });

  test("refuses to edit a file that is not valid JSON", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const path = writeMachineConfig(box, "{ not json");
    const set = await chaperone(box, offlineUrl(), ["default", VERSION]);
    assert.strictEqual(set.exitCode, 2);
    assert.ok(set.stderr.includes(`${label(box)} is not valid JSON`));
    assert.strictEqual((await chaperone(box, offlineUrl(), ["default", "--clear"])).exitCode, 2);
    assert.strictEqual(readFileSync(path, "utf-8"), "{ not json");
  });

  test("says when CHAPERONE_DEFAULT_VERSION overrides the file it writes", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const run = await chaperone(box, offlineUrl(), ["default", VERSION], { env: { CHAPERONE_DEFAULT_VERSION: "0.7.1" } });
    assert.strictEqual(run.exitCode, 0);
    assert.ok(run.stderr.includes(`Note: CHAPERONE_DEFAULT_VERSION is set (0.7.1), and overrides ${label(box)} in this environment.`));
  });
});

describe("the hint with a machine default", () => {
  test("names the default after a text report on a terminal, and the version to pin", { skip: SKIP_TERMINAL, timeout: SLOW }, async () => {
    const box = withDefault(VERSION);
    const output = runOnTerminal([process.execPath, CLI], box, ["check"]);
    assert.ok(output.includes("PASSED"));
    assert.strictEqual(output.match(/Tip: /g)?.length, 1);
    assert.ok(output.includes(`Tip: this repository runs the machine default (Chaperone ${VERSION}, in ${label(box)}); pin it with "chaperone pin ${VERSION}"`));
  });
});
