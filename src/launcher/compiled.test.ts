/**
 * The launcher inside a compiled binary (`bun build --compile --minify --bytecode`), where the lazy
 * imports and execve run the way users run them. Skipped unless CHAPERONE_TEST_BINARY names a
 * built binary; CI sets it after `npm run build`:
 *
 *   npm run build && CHAPERONE_TEST_BINARY=bin/chaperone-darwin-arm64 node --test src/launcher/compiled.test.ts
 *
 * As in launcher.test.ts, releases come from a local server and the cache is a temporary directory.
 */

import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../testing/assert.ts";
import { readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupProjects, makeProject, writeFiles } from "../testing/fixtures.ts";
import { FAKE_BACKPACK, REGISTERED_IN_MAP, REGISTERED_SCHEMAS, RESERVED_NAMES } from "../testing/backbase-fixtures.ts";
import {
  ASSET,
  cachedFiles,
  fakeBinary,
  machineConfigPath,
  offlineUrl,
  report,
  runChaperone,
  sandbox,
  startReleaseServer,
  type ReleaseServer,
  type Run,
  type RunOptions,
  type Sandbox,
} from "../testing/fake-releases.ts";

const BINARY = process.env["CHAPERONE_TEST_BINARY"] ? resolve(process.env["CHAPERONE_TEST_BINARY"]) : null;
const SKIP_COMPILED = !(BINARY && process.platform !== "win32");
const SLOW = 20_000;

for (const fixture of [
  {
    rule: RESERVED_NAMES,
    files: { ...FAKE_BACKPACK, "src/components/Button.tsx": "export const Button = () => <button />;" },
    symbol: "Button",
  },
  {
    rule: REGISTERED_IN_MAP,
    files: { ...REGISTERED_SCHEMAS, "src/components/component-list.ts": "export default {};" },
    symbol: "hero",
  },
]) {
  test(`the compiled binary checks ${fixture.rule.type} without TypeScript installed in the fixture`, { skip: SKIP_COMPILED, timeout: SLOW }, async () => {
    const box = sandbox(null, { rules: { custom: [fixture.rule] } });
    writeFiles(box.project, fixture.files);
    const result = await run(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(result.exitCode, 1);
    const output = JSON.parse(result.stdout);
    assert.strictEqual(output.results.length, 1);
    assertMatchObject(output.results[0], {
      rule: `${fixture.rule.type}/${fixture.rule.id}`,
      context: { symbol: fixture.symbol },
    });
  });

  test(`the compiled binary preserves ${fixture.rule.type} baseline entries on rule errors`, { skip: SKIP_COMPILED, timeout: SLOW }, async () => {
    const box = sandbox(null, { rules: { custom: [fixture.rule] } });
    writeFiles(box.project, fixture.files);
    assert.strictEqual((await run(box, offlineUrl(), ["baseline"])).exitCode, 0);
    assert.strictEqual((await run(box, offlineUrl(), ["check", "--format", "json"])).exitCode, 0);
    const path = join(box.project, ".chaperone-baseline.json");
    const before = readFileSync(path, "utf8");
    if (fixture.rule.type === "reserved-names") {
      rmSync(join(box.project, "node_modules/@ef-global/backpack"), { recursive: true });
    } else {
      writeFiles(box.project, { "src/components/component-list.ts": "export default { hero: ;" });
    }
    assert.strictEqual((await run(box, offlineUrl(), ["baseline", "--allow-growth"])).exitCode, 2);
    assert.strictEqual(readFileSync(path, "utf8"), before);
    const checked = await run(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(checked.exitCode, 1);
    const output = JSON.parse(checked.stdout);
    assert.deepStrictEqual(output.baseline.stale, []);
    assert.deepStrictEqual(output.baseline.unverified, JSON.parse(before).entries);
  });
}

const servers: ReleaseServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  cleanupProjects();
});

function run(box: Sandbox, url: string, args: string[], options: RunOptions = {}): Promise<Run> {
  return runChaperone([BINARY!], box, url, args, options);
}

