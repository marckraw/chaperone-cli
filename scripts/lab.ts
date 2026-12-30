/**
 * The lab: Chaperone, straight from src/, on real apps. It says whether a change makes Chaperone
 * better at its job, which the tests can't:
 *
 *   npm run lab                          # every app
 *   npm run lab -- usedby                # only the ones named
 *   npm run lab -- --record "only-in"    # and keep the results, with what they were for
 *
 * An app is a folder in lab/apps/ (or in lab/private/, which git ignores) with a lab.json: the
 * repository, the commit, and the cases. A case is one edit, checked on its own and then undone.
 * A mistake is one a rule should catch; a harmless edit is one no rule should flag. The app's rules
 * are in chaperone.json beside it, or in the app itself (`"ownConfig": true`). Every edit is checked
 * twice: by a check that looks at every file, and by one that remembers the check before the edit. The
 * run fails when they differ.
 *
 * The lab keeps its own copies of the apps, and what every run measured, in
 * ~/.cache/chaperone-lab. With --record a result also goes in lab/history/runs.jsonl, which is
 * committed (a private app's in lab/private/history/). It never touches your clones, and it runs none of the apps' code: it
 * installs nothing, and leaves `command` rules out.
 */

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { z } from "zod";
import { isMain } from "../tools/is-main.ts";
import { convertConfigFile } from "./convert-config.ts";

/** The rule's own id: the report puts its type in front, as in `only-in/no-print`. */
export function ruleId(reported: string): string {
  return reported.slice(reported.indexOf("/") + 1);
}

const EditSchema = z.union([
  z.strictObject({ prepend: z.string() }),
  z.strictObject({ append: z.string() }),
  z.strictObject({ replace: z.string().min(1), with: z.string() }),
  z.strictObject({ create: z.string() }),
]);

const caseFields = { name: z.string().min(1), file: z.string().min(1), edit: EditSchema };

const CaseSchema = z.union([
  /** `mistake` is the id of the rule that should catch it. */
  z.strictObject({ mistake: z.string().min(1), ...caseFields }),
  z.strictObject({ harmless: z.literal(true), ...caseFields }),
]);

export const AppSchema = z.strictObject({
  repo: z.string().min(1),
  commit: z.string().regex(/^[0-9a-f]{40}$/, "must be a full commit id"),
  ownConfig: z.boolean().default(false),
  cases: z.array(CaseSchema),
});

const ConfigSchema = z.looseObject({
  rules: z.looseObject({ custom: z.array(z.looseObject({ type: z.string() })).default([]) }).prefault({}),
});

const ReportSchema = z.object({
  rules: z.array(z.object({ id: z.string() })),
  summary: z.object({ totalFiles: z.number() }),
  results: z.array(z.object({ rule: z.string().transform(ruleId), file: z.string() })),
});

export const RunSchema = z.object({
  app: z.string(),
  at: z.string(),
  chaperone: z.string(),
  commit: z.string(),
  files: z.number(),
  milliseconds: z.number(),
  /** The same check again, which remembers the one before: as it is, and after an edit (the middle one of all cases) */
  again: z.object({ unchanged: z.number(), edited: z.number() }).optional(),
  /** Findings on the app as it is, before any case. */
  findings: z.number(),
  mistakes: z.array(z.object({ name: z.string(), rule: z.string(), caught: z.boolean() })),
  harmless: z.array(z.object({ name: z.string(), flaggedBy: z.array(z.string()) })),
  /** What the run was for, when it was recorded. */
  note: z.string().optional(),
});

export type Edit = z.infer<typeof EditSchema>;
export type LabCase = z.infer<typeof CaseSchema>;
export type LabRun = z.infer<typeof RunSchema>;
export type Finding = z.infer<typeof ReportSchema>["results"][number];

