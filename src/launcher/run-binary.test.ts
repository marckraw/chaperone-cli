/**
 * The spawn path (Windows has no exec), exercised here on any platform with a fake binary, and the
 * check made before exec.
 */

import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { fakeBinary, installIntoCache } from "../testing/fake-releases.ts";
import { exitLikeChild, launchMode, signalHandling, spawnBinary, whyNotRunnable } from "./run-binary.ts";

const SKIP_POSIX = process.platform === "win32";

afterEach(cleanupProjects);

function fake(): string {
  return installIntoCache(join(makeProject(), "cache"), "0.8.0", fakeBinary("0.8.0"));
}

describe("spawnBinary", () => {
  test("reports the child's exit code, 2 included", { skip: SKIP_POSIX }, async () => {
    const binary = fake();
    for (const code of [0, 2, 7]) {
      const env = { ...process.env, FAKE_SILENT: "1", FAKE_EXIT: String(code) };
      assert.deepStrictEqual(await spawnBinary(binary, ["check"], env), { exitCode: code });
    }
  });

  test("reports the signal that ended the child", { skip: SKIP_POSIX }, async () => {
    const outcome = await spawnBinary(fake(), [], { ...process.env, FAKE_SILENT: "1", FAKE_MODE: "kill-self" });
    assert.deepStrictEqual(outcome, { signal: "SIGTERM" });
  });

  test("outside Windows, forwards a signal sent to the launcher, then stops listening", { skip: SKIP_POSIX }, async () => {
    const before = process.listenerCount("SIGTERM");
    const running = spawnBinary(fake(), [], { ...process.env, FAKE_SILENT: "1", FAKE_MODE: "sleep" }, "linux");
    await sleep(300);
    assert.strictEqual(process.listenerCount("SIGTERM"), before + 1);
    process.emit("SIGTERM", "SIGTERM");
    assert.deepStrictEqual(await running, { signal: "SIGTERM" });
    assert.strictEqual(process.listenerCount("SIGTERM"), before);
  });

  test("on Windows, survives Ctrl-C without passing it on: the child gets it from the console", { skip: SKIP_POSIX }, async () => {
    const before = process.listenerCount("SIGINT");
    const env = { ...process.env, FAKE_SILENT: "1", FAKE_MODE: "sleep", FAKE_SLEEP_MS: "800", FAKE_EXIT: "3" };
    const running = spawnBinary(fake(), [], env, "win32");
    await sleep(300);
    assert.strictEqual(process.listenerCount("SIGINT"), before + 1);
    process.emit("SIGINT", "SIGINT");
    // Not killed: the child ran to its own end, and its exit code is the outcome
    assert.deepStrictEqual(await running, { exitCode: 3 });
    assert.strictEqual(process.listenerCount("SIGINT"), before);
  });
});

describe("signalHandling", () => {
  test("forwards outside Windows, and only swallows console signals on Windows", () => {
    assert.deepStrictEqual(signalHandling("linux"), { forward: ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"], swallow: [] });
    assert.ok(signalHandling("darwin").forward.includes("SIGINT"));
    assert.deepStrictEqual(signalHandling("win32"), { forward: [], swallow: ["SIGINT", "SIGBREAK", "SIGHUP"] });
  });
});

describe("exitLikeChild", () => {
  test("returns the child's exit code", () => {
    assert.strictEqual(exitLikeChild({ exitCode: 2 }), 2);
    assert.strictEqual(exitLikeChild({ exitCode: 0 }), 0);
  });

  test("on Windows, reports a signal as 128 + its number instead of killing itself (exit code 1)", () => {
    assert.strictEqual(exitLikeChild({ signal: "SIGINT" }, "win32"), 130);
    assert.strictEqual(exitLikeChild({ signal: "SIGTERM" }, "win32"), 143);
  });
});

describe("whyNotRunnable", () => {
  test("passes an executable file", { skip: SKIP_POSIX }, () => {
    assert.strictEqual(whyNotRunnable(fake()), null);
  });

  test("explains a missing file, a directory and a file without the execute bit", { skip: SKIP_POSIX }, () => {
    const root = makeProject();
    assert.ok(whyNotRunnable(join(root, "missing"))!.includes("ENOENT"));
    mkdirSync(join(root, "dir"));
    assert.strictEqual(whyNotRunnable(join(root, "dir")), "it is not a file");
    const binary = fake();
    chmodSync(binary, 0o644);
    assert.ok(whyNotRunnable(binary)!.includes("EACCES"));
    // Windows has no execute bit to check
    assert.strictEqual(whyNotRunnable(binary, "win32"), null);
  });
});

describe("launchMode", () => {
  test("execs where the platform can, and spawns on Windows", () => {
    assert.strictEqual(launchMode(), process.platform === "win32" ? "spawn" : "exec");
  });
});
