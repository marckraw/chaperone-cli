/**
 * Two versions of Chaperone on the same rules: which findings differ?
 *
 *   npm run lab:compare -- origin/master                       # that commit and the working tree
 *   npm run lab:compare -- 1740907 42c7b0c longo               # two commits, on one app
 *   npm run lab:compare -- origin/master --record "files"      # and keep the result
 *
 * The lab's apps follow their rules, so "no findings before, none after" says little. This takes
 * every exception out of the rules (exclude, allowedIn, allow lists, what a layer may use), so
 * they fire everywhere, and adds the rules in lab/compare.json, which fire in any TypeScript
 * project. Each version gets them in its own rule types, through its own converter.
 *
 * With --record a result goes in lab/history/comparisons.jsonl (a private app's in lab/private/).
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { isMain } from "../tools/is-main.ts";
import { fillPreset } from "../src/check/preset-settings.ts";
import { getBuiltInPreset } from "../src/presets/index.ts";
import type { convertRule } from "./convert-config.ts";
import { AppSchema, cache, checkOut, chosenApps, git, record, root, ruleId } from "./lab.ts";

const RuleSchema = z.looseObject({ id: z.string(), type: z.string().optional(), disabled: z.boolean().optional() });
export type Rule = z.infer<typeof RuleSchema>;

/** With settings, or a built-in one: left out, as an older version may not have it */
const PresetSchema = z.union([z.string(), z.looseObject({ preset: z.string(), settings: z.record(z.string(), z.unknown()).optional() })]);

const ConfigSchema = z.looseObject({
  extends: z.union([PresetSchema, z.array(PresetSchema)]).optional(),
  rules: z.looseObject({ custom: z.array(RuleSchema).optional() }).optional(),
});

const FindingSchema = z.object({ rule: z.string().transform(ruleId), file: z.string(), line: z.number().optional() });
export type Finding = z.infer<typeof FindingSchema>;

const side = z.object({ from: z.number(), to: z.number() });

export const ComparisonSchema = z.object({
  app: z.string(),
  at: z.string(),
  from: z.string(),
  to: z.string(),
  rules: z.number(),
  findings: side,
  /** Pairs of a rule and a file it flags: the same in both, and in one alone. */
  files: z.object({ same: z.number(), onlyFrom: z.number(), onlyTo: z.number() }),
  /** The rules that differ, by how many places (a line in a file) only one version reports. */
  differences: z.array(z.object({ rule: z.string(), type: z.string(), onlyFrom: z.number(), onlyTo: z.number(), example: z.string() })),
  /** Both ran at the same time, so these say less about speed than `npm run lab` does. */
  milliseconds: side,
  note: z.string().optional(),
});
export type Comparison = z.infer<typeof ComparisonSchema>;

const JsonSchema = z.json();
type Json = z.infer<typeof JsonSchema>;

const EXCEPTIONS = new Set(["exclude", "allowedIn", "allow", "ignoreSymbols", "exceptionsFile", "reportOnce", "examples"]);
const ALLOWED_LAYERS = new Set(["allowImportsFrom", "mayUse"]);

/** The rule without its exceptions, at any depth, so that it fires wherever it can. */
export function withoutExceptions(rule: Rule): Rule {
  const open = (value: Json): Json => {
    if (Array.isArray(value)) return value.map(open);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !EXCEPTIONS.has(key))
        .map(([key, inner]) => [key, ALLOWED_LAYERS.has(key) ? [] : open(inner)])
    );
  };
  return RuleSchema.parse(open(JsonSchema.parse(rule)));
}