/** The file after the edit. `content` is null when there is no such file. */
export function applyEdit(content: string | null, edit: Edit): string {
  if ("create" in edit) {
    if (content !== null) throw new Error("the file to create is already there");
    return edit.create;
  }
  if (content === null) throw new Error("no such file");
  if ("prepend" in edit) return `${edit.prepend}\n${content}`;
  if ("append" in edit) return `${content}${edit.append}\n`;
  const parts = content.split(edit.replace);
  if (parts.length !== 2) throw new Error(`the text to replace is there ${parts.length - 1} times, not once`);
  return parts.join(edit.with);
}

/** The rules that report more than they did before the edit. By count: an edit moves lines. */
export function newlyReportedBy(before: readonly Finding[], after: readonly Finding[]): string[] {
  const key = (finding: Finding): string => JSON.stringify([finding.rule, finding.file]);
  const left = new Map<string, number>();
  for (const finding of before) left.set(key(finding), (left.get(key(finding)) ?? 0) + 1);
  const rules = new Set<string>();
  for (const finding of after) {
    const count = left.get(key(finding)) ?? 0;
    if (count > 0) left.set(key(finding), count - 1);
    else rules.add(finding.rule);
  }
  return [...rules].sort();
}

/** What is different from the run before, one line each. Timing counts from a quarter and 150 ms: less is noise. */
export function changesSince(before: LabRun, now: LabRun): string[] {
  const changes: string[] = [];
  if (before.commit !== now.commit) changes.push("the app is at another commit");
  if (before.findings !== now.findings) changes.push(`findings without an edit: ${before.findings} → ${now.findings}`);
  const caught = new Map(before.mistakes.map((mistake) => [mistake.name, mistake.caught]));
  for (const mistake of now.mistakes) {
    const was = caught.get(mistake.name);
    if (was === undefined) changes.push(`new case: ${mistake.name}`);
    else if (was !== mistake.caught) changes.push(`${mistake.caught ? "better: now caught" : "WORSE: no longer caught"}: ${mistake.name}`);
  }
  const flagged = new Map(before.harmless.map((edit) => [edit.name, edit.flaggedBy.length > 0]));
  for (const edit of now.harmless) {
    const was = flagged.get(edit.name);
    const is = edit.flaggedBy.length > 0;
    if (was === undefined) changes.push(`new case: ${edit.name}`);
    else if (was !== is) changes.push(`${is ? "WORSE: now a false alarm" : "better: no longer a false alarm"}: ${edit.name}`);
  }
  const names = new Set([...now.mistakes, ...now.harmless].map((one) => one.name));
  for (const old of [...before.mistakes, ...before.harmless]) {
    if (!names.has(old.name)) changes.push(`case removed: ${old.name}`);
  }
  const difference = now.milliseconds - before.milliseconds;
  if (Math.abs(difference) > Math.max(150, before.milliseconds / 4)) {
    changes.push(`${difference < 0 ? "faster" : "SLOWER"}: ${seconds(before.milliseconds)} → ${seconds(now.milliseconds)}`);
  }
  return changes;
}

function seconds(milliseconds: number): string {
  return `${(milliseconds / 1000).toFixed(2)} s`;
}

export function describeRun(run: LabRun, before: LabRun | undefined): string {
  const missed = run.mistakes.filter((mistake) => !mistake.caught);
  const alarms = run.harmless.filter((edit) => edit.flaggedBy.length > 0);
  const lines = [
    `${run.app} (${run.files} files)`,
    `  Mistakes caught  ${run.mistakes.length - missed.length} of ${run.mistakes.length}`,
    ...missed.map((mistake) => `    ✗ missed: ${mistake.name} (${mistake.rule})`),
    `  False alarms     ${alarms.length} of ${run.harmless.length}`,
    ...alarms.map((edit) => `    ✗ flagged: ${edit.name} (${edit.flaggedBy.join(", ")})`),
    `  Speed            ${seconds(run.milliseconds)}`,
  ];
  if (run.again) lines.push(`  Checked again    ${seconds(run.again.unchanged)}, and ${seconds(run.again.edited)} after an edit`);
  if (run.findings > 0) lines.push(`  ! ${run.findings} findings before any edit: the app doesn't follow these rules yet`);
  if (before) {
    const changes = changesSince(before, run);
    lines.push(changes.length === 0 ? "  Same as the last run" : "  Since the last run");
    lines.push(...changes.map((change) => `    ${change}`));
  }
  return lines.join("\n");
}

