/**
 * Golden runs: record what `chaperone check --format json` answers in real repositories, then compare
 * two recordings. Built for the Node port (MAR-6001): record with today's Chaperone, record again with
 * the port, and every difference is a behaviour change to explain or fix.
 *
 *   node tools/golden-runs.ts record --out <dir> --chaperone "<command>" <repo-dir>...
 *   node tools/golden-runs.ts compare <before-dir> <after-dir>
 *
 * `--chaperone` is how to start Chaperone, split on spaces: `node /path/to/chaperone/src/cli.ts`, later
 * `node /path/to/chaperone/dist/cli.js`. Each repository runs as a user would run it, from its root,
 * with CHAPERONE_IGNORE_PIN=1 (run this checkout regardless of the repository's local install or pin) and
 * CHAPERONE_NO_UPDATE_CHECK=1. Install each repository's dependencies first: command rules run its
 * own scripts.
 *
 * Saved per repository: its commit, the exit code, stdout as JSON, and stderr. Only what changes from
 * run to run is normalized: `duration` fields, the repository's absolute path, and `Node.js vX.Y.Z`
 * in stack traces. Everything else, order included, must match. Recordings name real repositories:
 * keep them out of this public repository.
 *
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isMain } from "./is-main.ts";

/** A JSON value, as `JSON.parse` gives it. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

interface Recording {
  repo: string;
  commit: string;
  chaperone: string;
  exitCode: number | null;
  wallMs: number;
  stdout: Json;
  stderr: string;
}

const REPO_ROOT = "<repo>";

export function normalize(value: Json, root: string): Json {
  if (typeof value === "string") {
    return value.split(root).join(REPO_ROOT).replace(/Node\.js v\d+\.\d+\.\d+/g, "Node.js <version>");
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalize(item, root));
  }
  if (value !== null && typeof value === "object") {
    const out: { [key: string]: Json } = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === "duration" || key === "durationMs") continue;
      out[key] = normalize(item, root);
    }
    return out;
  }
  return value;
}

function parseStdout(text: string): Json {
  try {
    const parsed: Json = JSON.parse(text);
    return parsed;
  } catch {
    return { notJson: text };
  }
}

function record(outDir: string, command: string[], repos: string[]): void {
  mkdirSync(outDir, { recursive: true });
  const [program, ...baseArgs] = command;
  if (!program) throw new Error("--chaperone is empty");

  for (const repoArg of repos) {
    const root = resolve(repoArg);
    const name = basename(root);
    const head = existsSync(root) && statSync(root).isDirectory()
      ? spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" })
      : null;
    if (head?.status !== 0) {
      console.error(`${repoArg}: not a git repository, skipped`);
      continue;
    }
    const commit = head.stdout.trim();
    const started = performance.now();
    const run = spawnSync(program, [...baseArgs, "check", "--format", "json"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 512 * 1024 * 1024,
      env: { ...process.env, CHAPERONE_IGNORE_PIN: "1", CHAPERONE_NO_UPDATE_CHECK: "1" },
    });
    const wallMs = Math.round(performance.now() - started);
    const recording: Recording = {
      repo: name,
      commit,
      chaperone: command.join(" "),
      exitCode: run.status,
      wallMs,
      stdout: normalize(parseStdout(run.stdout), root),
      stderr: String(normalize(run.stderr, root)),
    };
    writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(recording, null, 1)}\n`);
    console.log(`${name.padEnd(24)} ${commit.slice(0, 7)}  exit ${run.status}  ${(wallMs / 1000).toFixed(1)} s`);
  }
}

/** Paths (like `.results[3].message`) where two values differ, at most `limit` of them. */
export function differences(before: unknown, after: unknown, path = "", out: string[] = [], limit = 20): string[] {
  if (out.length >= limit) return out;
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) out.push(`${path}: ${before.length} items before, ${after.length} now`);
    for (let index = 0; index < Math.min(before.length, after.length); index++) {
      differences(before[index], after[index], `${path}[${index}]`, out, limit);
    }
    return out;
  }
  if (before !== null && after !== null && typeof before === "object" && typeof after === "object") {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      differences(Reflect.get(before, key), Reflect.get(after, key), `${path}.${key}`, out, limit);
    }
    return out;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    out.push(`${path}: ${JSON.stringify(before)?.slice(0, 160)} → ${JSON.stringify(after)?.slice(0, 160)}`);
  }
  return out;
}

function compare(beforeDir: string, afterDir: string): number {
  let failed = 0;
  for (const file of readdirSync(beforeDir).filter((name) => name.endsWith(".json")).sort()) {
    const before: unknown = JSON.parse(readFileSync(join(beforeDir, file), "utf8"));
    let after: unknown;
    try {
      after = JSON.parse(readFileSync(join(afterDir, file), "utf8"));
    } catch {
      console.log(`✕ ${file}: missing in ${afterDir}`);
      failed++;
      continue;
    }
    const found = ["commit", "exitCode", "stdout", "stderr"].flatMap((key) =>
      differences(Reflect.get(Object(before), key), Reflect.get(Object(after), key), key)
    );
    if (found.length === 0) {
      console.log(`✓ ${file}`);
    } else {
      failed++;
      console.log(`✕ ${file}`);
      for (const line of found) console.log(`    ${line}`);
    }
  }
  return failed === 0 ? 0 : 1;
}

function main(argv: string[]): number {
  const [mode, ...rest] = argv;
  if (mode === "record") {
    const outIndex = rest.indexOf("--out");
    const chaperoneIndex = rest.indexOf("--chaperone");
    const outDir = outIndex >= 0 ? rest[outIndex + 1] : undefined;
    const chaperone = chaperoneIndex >= 0 ? rest[chaperoneIndex + 1] : undefined;
    const repos = rest.filter((_, index) => ![outIndex, outIndex + 1, chaperoneIndex, chaperoneIndex + 1].includes(index));
    if (!outDir || !chaperone || repos.length === 0) {
      console.error('usage: golden-runs record --out <dir> --chaperone "<command>" <repo-dir>...');
      return 2;
    }
    record(outDir, chaperone.split(" ").filter(Boolean), repos);
    return 0;
  }
  if (mode === "compare" && rest.length === 2 && rest[0] && rest[1]) {
    return compare(rest[0], rest[1]);
  }
  console.error("usage: golden-runs record ... | golden-runs compare <before-dir> <after-dir>");
  return 2;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
