/**
 * Run oxlint and print its findings as a Chaperone `command` rule's results (`"output": "results"`),
 * so each one is reported, and can be baselined, like a native rule's.
 *
 *   node tools/oxlint/chaperone-results.ts [oxlint arguments]
 *
 * When oxlint cannot lint (it crashed, or printed no report), this prints nothing to stdout and
 * exits 2: Chaperone reports a rule-level error then, never a pass.
 */

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface ChaperoneResult {
  file: string;
  message: string;
  line?: number;
  column?: number;
  suggestion?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The results in an `oxlint --format json` report, or null when it is not one. Pure.
 */
export function toChaperoneResults(report: unknown): ChaperoneResult[] | null {
  if (!isRecord(report) || !Array.isArray(report["diagnostics"])) return null;
  const results: ChaperoneResult[] = [];
  for (const diagnostic of report["diagnostics"]) {
    if (!isRecord(diagnostic)) return null;
    const { filename, message, code, help, labels } = diagnostic;
    if (typeof filename !== "string" || typeof message !== "string") return null;
    const firstLabel = Array.isArray(labels) ? labels[0] : undefined;
    const span = isRecord(firstLabel) && isRecord(firstLabel["span"]) ? firstLabel["span"] : {};
    const { line, column } = span;
    results.push({
      file: filename,
      // An unused-directive report has no code.
      message: typeof code === "string" ? `${code}: ${message}` : message,
      ...(typeof line === "number" && line >= 1 && { line }),
      ...(typeof column === "number" && column >= 1 && { column }),
      ...(typeof help === "string" && { suggestion: help }),
    });
  }
  return results;
}

/**
 * What a finished oxlint run means: its results, or why it could not lint. Pure. oxlint exits 0
 * with no errors and 1 with errors; anything else, or a 1 with nothing reported, means it could
 * not lint (it prints a crash of its type-aware backend, for one, and exits 1).
 */
export function interpretOxlintRun(status: number | null, stdout: string): { results: ChaperoneResult[] } | { error: string } {
  if (status !== 0 && status !== 1) return { error: `oxlint exited with ${status ?? "a signal"}` };
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    return { error: `oxlint printed no JSON report:\n${stdout}` };
  }
  const results = toChaperoneResults(report);
  if (results === null) return { error: `oxlint's report has an unexpected shape:\n${stdout}` };
  if (status === 1 && results.length === 0) return { error: "oxlint exited with 1 but reported no findings" };
  return { results };
}

function main(): number {
  // The project's own oxlint: Chaperone runs the command at the project root.
  const oxlint = join(process.cwd(), "node_modules", ".bin", "oxlint");
  const run = spawnSync(oxlint, ["--format=json", ...process.argv.slice(2)], {
    encoding: "utf-8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (run.error) {
    console.error(`cannot run oxlint (${oxlint}): ${run.error.message}`);
    return 2;
  }
  const outcome = interpretOxlintRun(run.status, run.stdout);
  if ("error" in outcome) {
    console.error(outcome.error);
    return 2;
  }
  console.log(JSON.stringify({ results: outcome.results }));
  return 0;
}

// exitCode, not exit(): on Node, stdout to a pipe can still be writing (asynchronously on macOS), and
// exit() would cut it off.
// Run as a script, not when imported (by tests). Not import.meta.main, which arrived in Node 24.2; this
// file stands alone (repositories copy it), so it doesn't import tools/is-main.ts either.
const entry = process.argv[1];
if (entry && pathToFileURL(realpathSync(entry)).href === import.meta.url) process.exitCode = main();
