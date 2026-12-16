import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects } from "./fixtures.ts";
import { fakeBinary, startReleaseServer, type ReleaseServer } from "./fake-releases.ts";

afterEach(cleanupProjects);

describe("startReleaseServer", () => {
  test("stop() returns a promise, so cleanup can wait for it (tsc checks the type)", () => {
    const stop: ReleaseServer["stop"] = () => Promise.resolve();
    const stopped: Promise<void> = stop();
    assert.ok(stopped instanceof Promise);
  });

  test("once stop() has resolved, the server no longer answers", async () => {
    const server = await startReleaseServer({ "1.0.0": { binary: fakeBinary("1.0.0") } });
    try {
      const sums = await fetch(`${server.url}/v1.0.0/SHA256SUMS.txt`);
      assert.strictEqual(sums.status, 200);
      await sums.text();
    } finally {
      // Stopped even when an assertion fails: a server left listening keeps the test runner alive.
      await server.stop();
    }
    let refused = false;
    try {
      await fetch(`${server.url}/v1.0.0/SHA256SUMS.txt`);
    } catch {
      refused = true;
    }
    assert.strictEqual(refused, true);
  });
});
