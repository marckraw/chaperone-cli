/**
 * scripts/install.sh against a local release server. HOME is a temporary directory, so the
 * script's fallback to ~/.local/bin can never reach a real installation, and CI is unset unless a
 * test sets it.
 */

import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { ASSET, fakeBinary, runProcess, startReleaseServer, type ReleaseServer } from "../testing/fake-releases.ts";
import { which } from "../utils/which.ts";

const SCRIPT = join(import.meta.dirname, "..", "..", "scripts", "install.sh");
const hasCurl = which("curl") !== null && process.platform !== "win32";
const SKIP_SCRIPT = !(hasCurl);
// Each test starts several processes: give a slow CI runner room.
const SLOW = 20_000;
/** As on a CI runner, where a pin from before 0.10 is installed as it is. */
const ON_CI = { CI: "true" };

const servers: ReleaseServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  cleanupProjects();
});

async function install(cwd: string, args: string[], env: Record<string, string> = {}) {
  const server = await startReleaseServer({
    "0.10.0": { binary: fakeBinary("0.10.0") },
    "0.8.0": { binary: fakeBinary("0.8.0") },
    "0.7.1": { binary: fakeBinary("0.7.1") },
  });
  servers.push(server);
  const installDir = makeProject();
  const { exitCode, stdout, stderr } = await runProcess(["sh", SCRIPT, "--install-dir", installDir, ...args], {
    cwd,
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: makeProject(), CHAPERONE_RELEASES_URL: server.url, ...env },
    killAfterMs: SLOW,
  });
  const installed = () => readFileSync(join(installDir, "chaperone"), "utf-8");
  return { exitCode, stdout, stderr, installed, requests: server.requests };
}

const project = (config: string) => makeProject({ ".chaperone.json": config });

describe("install.sh --version pinned", () => {
  test("installs the version .chaperone.json pins", { skip: SKIP_SCRIPT, timeout: SLOW }, async () => {
    const cwd = project('{\n  "chaperoneVersion": "0.10.0",\n  "version": "1.0.0"\n}\n');
    const run = await install(cwd, ["--version", "pinned"]);
    assert.strictEqual(run.stderr, "");
    assert.strictEqual(run.exitCode, 0);
    assert.ok(run.stdout.includes("Installing chaperone v0.10.0 (pinned in .chaperone.json)"));
    assert.strictEqual(run.installed(), fakeBinary("0.10.0"));
    assert.deepStrictEqual(run.requests, ["/v0.10.0/SHA256SUMS.txt", `/v0.10.0/${ASSET}`]);
  });

  test("CHAPERONE_VERSION=pinned, a v-prefixed pin, and a key split from its value", { skip: SKIP_SCRIPT, timeout: SLOW }, async () => {
    const cwd = project('{ "version": "1.0.0",\n  "chaperoneVersion":\n    "v0.10.0" }');
    const run = await install(cwd, [], { CHAPERONE_VERSION: "pinned" });
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(run.installed(), fakeBinary("0.10.0"));
  });

  test("--config reads another file", { skip: SKIP_SCRIPT, timeout: SLOW }, async () => {
    const cwd = project('{ "chaperoneVersion": "0.8.0" }');
    writeFileSync(join(cwd, "ci.json"), '{ "chaperoneVersion": "0.10.0" }');
    const run = await install(cwd, ["--version", "pinned", "--config", "ci.json"]);
    assert.strictEqual(run.exitCode, 0);
    assert.ok(run.stdout.includes("(pinned in ci.json)"));
    assert.strictEqual(run.installed(), fakeBinary("0.10.0"));
  });

  test("outside CI, refuses a pin older than 0.10: it has no launcher, and would run in every repository", { skip: SKIP_SCRIPT, timeout: SLOW }, async () => {
    const run = await install(project('{ "chaperoneVersion": "0.8.0" }'), ["--version", "pinned"]);
    assert.strictEqual(run.exitCode, 1);
    assert.ok(run.stderr.includes("Not installing chaperone 0.8.0: it predates version pinning"));
    assert.ok(run.stderr.includes("To install 0.8.0 here anyway: --version 0.8.0"));
    assert.deepStrictEqual(run.requests, []);
  });

  test("in CI, installs a pin older than 0.10 as it is, with a note", { skip: SKIP_SCRIPT, timeout: SLOW }, async () => {
    const run = await install(project('{ "chaperoneVersion": "v0.7.1" }'), ["--version", "pinned"], ON_CI);
    assert.strictEqual(run.exitCode, 0);
    assert.ok(run.stdout.includes("Note: chaperone v0.7.1 predates version pinning"));
    assert.strictEqual(run.installed(), fakeBinary("0.7.1"));
  });

  test("fails without a pin, with an invalid pin, with two pins, or without a config", { skip: SKIP_SCRIPT, timeout: SLOW }, async () => {
    const noPin = await install(project('{ "version": "1.0.0" }'), ["--version", "pinned"]);
    assert.strictEqual(noPin.exitCode, 1);
    assert.ok(noPin.stderr.includes('has no "chaperoneVersion"'));
    assert.ok(noPin.stderr.includes("npm i -D chaperone-cli"));

    const range = await install(project('{ "chaperoneVersion": "^0.8.0" }'), ["--version", "pinned"]);
    assert.strictEqual(range.exitCode, 1);
    assert.ok(range.stderr.includes('is "^0.8.0", not an exact version'));

    // A pre-release the launcher would refuse is refused here too
    const prerelease = await install(project('{ "chaperoneVersion": "0.10.0-rc..1" }'), ["--version", "pinned"]);
    assert.strictEqual(prerelease.exitCode, 1);
    assert.ok(prerelease.stderr.includes("not an exact version"));

    const twoPins = await install(
      project('{ "chaperoneVersion": "0.10.0", "project": { "chaperoneVersion": "0.8.0" } }'),
      ["--version", "pinned"]
    );
    assert.strictEqual(twoPins.exitCode, 1);
    assert.ok(twoPins.stderr.includes('has 2 "chaperoneVersion" keys'));

    const missing = await install(makeProject(), ["--version", "pinned"]);
    assert.strictEqual(missing.exitCode, 1);
    assert.ok(missing.stderr.includes(".chaperone.json not found"));
    assert.deepStrictEqual(missing.requests, []);
  });

  test("an explicit version still wins, also one older than 0.10", { skip: SKIP_SCRIPT, timeout: SLOW }, async () => {
    const run = await install(project('{ "chaperoneVersion": "0.10.0" }'), ["--version", "0.7.1"]);
    assert.strictEqual(run.exitCode, 0);
    assert.strictEqual(run.installed(), fakeBinary("0.7.1"));
  });
});