export const root = resolve(import.meta.dirname, "..");
export const cache = join(homedir(), ".cache", "chaperone-lab");
const history = join(cache, "runs.jsonl");

export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** The lab's own copy of the app, at the commit, without what an interrupted run left in it. */
export function checkOut(name: string, repo: string, commit: string): string {
  const folder = join(cache, "apps", name);
  if (!existsSync(join(folder, ".git"))) {
    mkdirSync(folder, { recursive: true });
    git(folder, "init", "--quiet");
  }
  const has = spawnSync("git", ["cat-file", "-e", `${commit}^{commit}`], { cwd: folder }).status === 0;
  if (!has) git(folder, "fetch", "--quiet", "--depth", "1", repo, commit);
  git(folder, "checkout", "--quiet", "--force", "--detach", commit);
  git(folder, "clean", "--quiet", "-fd");
  return folder;
}

/** `remember` uses what the last such check found, as a check on someone's computer does. */
function check(folder: string, config: string, remember = false): z.infer<typeof ReportSchema> {
  const args = [join(root, "src", "cli.ts"), "check", "--cwd", folder, "--config", config, "--format", "json", ...(remember ? [] : ["--no-cache"])];
  const env = { ...process.env, CI: "", CHAPERONE_IGNORE_PIN: "1", CHAPERONE_NO_UPDATE_CHECK: "1" };
  const result = spawnSync(process.execPath, args, { cwd: folder, encoding: "utf8", env, maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`chaperone check exited with ${result.status}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return ReportSchema.parse(JSON.parse(result.stdout));
}

/** The time a check takes that remembers the one before. It fails when it says anything else than `expected`. */
function checkAgain(folder: string, config: string, expected: z.infer<typeof ReportSchema>): number {
  const start = performance.now();
  const report = check(folder, config, true);
  const time = performance.now() - start;
  if (!isDeepStrictEqual(report, expected)) throw new Error("a check that remembers the one before says something else than one that doesn't");
  return time;
}

function runApp(name: string, folder: string, chaperone: string): LabRun {
  const app = AppSchema.parse(JSON.parse(readFileSync(join(folder, "lab.json"), "utf8")));
  const names = app.cases.map((one) => one.name);
  if (new Set(names).size !== names.length) throw new Error("two cases have the same name");
  const copy = checkOut(name, app.repo, app.commit);

  // The app's own config is from the Chaperone it uses: give it today's rule types, in our copy.
  if (app.ownConfig) convertConfigFile(join(copy, ".chaperone.json"));

  // Beside the app's own config, so that a preset it extends is still found.
  const source = app.ownConfig ? join(copy, ".chaperone.json") : join(folder, "chaperone.json");
  const config = ConfigSchema.parse(JSON.parse(readFileSync(source, "utf8")));
  config.rules.custom = config.rules.custom.filter((rule) => rule.type !== "command");
  const configPath = ".chaperone.lab.json";
  writeFileSync(join(copy, configPath), JSON.stringify(config));

  // The fastest of three: the rest is what else the computer was doing. A big app runs once.
  const times: number[] = [];
  let clean: z.infer<typeof ReportSchema>;
  do {
    const start = performance.now();
    clean = check(copy, configPath);
    times.push(performance.now() - start);
  } while (times.length < 3 && (times[0] ?? 0) < 2000);

  // What is remembered goes in node_modules. The first of these remembers nothing yet
  const remembered = join(copy, "node_modules", ".cache", "chaperone");
  rmSync(remembered, { recursive: true, force: true });
  mkdirSync(remembered, { recursive: true });
  checkAgain(copy, configPath, clean);
  const unchanged = Math.min(...[1, 2, 3].map(() => checkAgain(copy, configPath, clean)));
  const edited: number[] = [];

  const ids = new Set(clean.rules.map((rule) => rule.id));
  for (const one of app.cases) {
    if ("mistake" in one && !ids.has(one.mistake)) throw new Error(`case "${one.name}": there is no rule ${one.mistake}`);
  }

  const run: LabRun = {
    app: name,
    at: new Date().toISOString(),
    chaperone,
    commit: app.commit,
    files: clean.summary.totalFiles,
    milliseconds: Math.round(Math.min(...times)),
    findings: clean.results.length,
    mistakes: [],
    harmless: [],
  };
  for (const one of app.cases) {
    const path = join(copy, one.file);
    const original = existsSync(path) ? readFileSync(path, "utf8") : null;
    let reported: string[];
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, applyEdit(original, one.edit));
      const report = check(copy, configPath);
      edited.push(checkAgain(copy, configPath, report));
      reported = newlyReportedBy(clean.results, report.results);
    } catch (error) {
      throw new Error(`case "${one.name}": ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    } finally {
      if (original === null) rmSync(path, { force: true });
      else writeFileSync(path, original);
    }
    if ("mistake" in one) run.mistakes.push({ name: one.name, rule: one.mistake, caught: reported.includes(one.mistake) });
    else run.harmless.push({ name: one.name, flaggedBy: reported });
  }
  const middle = edited.sort((a, b) => a - b)[edited.length >> 1];
  return middle === undefined ? run : { ...run, again: { unchanged: Math.round(unchanged), edited: Math.round(middle) } };
}