/** What only one of the two reports. `origin` maps a rule's id to the rule it was converted from. */
export function compareFindings(
  from: readonly Finding[],
  to: readonly Finding[],
  types: ReadonlyMap<string, string>,
  origin: ReadonlyMap<string, string>
): Pick<Comparison, "findings" | "files" | "differences"> {
  const name = (finding: Finding): string => origin.get(finding.rule) ?? finding.rule;
  const filesOf = (all: readonly Finding[]) => new Set(all.map((one) => JSON.stringify([name(one), one.file])));
  const placesOf = (all: readonly Finding[]) => new Map(all.map((one) => [JSON.stringify([name(one), one.file, one.line ?? 0]), one]));
  const [files, otherFiles, places, otherPlaces] = [filesOf(from), filesOf(to), placesOf(from), placesOf(to)];

  const differences = new Map<string, Comparison["differences"][number]>();
  const count = (here: typeof places, there: typeof places, field: "onlyFrom" | "onlyTo"): void => {
    for (const [place, finding] of here) {
      if (there.has(place)) continue;
      const rule = name(finding);
      const example = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
      const entry = differences.get(rule) ?? { rule, type: types.get(rule) ?? "", onlyFrom: 0, onlyTo: 0, example };
      entry[field]++;
      differences.set(rule, entry);
    }
  };
  count(places, otherPlaces, "onlyFrom");
  count(otherPlaces, places, "onlyTo");
  const same = [...files].filter((file) => otherFiles.has(file)).length;
  return {
    findings: { from: from.length, to: to.length },
    files: { same, onlyFrom: files.size - same, onlyTo: otherFiles.size - same },
    differences: [...differences.values()].sort((a, b) => a.rule.localeCompare(b.rule)),
  };
}

export function describeComparison(one: Comparison): string {
  const { files, findings } = one;
  const differ = files.onlyFrom + files.onlyTo;
  return [
    `${one.app}: ${one.rules} rules, ${one.from} and ${one.to}`,
    `  Findings         ${findings.from} and ${findings.to}`,
    `  Same files       ${differ === 0 ? `yes, all ${files.same}` : `NO: ${files.same} the same, ${files.onlyFrom} only before, ${files.onlyTo} only after`}`,
    ...(one.differences.length === 0 ? ["  Same places      yes"] : ["  Other places"]),
    ...one.differences.map((rule) => `    ${rule.rule} (${rule.type}): ${rule.onlyFrom} only before, ${rule.onlyTo} only after, as ${rule.example}`),
  ].join("\n");
}

interface Version {
  label: string;
  folder: string;
  convert: typeof convertRule;
}

const ConverterSchema = z.object({ convertRule: z.custom<typeof convertRule>((value) => typeof value === "function") });

/** Chaperone at a commit, in the lab's cache, or the working tree when there is no commit. */
async function versionAt(ref: string | undefined): Promise<Version> {
  let folder = root;
  let label = git(root, "describe", "--always", "--dirty", "--exclude", "*");
  if (ref !== undefined) {
    label = git(root, "rev-parse", "--short", `${ref}^{commit}`);
    folder = join(cache, "versions", label);
    if (!existsSync(join(folder, "node_modules"))) {
      mkdirSync(folder, { recursive: true });
      const archive = spawnSync("git", ["archive", "--format=tar", label], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
      const unpacked = spawnSync("tar", ["-x", "-C", folder], { input: archive.stdout });
      if (archive.status !== 0 || unpacked.status !== 0) throw new Error(`could not unpack ${label}`);
      symlinkSync(join(root, "node_modules"), join(folder, "node_modules"));
    }
  }
  const converter = join(folder, "scripts", "convert-config.ts");
  // Before 0.16 there was nothing to convert
  if (!existsSync(converter)) return { label, folder, convert: (rule) => ({ rules: [rule], notes: [] }) };
  return { label, folder, convert: ConverterSchema.parse(await import(converter)).convertRule };
}

/** Both versions run the rules a built-in preset has today: what is compared is how rules work. */
export function builtInRules(name: string, settings: Record<string, unknown>): Rule[] {
  const preset = getBuiltInPreset(name.slice("chaperone/".length));
  const filled = preset && fillPreset({ ...preset }, settings, name);
  if (!filled?.preset) throw new Error(`can't use the preset ${name}: ${filled?.errors.join("; ") ?? "there is none"}`);
  return ConfigSchema.parse(filled.preset).rules?.custom ?? [];
}

function readRules(folder: string, path: string): Rule[] {
  const config = ConfigSchema.parse(JSON.parse(readFileSync(join(folder, path), "utf8")));
  const inherited = [config.extends ?? []].flat().flatMap((one) => {
    const { preset, settings } = typeof one === "string" ? { preset: one, settings: {} } : one;
    if (preset.startsWith("chaperone/")) return builtInRules(preset, settings ?? {});
    return readRules(folder, preset);
  });
  return [...inherited, ...(config.rules?.custom ?? [])];
}

async function check(version: Version, copy: string, rules: readonly Rule[], name: string) {
  const config = join(cache, `compare-${name}.json`);
  writeFileSync(config, JSON.stringify({ version: "1.0.0", rules: { custom: rules } }));
  const args = [join(version.folder, "src", "cli.ts"), "check", "--cwd", copy, "--config", config, "--format", "json"];
  const child = spawn(process.execPath, args, { cwd: copy, env: { ...process.env, CHAPERONE_IGNORE_PIN: "1", CHAPERONE_NO_UPDATE_CHECK: "1" } });
  const start = performance.now();
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => (output += String(chunk)));
  child.stderr.on("data", (chunk) => (errors += String(chunk)));
  const status = await new Promise((done) => child.on("close", done));
  rmSync(config, { force: true });
  if (status !== 0 && status !== 1) throw new Error(`${version.label} exited with ${String(status)}: ${(errors || output).trim().slice(0, 2000)}`);
  const { results } = z.object({ results: z.array(FindingSchema) }).parse(JSON.parse(output));
  return { results, milliseconds: Math.round(performance.now() - start) };
}

