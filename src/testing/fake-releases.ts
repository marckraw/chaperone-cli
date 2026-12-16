/** Fake releases for the legacy install script and compiled-binary tests. */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { resolveMachineConfigPath } from "../launcher/paths.ts";
import { makeProject } from "./fixtures.ts";

/**
 * The release asset for a platform, as `build.ts` names it, or null when no binary is published
 * for that platform.
 */
export function releaseAsset(platform: string, arch: string): string | null {
  const os = platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : platform === "win32" ? "windows" : null;
  const cpu = arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : null;
  if (!os || !cpu || (os === "windows" && cpu !== "x64")) return null;
  return `chaperone-${os}-${cpu}${os === "windows" ? ".exe" : ""}`;
}

/** This machine's release asset name. */
export const ASSET = releaseAsset(process.platform, process.arch) ?? "chaperone-unsupported";

export interface FakeReport {
  label: string;
  argv: string[];
  cwd: string;
  pid: number;
  launched: string | null;
  noUpdateCheck: string | null;
  passthrough: string | null;
}

const PROGRAM = `
const report = {
  label: process.env.FAKE_LABEL,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  pid: process.pid,
  launched: process.env.CHAPERONE_LAUNCHED ?? null,
  noUpdateCheck: process.env.CHAPERONE_NO_UPDATE_CHECK ?? null,
  passthrough: process.env.FAKE_PASSTHROUGH ?? null,
};
require("node:fs").writeSync(1, JSON.stringify(report) + "\\n");
process.exit(Number(process.env.FAKE_EXIT ?? "0"));
`;

let programPath: string | null = null;

/** The fake's program, in a temporary directory that cleanupProjects() removes after each test. */
function fakeProgram(): string {
  if (!programPath || !existsSync(programPath)) {
    programPath = join(makeProject({ "fake-chaperone.js": PROGRAM }), "fake-chaperone.js");
  }
  return programPath;
}

/** The bytes of a fake release binary for `label` (each label hashes differently). */
export function fakeBinary(label: string): string {
  return `#!/bin/sh\n# fake chaperone ${label}\nFAKE_LABEL='${label}' exec '${process.execPath}' '${fakeProgram()}' "$@"\n`;
}

export const sha256 = (content: string | Uint8Array) => createHash("sha256").update(content).digest("hex");

export interface FakeRelease {
  /** The binary for this machine */
  binary: string;
  /** SHA256SUMS.txt (default: the binary's real checksum) */
  sums?: string;
}

export interface ReleaseServer {
  url: string;
  /** Paths requested, in order */
  requests: string[];
  /** Stop the server, closing open connections; resolves once it has stopped */
  stop(): Promise<void>;
}

