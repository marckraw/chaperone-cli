/**
 * The launcher end to end: `node src/cli.ts` (this checkout, as the installed chaperone) in a
 * project that pins another version, against a local release server serving fake binaries.
 * Nothing here downloads from GitHub or touches a real cache: HOME and CHAPERONE_CACHE_DIR are
 * temporary directories.
 */

import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../testing/assert.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import {
  ASSET,
  cachedFiles,
  fakeBinary,
  hasTerminal,
  installIntoCache,
  launcherBinary,
  offlineUrl,
  report,
  runChaperone,
  runOnTerminal,
  sandbox,
  startReleaseServer,
  type ReleaseServer,
  type Run,
  type RunOptions,
  type Sandbox,
} from "../testing/fake-releases.ts";
import { VERSION } from "../version.ts";

const CLI = join(import.meta.dirname, "..", "cli.ts");
const SKIP_POSIX = process.platform === "win32";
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

describe("launching a pinned version", () => {
  test("downloads, verifies and caches it, then runs it with the same arguments", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0") } });
    const args = ["check", "--format", "json", "two words", "", "ünïcödé", "--weird=a=b", "-c", ".chaperone.json", "$HOME", "*"];

    const run = await chaperone(box, server.url, args);

    assert.ok(run.stderr.includes(`verified ${ASSET} 0.8.0`));
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(report(run).label, "0.8.0");
    assert.deepStrictEqual(report(run).argv, args);
    assert.deepStrictEqual(server.requests, ["/v0.8.0/SHA256SUMS.txt", `/v0.8.0/${ASSET}`]);
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), [ASSET]);
    assert.strictEqual(readFileSync(join(box.cache, "0.8.0", ASSET), "utf-8"), fakeBinary("0.8.0"));
    assert.notStrictEqual(statSync(join(box.cache, "0.8.0", ASSET)).mode & 0o111, 0);
  });

  test("runs the cached copy without the network", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0") } });
    assert.strictEqual((await chaperone(box, server.url, ["check"])).exitCode, 0);
    const requests = server.requests.length;

    const run = await chaperone(box, offlineUrl(), ["check", "--since", "main"]);
    assert.strictEqual(run.exitCode, 0);
    assertMatchObject(report(run), { label: "0.8.0", argv: ["check", "--since", "main"] });
    assert.strictEqual(run.stderr, "");
    assert.strictEqual(server.requests.length, requests);
  });

  test("passes the exit code through, 2 included", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));
    for (const code of [0, 1, 2, 7]) {
      const run = await chaperone(box, offlineUrl(), ["check"], { env: { FAKE_EXIT: String(code) } });
      assert.strictEqual(run.exitCode, code);
    }
  });

  test("the pinned binary takes over the process: pid, environment and working directory", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));
    const run = await chaperone(box, offlineUrl(), ["check"], {
      env: { FAKE_PASSTHROUGH: "kept", CHAPERONE_NO_UPDATE_CHECK: undefined },
    });

    const fake = report(run);
    assert.strictEqual(fake.pid, run.pid);
    assert.strictEqual(fake.cwd, realpathSync(box.project));
    assert.strictEqual(fake.passthrough, "kept");
    // The recursion guard's marker, made for this pid
    assert.strictEqual(fake.launched, `0.8.0 exec ${run.pid}`);
    // Versions before 0.10 know nothing of pins: their "update available" notice would mislead
    assert.strictEqual(fake.noUpdateCheck, "1");
  });

  test("signals reach the pinned binary, and the run ends by the same signal", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));

    const killed = await chaperone(box, offlineUrl(), ["check"], { env: { FAKE_MODE: "kill-self" } });
    assert.strictEqual(killed.signalCode, "SIGTERM");

    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      const run = await chaperone(box, offlineUrl(), ["check"], {
        env: { FAKE_MODE: "sleep" },
        onFirstLine: (child) => child.kill(signal),
      });
      assert.strictEqual(report(run).label, "0.8.0");
      assert.strictEqual(run.signalCode, signal);
    }
  });

  test("reads the pin through --cwd and --config, as check does", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    writeFileSync(join(box.project, "ci.json"), JSON.stringify({ chaperoneVersion: "0.7.1", version: "1.0.0" }));
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));
    installIntoCache(box.cache, "0.7.1", fakeBinary("0.7.1"));
    const elsewhere = makeProject();

    const viaCwd = await chaperone(box, offlineUrl(), ["check", "--cwd", box.project], { cwd: elsewhere });
    assert.strictEqual(report(viaCwd).label, "0.8.0");

    const viaConfig = await chaperone(box, offlineUrl(), ["check", "--cwd", box.project, "-c", "ci.json"], { cwd: elsewhere });
    assert.strictEqual(report(viaConfig).label, "0.7.1");

    // Without --cwd, the directory has no config: nothing is pinned and this checkout runs
    const unpinned = await chaperone(box, offlineUrl(), ["check", "--format", "json"], { cwd: elsewhere });
    assert.strictEqual(JSON.parse(unpinned.stdout).success, true);
  });

  test("reads each command's own options: init -f is --force, so --cwd still counts", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    // The root pins 0.8.0 and the package 0.7.1: `init -f --cwd packages/a` must run 0.7.1.
    const box = sandbox("0.8.0");
    const pkg = join(box.project, "packages", "a");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, ".chaperone.json"), JSON.stringify({ chaperoneVersion: "0.7.1" }));
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));
    installIntoCache(box.cache, "0.7.1", fakeBinary("0.7.1"));

    const run = await chaperone(box, offlineUrl(), ["init", "-f", "--cwd", "packages/a"]);
    assertMatchObject(report(run), { label: "0.7.1", argv: ["init", "-f", "--cwd", "packages/a"] });
  });

  test("two runs at once both succeed and leave one verified binary", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0") } }, { holdBinariesUntil: 2 });

    const runs = await Promise.all([
      chaperone(box, server.url, ["check", "first"]),
      chaperone(box, server.url, ["check", "second"]),
    ]);

    assert.deepStrictEqual(runs.map((run) => run.exitCode), [0, 0]);
    assert.deepStrictEqual(runs.map((run) => report(run).argv[1]), ["first", "second"]);
    // Both downloaded at the same time, and both renamed into place
    assert.strictEqual(server.requests.filter((path) => path.endsWith(ASSET)).length, 2);
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), [ASSET]);
    assert.strictEqual(readFileSync(join(box.cache, "0.8.0", ASSET), "utf-8"), fakeBinary("0.8.0"));
  });
});