/** The committed history for an app in lab/apps; one in lab/private keeps its own, out of git. */
export function historyFolder(appFolder: string): string {
  return join(dirname(dirname(appFolder)), dirname(appFolder).endsWith("private") ? "private/history" : "history");
}

/** Adds a line to a history file: what is there is never changed. */
export function record(appFolder: string, file: "runs.jsonl" | "comparisons.jsonl" | "comments.jsonl", entry: object): void {
  const folder = historyFolder(appFolder);
  mkdirSync(folder, { recursive: true });
  appendFileSync(join(folder, file), `${JSON.stringify(entry)}\n`);
}

/** The apps that were asked for, or all of them. */
export function chosenApps(wanted: readonly string[]): [name: string, folder: string][] {
  const apps = findApps();
  const unknown = wanted.filter((name) => !apps.has(name));
  if (unknown.length > 0) throw new Error(`no such app: ${unknown.join(", ")}. There is ${[...apps.keys()].join(", ")}.`);
  return [...apps].filter(([name]) => wanted.length === 0 || wanted.includes(name));
}

/** Every app's folder by name: lab/apps, then lab/private. */
export function findApps(): Map<string, string> {
  const apps = new Map<string, string>();
  for (const group of ["apps", "private"]) {
    const folder = join(root, "lab", group);
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder).sort()) {
      if (existsSync(join(folder, name, "lab.json"))) apps.set(name, join(folder, name));
    }
  }
  return apps;
}

function lastRuns(): Map<string, LabRun> {
  const runs = new Map<string, LabRun>();
  if (!existsSync(history)) return runs;
  for (const line of readFileSync(history, "utf8").split("\n")) {
    if (line === "") continue;
    const run = RunSchema.parse(JSON.parse(line));
    runs.set(run.app, run);
  }
  return runs;
}

function main(args: string[]): void {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { record: { type: "string" } } });
  if (values.record?.trim() === "") throw new Error("--record needs a few words on what the run is for");
  const apps = chosenApps(positionals);
  mkdirSync(cache, { recursive: true });
  const before = lastRuns();
  const chaperone = git(root, "describe", "--always", "--dirty", "--exclude", "*");
  for (const [name, folder] of apps) {
    const run = runApp(name, folder, chaperone);
    appendFileSync(history, `${JSON.stringify(run)}\n`);
    if (values.record !== undefined) record(folder, "runs.jsonl", { ...run, note: values.record });
    console.log(`${describeRun(run, before.get(name))}\n`);
  }
}

if (isMain(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`lab: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
