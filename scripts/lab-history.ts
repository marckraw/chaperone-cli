/**
 * What the lab measured over time, as three tables: `npm run lab:history`. It reads what
 * `npm run lab`, `lab:compare` and `lab:comments` kept with `--record`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../tools/is-main.ts";
import { CommentsSchema, type CommentsRun } from "./lab-comments.ts";
import { ComparisonSchema, type Comparison } from "./lab-compare.ts";
import { root, RunSchema, type LabRun } from "./lab.ts";

function table(head: string[], rows: string[][]): string {
  const widths = head.map((title, column) => Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)));
  const line = (cells: string[]): string => `| ${cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(" | ")} |`;
  return [line(head), line(widths.map((width) => "-".repeat(width))), ...rows.map(line)].join("\n");
}

const day = (at: string): string => at.slice(0, 16).replace("T", " ");

export function runsTable(runs: readonly LabRun[]): string {
  const rows = runs.map((run) => [
    run.app,
    day(run.at),
    `${run.mistakes.filter((one) => one.caught).length} of ${run.mistakes.length}`,
    `${run.harmless.filter((one) => one.flaggedBy.length > 0).length} of ${run.harmless.length}`,
    `${(run.milliseconds / 1000).toFixed(2)} s`,
    run.again ? `${(run.again.unchanged / 1000).toFixed(2)} s, ${(run.again.edited / 1000).toFixed(2)} s` : "",
    run.chaperone,
    run.note ?? "",
  ]);
  return table(["App", "When (UTC)", "Caught", "False alarms", "Speed", "Again, after an edit", "Chaperone", "What for"], rows);
}

export function comparisonsTable(comparisons: readonly Comparison[]): string {
  const rows = comparisons.map((one) => [
    one.app,
    day(one.at),
    String(one.rules),
    `${one.findings.from} → ${one.findings.to}`,
    one.files.onlyFrom + one.files.onlyTo === 0 ? `all ${one.files.same}` : `${one.files.same}, not ${one.files.onlyFrom} + ${one.files.onlyTo}`,
    `${one.from} → ${one.to}`,
    one.note ?? "",
  ]);
  return table(["App", "When (UTC)", "Rules", "Findings", "Same files", "Chaperone", "What for"], rows);
}

export function commentsTable(runs: readonly CommentsRun[]): string {
  const rows = runs.map((run) => [run.app, day(run.at), String(run.comments), String(run.missed), String(run.extra), run.chaperone, run.note ?? ""]);
  return table(["App", "When (UTC)", "Comments", "Missed", "Extra", "Chaperone", "What for"], rows);
}

function read<T>(file: string, schema: { parse(value: unknown): T }): T[] {
  return ["history", "private/history"]
    .map((folder) => join(root, "lab", folder, file))
    .filter((path) => existsSync(path))
    .flatMap((path) => readFileSync(path, "utf8").split("\n").filter(Boolean))
    .map((line) => schema.parse(JSON.parse(line)));
}

if (isMain(import.meta.url)) {
  const byApp = (a: { app: string; at: string }, b: { app: string; at: string }) => a.app.localeCompare(b.app) || a.at.localeCompare(b.at);
  console.log(`Runs\n\n${runsTable(read("runs.jsonl", RunSchema).sort(byApp))}\n`);
  console.log(`Old and new on the same rules, without their exceptions\n\n${comparisonsTable(read("comparisons.jsonl", ComparisonSchema).sort(byApp))}\n`);
  console.log(`Comments, by TypeScript's parser and by Chaperone\n\n${commentsTable(read("comments.jsonl", CommentsSchema).sort(byApp))}`);
}
