import { homedir } from "os";
import { join } from "path";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { fileURLToPath } from "url";
import { VERSION } from "./version.ts";

const CACHE_DIR = join(homedir(), ".chaperone");
// Not update-check.json: the binaries (0.12 and older) keep theirs there, the latest GitHub
// release. A version from npm in that file would have them announce a version with no binary.
const CACHE_FILE = join(CACHE_DIR, "update-check-npm.json");
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const FETCH_TIMEOUT_MS = 3000;
const PACKAGE_NAME = "chaperone-cli";
const REGISTRY_LATEST_URL = `https://registry.npmjs.org/${PACKAGE_NAME}/latest`;

/**
 * Where this Chaperone is installed: in the node_modules of the project it runs in (`project`),
 * in a node_modules no folder above the working directory owns (`global`: npm's, pnpm's or yarn's
 * global folder), or neither (a checkout of this repository, npx's cache).
 */
export type InstallKind = "project" | "global" | "unknown";

export interface UpdateCache {
  lastChecked: number;
  latestVersion: string;
  currentVersion: string;
}

// --- Pure functions ---

const truthy = (value: string | undefined): boolean =>
  value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";

/**
 * The daily update check (a request to the npm registry) and its notice are
 * skipped when CHAPERONE_NO_UPDATE_CHECK is set (to anything but "", "0" or "false")
 * and on CI.
 */
export function isUpdateCheckDisabled(env: Record<string, string | undefined>): boolean {
  return truthy(env["CHAPERONE_NO_UPDATE_CHECK"]) || truthy(env["CI"]);
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string): [number, number, number] => {
    const parts = v.replace(/^v/, "").split(".").map(Number);
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  };

  const [aMajor, aMinor, aPatch] = parse(a);
  const [bMajor, bMinor, bPatch] = parse(b);

  if (aMajor !== bMajor) return aMajor - bMajor;
  if (aMinor !== bMinor) return aMinor - bMinor;
  return aPatch - bPatch;
}

export function evaluateCache(
  cache: UpdateCache | null,
  currentVersion: string,
): { current: string; latest: string } | null {
  if (!cache) return null;
  if (compareSemver(cache.latestVersion, currentVersion) > 0) {
    return { current: currentVersion, latest: cache.latestVersion };
  }
  return null;
}

export function isCacheStale(
  cache: UpdateCache | null,
  ttlMs: number = CACHE_TTL_MS,
): boolean {
  if (!cache) return true;
  return Date.now() - cache.lastChecked > ttlMs;
}

/**
 * How Chaperone was installed, from the path of one of its own files (`modulePath`) and the
 * working directory. The folder holding the first `node_modules` of the path owns the install: a
 * project when the working directory is in it (pnpm's `node_modules/.pnpm/...` included), a global
 * folder when not. npx's cache (`_npx`) and a path without node_modules are `unknown`.
 */
export function installKind(modulePath: string, cwd: string): InstallKind {
  const path = modulePath.replaceAll("\\", "/");
  const at = path.indexOf("/node_modules/");
  if (at === -1 || path.includes("/_npx/")) return "unknown";
  const owner = path.slice(0, at);
  const dir = cwd.replaceAll("\\", "/");
  return dir === owner || dir.startsWith(`${owner}/`) ? "project" : "global";
}

/**
 * The update notice. In a repository that pins its version (`pinned`), installing a newer
 * version changes nothing there, so the notice says how to move the pin instead; where the
 * machine default chose the version (`machineDefault`), how to move the default. Otherwise it
 * gives the npm command for the install (`install`): the devDependency, the global install, or,
 * when that is unknown, the devDependency with a word on the global one.
 */
export function formatUpdateNotice(
  current: string,
  latest: string,
  options: { pinned?: boolean; machineDefault?: boolean; install?: InstallKind } = {}
): string {
  const yellow = "\x1b[33m";
  const cyan = "\x1b[36m";
  const bold = "\x1b[1m";
  const reset = "\x1b[0m";

  const move = (what: string, command: string, after = ""): [string, string] => [
    `${what}: ${command}${after}`,
    `${what}: ${cyan}${command}${reset}${after}`,
  ];
  const upgrade = (): [string, string] => {
    const install = options.install ?? "unknown";
    if (install === "global") return move("Upgrade", `npm i -g ${PACKAGE_NAME}@latest`);
    return move("Upgrade", `npm i -D ${PACKAGE_NAME}@latest`, install === "unknown" ? " (-g if installed globally)" : "");
  };
  const lines: Array<[plain: string, styled: string]> = [
    [`Update available: ${current} → ${latest}`, `Update available: ${current} → ${bold}${cyan}${latest}${reset}`],
    options.pinned
      ? move(`This repository pins ${current}`, `chaperone pin ${latest}`)
      : options.machineDefault
        ? move(`The machine default is ${current}`, `chaperone default ${latest}`)
        : upgrade(),
  ];
  const width = Math.max(39, ...lines.map(([plain]) => plain.length));

  return [
    "",
    `${yellow}╭${"─".repeat(width + 2)}╮${reset}`,
    ...lines.map(([plain, styled]) => `${yellow}│${reset} ${styled}${" ".repeat(width - plain.length)} ${yellow}│${reset}`),
    `${yellow}╰${"─".repeat(width + 2)}╯${reset}`,
    "",
  ].join("\n");
}

// --- I/O functions ---

export function readCache(): UpdateCache | null {
  try {
    const data = readFileSync(CACHE_FILE, "utf-8");
    const parsed = JSON.parse(data);
    if (
      typeof parsed.lastChecked === "number" &&
      typeof parsed.latestVersion === "string" &&
      typeof parsed.currentVersion === "string"
    ) {
      // SAFETY: checked just above: the three fields of UpdateCache have their types (any other
      // field stays on it, as in 1.x).
      return parsed as UpdateCache;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeCache(data: UpdateCache): void {
  try {
    if (!existsSync(CACHE_DIR)) {
      mkdirSync(CACHE_DIR, { recursive: true });
    }
    writeFileSync(CACHE_FILE, JSON.stringify(data), "utf-8");
  } catch {
    // Silent failure — never crash the CLI
  }
}

export async function fetchLatestVersion(): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    const response = await fetch(REGISTRY_LATEST_URL, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });

    clearTimeout(timeout);

    if (!response.ok) return null;

    // The registry's document for the version under the `latest` tag: its `version` field.
    const data: unknown = await response.json();
    if (typeof data !== "object" || data === null || !("version" in data)) return null;
    return typeof data.version === "string" && data.version !== "" ? data.version : null;
  } catch {
    return null;
  }
}

// --- Entry points ---

export function getUpdateNotification(options: { pinned?: boolean; machineDefault?: boolean } = {}): string | null {
  const cache = readCache();
  const update = evaluateCache(cache, VERSION);
  if (!update) return null;
  const install = installKind(fileURLToPath(import.meta.url), process.cwd());
  return formatUpdateNotice(update.current, update.latest, { ...options, install });
}

export async function refreshUpdateCache(): Promise<void> {
  const cache = readCache();
  if (!isCacheStale(cache)) return;

  const latestVersion = await fetchLatestVersion();
  if (!latestVersion) return;

  writeCache({
    lastChecked: Date.now(),
    latestVersion,
    currentVersion: VERSION,
  });
}