/** The binary's own version, from `--version` where no config pins anything. */
async function binaryVersion(): Promise<string> {
  const empty = { project: makeProject(), cache: makeProject(), home: makeProject() };
  const line = (await run(empty, offlineUrl(), ["--version"])).stdout.trim();
  const match = /^chaperone v(\S+)$/.exec(line);
  if (!match) throw new Error(`unexpected --version output: ${line}`);
  return match[1]!;
}

describe("the compiled binary", () => {
  test("downloads, verifies and runs a pinned version, passing arguments and the exit code through", { skip: SKIP_COMPILED, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const server = await startReleaseServer({ "0.8.0": { binary: fakeBinary("0.8.0") } });
    servers.push(server);

    const result = await run(box, server.url, ["check", "--format", "json", "two words"], { env: { FAKE_EXIT: "2" } });

    assert.ok(result.stderr.includes(`verified ${ASSET} 0.8.0`));
    assert.strictEqual(result.exitCode, 2);
    assertMatchObject(report(result), { label: "0.8.0", argv: ["check", "--format", "json", "two words"] });
    // exec: the pinned binary took over the launcher's process
    assert.strictEqual(report(result).pid, result.pid);
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), [ASSET]);

    const version = await run(box, offlineUrl(), ["--version"]);
    assert.ok(version.stdout.startsWith("chaperone v0.8.0 (pinned in .chaperone.json, launched by v"));
  });

  test("refuses a download whose checksum does not match", { skip: SKIP_COMPILED, timeout: SLOW }, async () => {
    const box = sandbox("0.8.0");
    const server = await startReleaseServer({ "0.8.0": { binary: fakeBinary("0.8.0"), sums: `${"f".repeat(64)}  ${ASSET}\n` } });
    servers.push(server);
    const result = await run(box, server.url, ["check"]);
    assert.strictEqual(result.exitCode, 2);
    assert.ok(result.stderr.includes("does not match SHA256SUMS.txt"));
    assert.deepStrictEqual(cachedFiles(box, "0.8.0"), []);
  });

  test("runs its own check when the repository pins nothing", { skip: SKIP_COMPILED, timeout: SLOW }, async () => {
    const result = await run(sandbox(null), offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(result.exitCode, 0);
    assert.strictEqual(JSON.parse(result.stdout).success, true);
  });

  test("sets a machine default, then runs it where nothing is pinned", { skip: SKIP_COMPILED, timeout: SLOW }, async () => {
    const box = sandbox(null);
    const server = await startReleaseServer({ "0.8.0": { binary: fakeBinary("0.8.0") } });
    servers.push(server);

    const set = await run(box, server.url, ["default", "0.8.0"]);
    assert.strictEqual(set.exitCode, 0);
    assert.ok(set.stderr.includes(`verified ${ASSET} 0.8.0`));
    assert.deepStrictEqual(JSON.parse(readFileSync(machineConfigPath(box), "utf-8")), { defaultVersion: "0.8.0" });

    const result = await run(box, offlineUrl(), ["check", "two words"], { env: { FAKE_EXIT: "1" } });
    assert.strictEqual(result.exitCode, 1);
    assertMatchObject(report(result), { label: "0.8.0", argv: ["check", "two words"], pid: result.pid });

    const version = await run(box, offlineUrl(), ["--version"]);
    assert.ok(version.stdout.startsWith("chaperone v0.8.0 (machine default in ~/.config/chaperone/config.json, launched by v"));
  });

  test("pins its own version", { skip: SKIP_COMPILED, timeout: SLOW }, async () => {
    const box = sandbox(null);
    const version = await binaryVersion();
    const result = await run(box, offlineUrl(), ["pin"]);
    assert.strictEqual(result.exitCode, 0);
    assert.strictEqual(JSON.parse(readFileSync(join(box.project, ".chaperone.json"), "utf-8")).chaperoneVersion, version);
    // Pinned to itself: it runs its own check, with no download
    const check = await run(box, offlineUrl(), ["check", "--format", "json"]);
    assert.strictEqual(JSON.parse(check.stdout).success, true);
  });
});