describe("when the pinned version cannot be installed", () => {
  test("refuses a binary whose checksum does not match", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0"), sums: `${"f".repeat(64)}  ${ASSET}\n` } });

    const run = await chaperone(box, server.url, ["check"]);

    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes(`refused ${ASSET} for Chaperone 0.8.0`));
    assert.ok(run.stderr.includes("does not match SHA256SUMS.txt"));
    assert.strictEqual(run.stdout, "");
    // Nothing installed, nothing left behind
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), []);
  });

  test("refuses a release whose SHA256SUMS.txt has no entry for this platform", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0"), sums: `${"f".repeat(64)}  chaperone-plan9-mips\n` } });
    const run = await chaperone(box, server.url, ["check"]);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes(`has no entry for ${ASSET}`));
    assert.deepStrictEqual(server.requests, ["/v0.8.0/SHA256SUMS.txt"]);
  });

  test("a pin with no release fails with exit code 2", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.99.0");
    const server = await serve({});
    const run = await chaperone(box, server.url, ["check"]);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes("Chaperone 0.99.0 has no release to download"));
  });

  test("offline without a cached copy: exit code 2, what to do, and never another version", { timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const run = await chaperone(box, offlineUrl(), ["check"]);

    assert.strictEqual(run.exitCode, 2);
    assert.strictEqual(run.stdout, "");
    assert.ok(run.stderr.includes(".chaperone.json pins Chaperone 0.8.0, which is not in the cache"));
    assert.ok(run.stderr.includes("Nothing ran: Chaperone never falls back to another version."));
    assert.ok(run.stderr.includes("Run again once 127.0.0.1"));
    assert.ok(run.stderr.includes("CHAPERONE_RELEASES_URL"));
  });

  test("offline with --format json: the reason is the one JSON document on stdout", { timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const run = await chaperone(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(run.exitCode, 2);
    const json = JSON.parse(run.stdout);
    assertMatchObject(json, { success: false, error: "pinned-version-unavailable", exitCode: 2 });
    assert.ok(json.message.includes("never falls back to another version"));
  });

  test("a cached binary that cannot be run fails with exit code 2 and says why (Bun would abort)", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    // As on a cache mounted noexec: execve would fail, and Bun aborts on that (exit code 134).
    const box = sandbox("0.8.0");
    chmodSync(installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0")), 0o644);
    const run = await chaperone(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes("cannot run Chaperone 0.8.0"));
    assert.ok(run.stderr.includes("noexec"));
    assert.strictEqual(JSON.parse(run.stdout).error, "pinned-version-unavailable");
  });
});

