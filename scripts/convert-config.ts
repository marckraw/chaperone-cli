/**
 * Rewrites a config from Chaperone 0.14 or later to the rule types of today:
 *
 *   node scripts/convert-config.ts <path to .chaperone.json>
 *
 * It rewrites that file and every local file it extends, and prints what needs a look. Run it on a
 * clean git tree, and compare what `chaperone check` finds before and after.
 *
 * For the one migration at the end of the rebuild (MIGRATION.md), and for the lab, whose apps still
 * have the old types. Not part of the package.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { isMain } from "../tools/is-main.ts";

const strings = z.array(z.string());

const RuleShape = z.looseObject({ id: z.string(), type: z.string().optional(), disabled: z.boolean().optional() });
type Rule = z.infer<typeof RuleShape>;
// Checked, but not copied: zod's copy has the keys in another order, and the diff should show only what changed
const RuleSchema = z.custom<Rule>((value) => RuleShape.safeParse(value).success, "each rule needs an id");

const ConfigShape = z.looseObject({
  extends: z.union([z.string(), strings]).optional(),
  rules: z.looseObject({ custom: z.array(RuleSchema).optional() }).optional(),
});
const ConfigSchema = z.custom<z.infer<typeof ConfigShape>>((value) => ConfigShape.safeParse(value).success, "not a Chaperone config");

const RegexSchema = z.looseObject({
  pattern: z.string(),
  mustMatch: z.boolean().optional(),
  forbidden: z.boolean().optional(),
  flags: z.string().optional(),
});

const ForbiddenImportSchema = z.looseObject({
  message: z.string().optional(),
  includeTypeImports: z.boolean().optional(),
  restrictions: z.array(z.object({ source: z.string(), allowedIn: strings.optional(), message: z.string().optional() })).default([]),
  checkPatterns: z
    .array(z.object({ pattern: z.string(), allowedIn: strings.optional(), message: z.string().optional(), in: z.string().optional() }))
    .default([]),
});

const FileContractSchema = z.looseObject({
  message: z.string().optional(),
  forbiddenPatterns: strings.optional(),
  assertions: z.looseObject({ mustNotImport: strings.optional() }).optional(),
});

const ImportBoundarySchema = z.looseObject({ layers: z.record(z.string(), z.looseObject({ allowImportsFrom: strings.optional() })) });

const PublicApiSchema = z.looseObject({
  modules: z.string(),
  files: z.string(),
  barrelFile: z.string().optional(),
  allowSameModule: z.boolean().optional(),
});

export interface Converted {
  rules: Rule[];
  /** What a person should look at */
  notes: string[];
}

