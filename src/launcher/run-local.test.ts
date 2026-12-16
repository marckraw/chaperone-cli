import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { exitLikeChild, runLocalCli, signalHandling } from "./run-local.ts";

afterEach(cleanupProjects);

describe("signalHandling", () => {
  test("forwards POSIX signals and swallows Windows console signals", () => {
    for (const platform of ["linux", "darwin"]) {
      assert.deepEqual(signalHandling(platform), { forward: ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"], swallow: [] });
    }
    assert.deepEqual(signalHandling("win32"), { forward: [], swallow: ["SIGINT", "SIGBREAK", "SIGHUP"] });
  });
});

describe("exitLikeChild", () => {
  test("returns the child's exit code", () => {
    assert.equal(exitLikeChild({ exitCode: 2 }), 2);
    assert.equal(exitLikeChild({ exitCode: 0 }), 0);
  });

  test("Windows returns 128 plus the signal number without signaling itself", (t) => {
    const kill = t.mock.method(process, "kill", () => {
      assert.fail("the launcher tried to signal itself");
    });
    assert.equal(exitLikeChild({ signal: "SIGINT" }, "win32"), 130);
    assert.equal(exitLikeChild({ signal: "SIGTERM" }, "win32"), 143);
    assert.equal(kill.mock.callCount(), 0);
  });
});

describe("runLocalCli", () => {
  test("forwards SIGTERM to the child and removes its listeners", { skip: process.platform === "win32" }, async () => {
    const cwd = makeProject({ "cli.cjs": "setTimeout(() => { process.exitCode = 17; }, 3000);" });
    const { forward } = signalHandling(process.platform);
    const before = forward.map((signal) => process.listenerCount(signal));
    const running = runLocalCli(join(cwd, "cli.cjs"), [], process.env);
    assert.deepEqual(forward.map((signal) => process.listenerCount(signal)), before.map((count) => count + 1));
    process.emit("SIGTERM", "SIGTERM");
    assert.deepEqual(await running, { signal: "SIGTERM" });
    assert.deepEqual(forward.map((signal) => process.listenerCount(signal)), before);
  });

  test("Windows leaves Ctrl-C delivery to the console and removes the listener", async () => {
    const cwd = makeProject({ "cli.cjs": "process.exitCode = 3;" });
    const before = process.listenerCount("SIGINT");
    const running = runLocalCli(join(cwd, "cli.cjs"), [], process.env, "win32");
    assert.equal(process.listenerCount("SIGINT"), before + 1);
    process.emit("SIGINT", "SIGINT");
    assert.deepEqual(await running, { exitCode: 3 });
    assert.equal(process.listenerCount("SIGINT"), before);
  });
});