describe("the recursion guard", () => {
  test("a pin equal to this binary's version runs it, without the network", { timeout: SLOW }, async () => {
    const box = sandbox(VERSION);
    const run = await chaperone(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(JSON.parse(run.stdout).success, true);
    assert.strictEqual(run.stderr, "");
  });

  test("a cached binary that is not the version it claims fails instead of launching again", { skip: SKIP_POSIX, timeout: 15_000 }, async () => {
    const box = sandbox("0.8.0");
    // The "0.8.0" in the cache is really this checkout: without the guard it would exec itself forever.
    installIntoCache(box.cache, "0.8.0", launcherBinary(CLI));
    const run = await chaperone(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes(`this binary was launched as Chaperone 0.8.0, but it is ${VERSION}`));
    assert.strictEqual(JSON.parse(run.stdout).error, "pinned-version-unavailable");
  });

  test("a marker inherited from another process is ignored", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));
    const run = await chaperone(box, offlineUrl(), ["check"], { env: { CHAPERONE_LAUNCHED: "0.8.0 exec 1" } });
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(report(run).launched, `0.8.0 exec ${run.pid}`);
  });

  test("CHAPERONE_IGNORE_PIN runs this binary, and says so", { timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const run = await chaperone(box, offlineUrl(), ["check", "--format", "json"], { env: { CHAPERONE_IGNORE_PIN: "1" } });
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(JSON.parse(run.stdout).success, true);
    assert.ok(run.stderr.includes(`CHAPERONE_IGNORE_PIN is set: running ${VERSION}, not 0.8.0`));
  });
});

describe("chaperone --version", () => {
  test("names the version that runs here, then the launcher's", { timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    assert.strictEqual((await chaperone(box, offlineUrl(), ["--version"])).stdout, `chaperone v0.8.0 (pinned in .chaperone.json, launched by v${VERSION}; downloaded on first use)\n`);
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));
    assert.strictEqual((await chaperone(box, offlineUrl(), ["version"])).stdout, `chaperone v0.8.0 (pinned in .chaperone.json, launched by v${VERSION})\n`);
  });

  test("reads the config --cwd and --config name", { timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    writeFileSync(join(box.project, "ci.json"), JSON.stringify({ chaperoneVersion: "0.7.1" }));
    const elsewhere = makeProject();
    const viaCwd = await chaperone(box, offlineUrl(), ["--version", "--cwd", box.project], { cwd: elsewhere });
    assert.ok(viaCwd.stdout.startsWith("chaperone v0.8.0 (pinned in "));
    const viaConfig = await chaperone(box, offlineUrl(), ["version", "-c", "ci.json"]);
    assert.ok(viaConfig.stdout.startsWith("chaperone v0.7.1 (pinned in ci.json, "));
  });

  test("without a pin, and with an invalid one (exit code 2)", { timeout: SLOW }, async () => {
    assert.strictEqual((await chaperone(sandbox(null), offlineUrl(), ["-v"])).stdout, `chaperone v${VERSION} (not pinned: "chaperone pin" pins it in .chaperone.json)\n`);
    const invalid = await chaperone(sandbox("latest"), offlineUrl(), ["--version"]);
    assert.strictEqual(invalid.exitCode, 2);
    assert.ok(invalid.stdout.includes('"chaperoneVersion" must be an exact version'));
  });
});

