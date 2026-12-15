import { afterEach, describe, expect, test } from "bun:test";
import { cleanupProjects } from "./fixtures.ts";
import { fakeBinary, startReleaseServer, type ReleaseServer } from "./fake-releases.ts";

afterEach(cleanupProjects);

describe("startReleaseServer", () => {
  test("stop() returns a promise, so cleanup can wait for it (tsc checks the type)", () => {
    const stop: ReleaseServer["stop"] = () => Promise.resolve();
    const stopped: Promise<void> = stop();
    expect(stopped).toBeInstanceOf(Promise);
  });

  test("once stop() has resolved, the server no longer answers", async () => {
    const server = startReleaseServer({ "1.0.0": { binary: fakeBinary("1.0.0") } });
    const sums = await fetch(`${server.url}/v1.0.0/SHA256SUMS.txt`);
    expect(sums.status).toBe(200);
    await sums.text();

    await server.stop();
    let refused = false;
    try {
      await fetch(`${server.url}/v1.0.0/SHA256SUMS.txt`);
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
  });
});
