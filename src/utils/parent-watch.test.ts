import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { watchParent } from "./parent-watch.ts";

afterEach(cleanupProjects);

describe("watchParent", () => {
  // Real timers: Node 24.0.0's mock timers keep an interval running after clearInterval in its callback.
  test("calls onOrphaned once, after the parent process id changes", async () => {
    let parent = 100;
    let reads = 0;
    let orphaned = 0;
    const readParentPid = () => (reads++, parent);
    const stop = watchParent({ onOrphaned: () => orphaned++, intervalMs: 5, readParentPid, platform: "linux" });
    try {
      await waitFor("a few checks", () => reads >= 4);
      assert.equal(orphaned, 0);
      parent = 1;
      await waitFor("onOrphaned", () => orphaned > 0);
      const readsWhenOrphaned = reads;
      await sleep(50);
      assert.equal(orphaned, 1);
      assert.equal(reads, readsWhenOrphaned);
    } finally {
      stop();
    }
  });

  test("stops watching when asked", async () => {
    let reads = 0;
    const stop = watchParent({
      onOrphaned: () => assert.fail("orphaned after stop"),
      intervalMs: 5,
      readParentPid: () => (reads++, reads),
      platform: "linux",
    });
    stop();
    await sleep(50);
    assert.equal(reads, 1);
  });

  test("does nothing on Windows", () => {
    const stop = watchParent({
      onOrphaned: () => assert.fail("orphaned on Windows"),
      readParentPid: () => assert.fail("read the parent process id on Windows"),
      platform: "win32",
    });
    stop();
  });
});

const CLI = join(import.meta.dirname, "..", "cli.ts");
const ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CHAPERONE_")));

/** Whether `pid` is a running process (a zombie waiting for init to reap it is not). */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== "linux") return true;
  try {
    // The state follows the parenthesised command name: "pid (comm) S ..."
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return false;
  }
}

async function waitFor(what: string, condition: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

describe("an orphaned chaperone check", { skip: process.platform === "win32" }, () => {
  test("stops its tools and exits when only its parent is killed", async () => {
    const tool = `require("node:fs").writeFileSync("tool.pid", String(process.pid)); setInterval(() => {}, 1000);`;
    const cwd = makeProject({
      ".chaperone.json": JSON.stringify({
        version: "1.0.0",
        rules: {
          typescript: { enabled: false },
          eslint: { enabled: false },
          prettier: { enabled: false },
          custom: [
            {
              id: "slow-tool",
              type: "command",
              severity: "error",
              command: process.execPath,
              args: ["-e", tool],
              timeoutMs: 120_000,
            },
          ],
        },
      }),
      // Stands in for a package manager: starts Chaperone and does nothing else.
      "parent.cjs": `
        const { spawn } = require("node:child_process");
        const child = spawn(process.execPath, [${JSON.stringify(CLI)}, "check"], { stdio: "inherit" });
        require("node:fs").writeFileSync("chaperone.pid", String(child.pid));
      `,
    });
    const configHome = makeProject();
    const parent = spawn(process.execPath, ["parent.cjs"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...ENV, XDG_CONFIG_HOME: configHome, CHAPERONE_NO_UPDATE_CHECK: "1" },
    });
    let stderr = "";
    parent.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    parent.stdout.resume();
    // Chaperone inherits the pipes, so they close once it has exited too.
    const pipesClosed = new Promise<void>((resolve) => parent.once("close", () => resolve()));
    let closed = false;
    void pipesClosed.then(() => (closed = true));

    const pids: number[] = [];
    try {
      await waitFor("the tool to start", () => existsSync(join(cwd, "tool.pid")));
      const chaperonePid = Number(readFileSync(join(cwd, "chaperone.pid"), "utf8"));
      const toolPid = Number(readFileSync(join(cwd, "tool.pid"), "utf8"));
      pids.push(chaperonePid, toolPid);
      assert.ok(isRunning(chaperonePid) && isRunning(toolPid));

      parent.kill("SIGKILL");
      await waitFor("chaperone to exit", () => closed);
      assert.match(stderr, /chaperone: stopping: the process that started it has exited\./);
      await waitFor("init to reap chaperone", () => !isRunning(chaperonePid));
      await waitFor("the tool to exit", () => !isRunning(toolPid));
    } finally {
      parent.kill("SIGKILL");
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
  });
});