/** Serve releases as GitHub lays them out: `/v<version>/SHA256SUMS.txt` and `/v<version>/<asset>`. */
export async function startReleaseServer(releases: Record<string, FakeRelease>): Promise<ReleaseServer> {
  const requests: string[] = [];

  const answer = (path: string, response: ServerResponse): void => {
    requests.push(path);
    const send = (body: string, status = 200) => {
      response.writeHead(status).end(body);
    };
    const match = /^\/v([^/]+)\/([^/]+)$/.exec(path);
    const release = match ? releases[match[1]!] : undefined;
    if (!match || !release) return send("Not Found", 404);

    if (match[2] === "SHA256SUMS.txt") {
      return send(release.sums ?? `${sha256(release.binary)}  ${ASSET}\n${"0".repeat(64)}  chaperone-other-os\n`);
    }
    if (match[2] !== ASSET) return send("Not Found", 404);

    return send(release.binary);
  };

  const server = createServer((request, response) => {
    answer(new URL(request.url ?? "/", "http://127.0.0.1").pathname, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  // SAFETY: a server listening on a TCP host and port has an AddressInfo address (not a pipe
  // name, not null once listening).
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/**
 * A URL where nothing listens: the network is down. Port 1 is privileged, so no test server
 * (here or in a test run going on at the same time) can be listening there, and a connection is
 * refused at once. (A port freed by a stopped server could be taken again before it is used.)
 */
export function offlineUrl(): string {
  return "http://127.0.0.1:1";
}

/** A project, with a cache and a home of its own. */
export interface Sandbox {
  project: string;
  cache: string;
  home: string;
}

/** A project pinning `pin` (or nothing), with an empty cache and home of its own. */
export function sandbox(pin: string | null = "0.8.0", extra: Record<string, unknown> = {}): Sandbox {
  const config = { ...(pin === null ? {} : { chaperoneVersion: pin }), version: "1.0.0", rules: { custom: [] }, ...extra };
  return {
    project: makeProject({ ".chaperone.json": `${JSON.stringify(config, null, 2)}\n` }),
    cache: makeProject(),
    home: makeProject(),
  };
}

export interface Run {
  exitCode: number | null;
  signalCode: string | null;
  pid: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Kill the run after this long (default 10 s), so a regression cannot leave it running */
  killAfterMs?: number;
}

/**
 * The environment of a run in a sandbox: HOME, the cache and the machine config file are the
 * sandbox's, releases come from `url`, the update check is off, and no CHAPERONE_*, FAKE_* or
 * XDG_* variable leaks in from the test's own environment (a machine default included).
 */
/** Not passed into a sandbox: where caches and configs live, and colour settings (Node warns when both are set). */
const SANDBOX_DROPS = new Set(["XDG_CACHE_HOME", "XDG_CONFIG_HOME", "NO_COLOR", "FORCE_COLOR"]);

export function sandboxEnv(box: Sandbox, url: string, extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("CHAPERONE_") && !key.startsWith("FAKE_") && !SANDBOX_DROPS.has(key)) {
      env[key] = value;
    }
  }
  return Object.assign(env, {
    // Node's own warnings are not Chaperone's output: Node 24.0 and 24.1 still call type stripping
    // experimental, and tests read stderr for what Chaperone says.
    NODE_OPTIONS: [process.env["NODE_OPTIONS"], "--disable-warning=ExperimentalWarning"].filter(Boolean).join(" "),
    HOME: box.home,
    // Windows reads the machine config from %APPDATA%
    APPDATA: join(box.home, "AppData", "Roaming"),
    CHAPERONE_CACHE_DIR: box.cache,
    CHAPERONE_RELEASES_URL: url,
    CHAPERONE_NO_UPDATE_CHECK: "1",
    ...extra,
  });
}

/** The sandbox's machine config file: `<home>/.config/chaperone/config.json` outside Windows. */
export function machineConfigPath(box: Sandbox): string {
  return resolveMachineConfigPath({ env: sandboxEnv(box, ""), platform: process.platform, home: box.home });
}

/**
 * Run a chaperone (`command`: this checkout's launcher, or a compiled binary) in a sandbox (see
 * {@link sandboxEnv}).
 */
export async function runChaperone(
  command: readonly string[],
  box: Sandbox,
  url: string,
  args: string[],
  options: RunOptions = {}
): Promise<Run> {
  const env = sandboxEnv(box, url, options.env);

  return runProcess([...command, ...args], {
    cwd: options.cwd ?? box.project,
    env,
    killAfterMs: options.killAfterMs,
  });
}

/**
 * Run `argv` with piped stdout and stderr, and report how it ended and what it printed.
 * The timeout stops regressions from leaving the process running.
 */
export async function runProcess(
  argv: readonly string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; killAfterMs?: number } = {}
): Promise<Run> {
  const [program, ...args] = argv;
  const child = spawn(program!, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });
  // On the deadline the pipes are closed too: a descendant still holding them would otherwise keep
  // "close" from firing.
  const deadline = setTimeout(() => {
    child.kill("SIGKILL");
    child.stdout.destroy();
    child.stderr.destroy();
  }, options.killAfterMs ?? 10_000);

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });

  let ended: [number | null, NodeJS.Signals | null];
  try {
    ended = await new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve([code, signal]));
    });
  } finally {
    clearTimeout(deadline);
  }
  const [exitCode, signalCode] = ended;
  return { exitCode, signalCode, pid: child.pid ?? -1, stdout, stderr };
}

/** The fake binary's report: the first line it printed. */
// oxlint-disable-next-line typescript/no-unsafe-return -- compatibility: kept as in 1.x; the input is not validated here (the fake binary's own JSON line)
export const report = (run: Run): FakeReport => JSON.parse(run.stdout.trim().split("\n")[0]!);

/** The files in a sandbox cache's directory for `version`. */
export const cachedFiles = (box: Sandbox, version: string): string[] =>
  existsSync(join(box.cache, version)) ? readdirSync(join(box.cache, version)).sort() : [];
