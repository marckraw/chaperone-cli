/**
 * Run oxlint and print its findings as a Chaperone `command` rule's results (`"output": "results"`),
 * so each one is reported, and can be baselined, like a native rule's.
 *
 *   bun tools/oxlint/chaperone-results.ts [oxlint arguments]
 *
 * When oxlint cannot lint (it crashed, or printed no report), this prints nothing to stdout and
 * exits 2: Chaperone reports a rule-level error then, never a pass.
 */

import { spawnSync } from "node:child_process";
import { join } from "node:path";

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

function main(): number {
  const oxlint = join(import.meta.dirname, "..", "..", "node_modules", ".bin", "oxlint");
  const run = spawnSync(oxlint, ["--format=json", ...process.argv.slice(2)], {
    encoding: "utf-8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (run.error) {
    console.error(`cannot run oxlint (${oxlint}): ${run.error.message}`);
    return 2;
  }
  // oxlint exits 1 when it reports findings; anything else means it could not lint.
  if (run.status !== 0 && run.status !== 1) {
    console.error(`oxlint exited with ${run.status ?? run.signal}`);
    return 2;
  }
  let report: unknown;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    console.error(`oxlint printed no JSON report:\n${run.stdout}`);
    return 2;
  }
  const results = toChaperoneResults(report);
  if (results === null) {
    console.error(`oxlint's report has an unexpected shape:\n${run.stdout}`);
    return 2;
  }
  console.log(JSON.stringify({ results }));
  return 0;
}

if (import.meta.main) process.exit(main());