describe("chaperone pin", () => {
  test("pins this binary's version, keeping the file's formatting", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const configPath = join(box.project, ".chaperone.json");
    writeFileSync(configPath, '{\n    "version": "1.0.0",\n    "rules": { "custom": [] }\n}\n');

    const run = await chaperone(box, offlineUrl(), ["pin"]);
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(run.stdout, `Pinned Chaperone ${VERSION} in .chaperone.json.\n`);
    assert.strictEqual(readFileSync(configPath, "utf-8"), `{\n    "chaperoneVersion": "${VERSION}",\n    "version": "1.0.0",\n    "rules": { "custom": [] }\n}\n`);

    const again = await chaperone(box, offlineUrl(), ["pin"]);
    assert.strictEqual(again.stdout, `.chaperone.json already pins Chaperone ${VERSION}.\n`);
  });

  test("installs another version before pinning it (v-prefix accepted)", { skip: SKIP_POSIX, timeout: SLOW }, async () => {
    const box = sandbox(VERSION);
    const server = await serve({ "0.8.0": { binary: fakeBinary("0.8.0") } });
    const run = await chaperone(box, server.url, ["pin", "v0.8.0"]);
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(run.stdout, `Pinned Chaperone 0.8.0 in .chaperone.json (was ${VERSION}).\n`);
    assert.strictEqual(JSON.parse(readFileSync(join(box.project, ".chaperone.json"), "utf-8")).chaperoneVersion, "0.8.0");
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), [ASSET]);
  });

  test("never writes a pin it could not install", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    const configPath = join(box.project, ".chaperone.json");
    const before = readFileSync(configPath, "utf-8");
    const run = await chaperone(box, offlineUrl(), ["pin", "0.8.0"]);
    assert.strictEqual(run.exitCode, 2);
    assert.ok(run.stderr.includes(".chaperone.json was not changed."));
    assert.strictEqual(readFileSync(configPath, "utf-8"), before);
  });

  test("rejects versions that are not exact, and a missing config", { timeout: SLOW }, async () => {
    const latest = await chaperone(sandbox(null), offlineUrl(), ["pin", "latest"]);
    assert.strictEqual(latest.exitCode, 2);
    assert.ok(latest.stderr.includes('"chaperoneVersion" must be an exact version'));

    const range = await chaperone(sandbox(null), offlineUrl(), ["pin", "^0.8"]);
    assert.ok(range.stderr.includes('(did you mean "0.8.0"?)'));

    const empty = { project: makeProject(), cache: makeProject(), home: makeProject() };
    const missing = await chaperone(empty, offlineUrl(), ["pin"]);
    assert.strictEqual(missing.exitCode, 2);
    assert.ok(missing.stderr.includes('Run "chaperone init" first'));
  });
});

describe("chaperone cache", () => {
  test("lists and clears cached versions, removing only its own files", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    installIntoCache(box.cache, "0.8.0", fakeBinary("0.8.0"));
    installIntoCache(box.cache, "0.10.0", fakeBinary("0.10.0"));
    writeFileSync(join(box.cache, "0.10.0", "notes.txt"), "not ours");
    writeFileSync(join(box.cache, "README"), "not ours either");

    const list = await chaperone(box, offlineUrl(), ["cache"]);
    assert.strictEqual(list.exitCode, 0);
    assert.ok(list.stdout.includes(`Chaperone cache: ${box.cache}`));
    assert.ok(list.stdout.indexOf("0.10.0") < list.stdout.indexOf("0.8.0"));
    assert.ok(list.stdout.includes("2 versions"));

    const one = await chaperone(box, offlineUrl(), ["cache", "clear", "v0.8.0"]);
    assert.ok(one.stdout.includes("Removed Chaperone 0.8.0"));
    assert.strictEqual(existsSync(join(box.cache, "0.8.0")), false);
    assert.deepStrictEqual(cachedFiles(box, "0.10.0"), [ASSET, "notes.txt"]);

    const all = await chaperone(box, offlineUrl(), ["cache", "clear"]);
    assert.strictEqual(all.exitCode, 0);
    assert.deepStrictEqual(cachedFiles(box, "0.10.0"), ["notes.txt"]);
    assert.strictEqual(existsSync(join(box.cache, "README")), true);
  });
});

describe("the hint to pin", () => {
  test("never appears in machine output or when stderr is not a terminal", { timeout: SLOW }, async () => {
    const box = sandbox(null);
    for (const args of [["check"], ["check", "--format", "json"], ["check", "--format", "ai"], ["check", "--quiet"]]) {
      const run = await chaperone(box, offlineUrl(), args);
      assert.strictEqual(run.exitCode, 0);
      assert.ok(!run.stderr.includes("chaperone pin"));
    }
  });

  const SKIP_TTY = !(hasTerminal);
  test("appears once after a text report on a terminal", { skip: SKIP_TTY, timeout: SLOW }, async () => {
    const output = runOnTerminal([process.execPath, CLI], sandbox(null), ["check"]);
    assert.ok(output.includes("PASSED"));
    assert.strictEqual(output.match(/Tip: pin Chaperone for this repository with "chaperone pin"/g)?.length, 1);
  });
});