/** Whether `^` or `$` is in the pattern as an anchor: not escaped, and `^` not opening a class. */
function hasAnchor(pattern: string): boolean {
  return /[\^$]/.test(pattern.replace(/\\./g, "").replace(/\[\^/g, "["));
}

/** `^name(/|$)` says what a module's name says by itself. */
function importOf(source: string): string[] {
  const names = /^\^(?:\(([^()\\*+?[\]^$.]+)\)|([^()|\\*+?[\]^$.]+))\(\/\|\$\)$/.exec(source);
  const list = names?.[1] ?? names?.[2];
  return list === undefined ? [`/${source}/`] : list.split("|");
}

const oneOrList = (values: string[]): string | string[] => (values.length === 1 && values[0] !== undefined ? values[0] : values);

const FIRST = ["id", "type", "severity", "layers", "files", "exclude", "code", "import", "in", "flags", "allowedIn", "includeTypeImports", "message"];

/** In the order a rule reads best, without the keys that are undefined. */
function defined(rule: Rule): Rule {
  const keys = [...FIRST, ...Object.keys(rule).filter((key) => !FIRST.includes(key))];
  return RuleSchema.parse(Object.fromEntries(keys.filter((key) => rule[key] !== undefined).map((key) => [key, rule[key]])));
}

function convertRegex(rule: Rule): Converted {
  const { pattern, mustMatch, forbidden, flags, ...rest } = RegexSchema.parse(rule);
  const required = mustMatch ?? (forbidden === undefined ? false : !forbidden);
  if (!required) return { rules: [defined({ ...rest, id: rule.id, type: "only-in", code: pattern, flags })], notes: [] };

  // file-contract has no flags of its own
  const modifiers = [...(flags ?? "m")].filter((flag) => "ims".includes(flag) && (flag !== "m" || hasAnchor(pattern))).join("");
  const { in: _scope, reportOnce: _once, ...kept } = rest;
  const requiredPatterns = [modifiers === "" ? pattern : `(?${modifiers}:${pattern})`];
  return { rules: [defined({ ...kept, id: rule.id, type: "file-contract", requiredPatterns })], notes: [] };
}

function convertForbiddenImport(rule: Rule): Converted {
  const { restrictions, checkPatterns, includeTypeImports, message, ...rest } = ForbiddenImportSchema.parse(rule);
  interface Part {
    import: string[];
    code: string[];
    allowedIn: string[];
    message: string;
    in: string | undefined;
  }
  const parts = new Map<string, Part>();
  const partFor = (allowedIn: string[] = [], text: string, scope?: string): Part => {
    const key = JSON.stringify([allowedIn, text, scope]);
    const part = parts.get(key) ?? { import: [], code: [], allowedIn, message: text, in: scope };
    parts.set(key, part);
    return part;
  };
  for (const { source, allowedIn, message: own } of restrictions) {
    partFor(allowedIn, own ?? message ?? "This import is not allowed here").import.push(...importOf(source));
  }
  for (const { pattern, allowedIn, message: own, in: scope } of checkPatterns) {
    partFor(allowedIn, own ?? message ?? "This code is not allowed here", scope).code.push(pattern);
  }

  const notes: string[] = [];
  const rules = [...parts.values()].map((part, position) => {
    // There, ^ and $ meant the file's start and end
    const anchored = part.code.some(hasAnchor);
    if (anchored) notes.push(`${rule.id}: ^ or $ means the start or end of the file here ("flags": ""); remove flags to mean the line`);
    return defined({
      ...rest,
      id: position === 0 ? rule.id : `${rule.id}-${position + 1}`,
      type: "only-in",
      import: part.import.length > 0 ? oneOrList(part.import) : undefined,
      code: part.code.length > 0 ? oneOrList(part.code) : undefined,
      in: part.in,
      flags: anchored ? "" : undefined,
      allowedIn: part.allowedIn.length > 0 ? part.allowedIn : undefined,
      includeTypeImports: part.import.length > 0 ? includeTypeImports : undefined,
      message: part.message,
    });
  });
  if (rules.length > 1) {
    notes.push(`${rule.id}: now ${rules.length} rules, as each has its own message or allowedIn: give them names`);
    if (rest["examples"] !== undefined) notes.push(`${rule.id}: its examples were copied to each of them: keep the ones that fit`);
  }
  return { rules, notes };
}

function convertFileContract(rule: Rule): Converted {
  const { forbiddenPatterns = [], assertions, ...rest } = FileContractSchema.parse(rule);
  const { mustNotImport = [], ...kept } = assertions ?? {};
  if (forbiddenPatterns.length === 0 && mustNotImport.length === 0) return { rules: [rule], notes: [] };

  const left = Object.keys(kept).length > 0 || Object.keys(rest).some((key) => /^(?:required|templated)/.test(key));
  const anchored = forbiddenPatterns.some(hasAnchor);
  const forbids = defined({
    id: left ? `${rule.id}-forbids` : rule.id,
    type: "only-in",
    severity: rest["severity"],
    files: rest["files"],
    exclude: rest["exclude"],
    code: forbiddenPatterns.length > 0 ? oneOrList(forbiddenPatterns) : undefined,
    flags: anchored ? "" : undefined,
    import: mustNotImport.length > 0 ? oneOrList(mustNotImport) : undefined,
    includeTypeImports: mustNotImport.length > 0 ? true : undefined,
    message: rest.message ?? "This is not allowed here",
    examples: left ? undefined : rest["examples"],
  });
  const notes = anchored ? [`${forbids.id}: ^ or $ means the start or end of the file here ("flags": ""); remove flags to mean the line`] : [];
  if (!left) return { rules: [forbids], notes };
  notes.push(`${rule.id}: what it forbids is now a rule of its own, ${forbids.id}`);
  const contract = defined({ ...rest, id: rule.id, assertions: Object.keys(kept).length > 0 ? kept : undefined });
  return { rules: [contract, forbids], notes };
}

function convertImportBoundary(rule: Rule): Converted {
  const { layers } = ImportBoundarySchema.parse(rule);
  const converted = Object.entries(layers).map(([name, { allowImportsFrom, ...layer }]) => [name, { ...layer, mayUse: allowImportsFrom ?? [] }]);
  return { rules: [{ ...rule, type: "layers", layers: Object.fromEntries(converted) }], notes: [] };
}

function convertPublicApi(rule: Rule): Converted {
  const { modules, barrelFile, allowSameModule, ...rest } = PublicApiSchema.parse(rule);
  const name = modules.split("/").findLast((part) => /^[\w-]+$/.test(part)) ?? "modules";
  const entry = barrelFile === undefined || barrelFile === "index.ts" ? {} : { entry: barrelFile };
  const notes = allowSameModule === false ? [`${rule.id}: a module may always import its own files now (allowSameModule: false is gone)`] : [];
  return { rules: [defined({ ...rest, id: rule.id, type: "layers", layers: { [name]: { modules, ...entry } } })], notes };
}

/** What each type was renamed to, for an entry that only switches a rule off. */
const RENAMED = new Map([
  ["regex", "only-in"],
  ["forbidden-import", "only-in"],
  ["import-boundary", "layers"],
  ["public-api", "layers"],
]);

export function convertRule(rule: Rule): Converted {
  // A disabled entry has only an id, and maybe the type of the rule it switches off
  if (rule.disabled) {
    const type = RENAMED.get(rule.type ?? "");
    return { rules: [type === undefined ? rule : { ...rule, type }], notes: [] };
  }
  switch (rule.type) {
    case "regex":
      return convertRegex(rule);
    case "forbidden-import":
      return convertForbiddenImport(rule);
    case "file-contract":
      return convertFileContract(rule);
    case "import-boundary":
      return convertImportBoundary(rule);
    case "public-api":
      return convertPublicApi(rule);
    default:
      return { rules: [rule], notes: [] };
  }
}

/** Rewrites the config at `path` and every local file it extends. Returns the notes. */
export function convertConfigFile(path: string, done: Set<string> = new Set()): string[] {
  if (done.has(path)) return [];
  done.add(path);
  const config = ConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const notes: string[] = [];
  if (config.rules?.custom) {
    const converted = config.rules.custom.map(convertRule);
    config.rules.custom = converted.flatMap((one) => one.rules);
    notes.push(...converted.flatMap((one) => one.notes));
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  }
  for (const preset of [config.extends ?? []].flat()) {
    if (/^\.{0,2}\//.test(preset)) notes.push(...convertConfigFile(resolve(dirname(path), preset), done));
  }
  return notes;
}

if (isMain(import.meta.url)) {
  const [path] = process.argv.slice(2);
  if (path === undefined) {
    console.error("usage: node scripts/convert-config.ts <path to .chaperone.json>");
    process.exitCode = 2;
  } else {
    const notes = convertConfigFile(resolve(path));
    console.log(notes.length === 0 ? "Converted." : `Converted. Have a look at:\n${notes.map((note) => `  - ${note}`).join("\n")}`);
  }
}