async function compareApp(name: string, folder: string, from: Version, to: Version): Promise<Comparison> {
  const app = AppSchema.parse(JSON.parse(readFileSync(join(folder, "lab.json"), "utf8")));
  const copy = checkOut(name, app.repo, app.commit);
  const own = app.ownConfig ? readRules(copy, ".chaperone.json") : readRules(from.folder, relative(root, join(folder, "chaperone.json")));
  // The last rule with an id wins, as when a config replaces a preset's
  const rules = [...new Map([...own, ...readRules(root, "lab/compare.json")].map((rule) => [rule.id, rule])).values()]
    .filter((rule) => rule.type !== "command" && rule.disabled !== true)
    .map(withoutExceptions);

  const origin = new Map<string, string>();
  const rulesFor = (version: Version): Rule[] =>
    rules.flatMap((rule) => {
      const converted = version.convert(rule).rules;
      for (const one of converted) origin.set(one.id, rule.id);
      return converted;
    });
  const [before, after] = await Promise.all([
    check(from, copy, rulesFor(from), `${name}-from`),
    check(to, copy, rulesFor(to), `${name}-to`),
  ]);
  return {
    app: name,
    at: new Date().toISOString(),
    from: from.label,
    to: to.label,
    rules: rules.length,
    ...compareFindings(before.results, after.results, new Map(rules.map((rule) => [rule.id, rule.type ?? ""])), origin),
    milliseconds: { from: before.milliseconds, to: after.milliseconds },
  };
}

function isCommit(ref: string): boolean {
  return spawnSync("git", ["rev-parse", "--quiet", "--verify", `${ref}^{commit}`], { cwd: root }).status === 0;
}

async function main(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { record: { type: "string" } } });
  const [first, second] = positionals;
  if (first === undefined || !isCommit(first)) throw new Error('say which commit to compare with: npm run lab:compare -- origin/master');
  const last = second !== undefined && isCommit(second) ? second : undefined;
  const apps = chosenApps(positionals.slice(last === undefined ? 1 : 2));
  mkdirSync(cache, { recursive: true });
  const [from, to] = [await versionAt(first), await versionAt(last)];
  for (const [name, folder] of apps) {
    const comparison = await compareApp(name, folder, from, to);
    if (values.record !== undefined) record(folder, "comparisons.jsonl", { ...comparison, note: values.record });
    console.log(`${describeComparison(comparison)}\n`);
  }
}

if (isMain(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`lab:compare: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
