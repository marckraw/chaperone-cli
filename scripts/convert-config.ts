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

/** A preset in `extends`: its name or path, alone or with settings */
const PresetSchema = z.union([z.string(), z.looseObject({ preset: z.string() })]);

const ConfigShape = z.looseObject({
  extends: z.union([PresetSchema, z.array(PresetSchema)]).optional(),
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
  files: z.string(),
  forbiddenPatterns: strings.default([]),
  requiredPatterns: strings.default([]),
  requiredAnyPatterns: strings.default([]),
  templatedRequiredPatterns: strings.default([]),
  templatedRequiredAnyPatterns: strings.default([]),
  templatedForbiddenPatterns: strings.default([]),
  captureFromPath: z
    .object({ pattern: z.string(), group: z.union([z.number(), z.string()]).default(1), source: z.string().optional(), transform: z.string().optional() })
    .optional(),
  assertions: z.looseObject({ mustNotImport: strings.default([]), maxLines: z.number().optional() }).default({ mustNotImport: [] }),
});

const FilePairingSchema = z.looseObject({
  files: z.string(),
  pair: z.object({ from: z.string(), to: z.string(), transform: z.unknown().optional() }),
  mustExist: z.boolean().default(true),
  requireTransformMatch: z.boolean().default(true),
});

const RepeatedLiteralSchema = z.looseObject({
  files: z.string(),
  literalPattern: z.string().optional(),
  contextPattern: z.string().optional(),
  contextFiles: strings.optional(),
  maxOccurrences: z.number().optional(),
  allow: z.array(z.object({ literal: z.string(), reason: z.string() })).optional(),
});

const UniqueCaptureSchema = z.looseObject({
  files: z.string(),
  capture: z.object({ pattern: z.string(), group: z.number().default(1), source: z.string().default("path") }),
});

const PackageFieldsSchema = z.looseObject({
  requiredFields: strings.default([]),
  forbiddenFields: strings.default([]),
  fieldPatterns: z.record(z.string(), z.string()).default({}),
});

const RetiredPathSchema = z.looseObject({
  paths: z.array(z.object({ pattern: z.string(), reason: z.string().optional(), migratedTo: z.string().optional() })),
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

const FIRST = ["id", "type", "severity", "layers", "files", "exclude", "fields", "needs", "has", "maxLines", "gone", "of", "key", "max", "matching", "within", "withinFiles", "minTokens", "minLines", "ignoreOrder", "code", "import", "in", "flags", "allowedIn", "includeTypeImports", "message"];

/** In the order a rule reads best, without the keys that are undefined. */
function defined(rule: Rule): Rule {
  const keys = [...FIRST, ...Object.keys(rule).filter((key) => !FIRST.includes(key))];
  return RuleSchema.parse(Object.fromEntries(keys.filter((key) => rule[key] !== undefined).map((key) => [key, rule[key]])));
}

function convertRegex(rule: Rule): Converted {
  const { pattern, mustMatch, forbidden, flags, ...rest } = RegexSchema.parse(rule);
  const required = mustMatch ?? (forbidden === undefined ? false : !forbidden);
  if (!required) return { rules: [defined({ ...rest, id: rule.id, type: "only-in", code: pattern, flags })], notes: [] };

  const { reportOnce: _once, ...kept } = rest;
  return { rules: [defined({ ...kept, id: rule.id, type: "files", has: pattern, flags })], notes: [] };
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

/** A regex that is only text and an end, such as `\\.pure\\.ts$`, as that text. */
function literalEnd(regex: string): string | null {
  const text = /^((?:\\[^\w\s]|[^\\^$.*+?()[\]{}|])+)\$$/.exec(regex)?.[1];
  return text === undefined ? null : text.replace(/\\(.)/g, "$1");
}

const lastPart = (glob: string): string => glob.slice(glob.lastIndexOf("/") + 1);

/** Left as it is, so that Chaperone says so too, with what a person has to do. */
function byHand(rule: Rule, what: string): Converted {
  return { rules: [rule], notes: [`${rule.id}: not converted, write it by hand: ${what}`] };
}

/** What `needs` says for `pair`: the same name with another ending when that is all it does. */
function needsOf(files: string, pair: { from: string; to: string; transform?: unknown }): string | null {
  if (pair.transform !== undefined) return null;
  const captured = pair.from.startsWith("^(.*)") && pair.to.startsWith("$1");
  const end = literalEnd(captured ? pair.from.slice("^(.*)".length) : pair.from);
  const to = captured ? pair.to.slice("$1".length) : pair.to;
  return end !== null && lastPart(files) === `*${end}` && !/[$/*]/.test(to) ? `*${to}` : null;
}

function convertFilePairing(rule: Rule): Converted {
  const { files, pair, mustExist, requireTransformMatch, ...rest } = FilePairingSchema.parse(rule);
  if (!mustExist) return byHand(rule, 'nothing says "this companion must not exist" any more; "gone" may do');
  const simple = needsOf(files, pair);
  const notes =
    simple === null && requireTransformMatch
      ? [`${rule.id}: a file that needs.from doesn't match is skipped now; it was reported`]
      : [];
  return { rules: [defined({ ...rest, id: rule.id, type: "files", files, needs: simple ?? pair })], notes };
}

function convertDuplicateCode(rule: Rule): Converted {
  const { files, ...rest } = z.looseObject({ files: z.string() }).parse(rule);
  return { rules: [defined({ ...rest, id: rule.id, type: "no-repeats", files, of: "code" })], notes: [] };
}

function convertRepeatedLiteral(rule: Rule): Converted {
  const { files, literalPattern, contextPattern, contextFiles, maxOccurrences, allow, ...rest } = RepeatedLiteralSchema.parse(rule);
  const converted = defined({
    ...rest,
    id: rule.id,
    type: "no-repeats",
    files,
    of: "strings",
    max: maxOccurrences,
    matching: literalPattern,
    within: contextPattern,
    withinFiles: contextFiles,
    allow: allow?.map(({ literal, reason }) => ({ string: literal, reason })),
  });
  return { rules: [converted], notes: [] };
}

function convertUniqueCapture(rule: Rule): Converted {
  const { files, capture, ...rest } = UniqueCaptureSchema.parse(rule);
  // On the whole path, a regex says the same as on the file's name when it can't reach a folder
  const withoutClasses = capture.pattern.replaceAll("[^/]", "").replace(/\\./g, "");
  const aboutName = capture.source === "basename" || (capture.pattern.endsWith("$") && !/[/^.]/.test(withoutClasses));
  if (!aboutName || capture.group !== 1) return byHand(rule, '"key" is the first group of a regex on the file\'s name');
  return { rules: [defined({ ...rest, id: rule.id, type: "no-repeats", files, of: "names", key: capture.pattern })], notes: [] };
}

/** A pattern that allows one text only becomes that text. */
function fieldValue(pattern: string): string {
  const text = pattern.startsWith("^") ? literalEnd(pattern.slice(1)) : null;
  return text === null || /^\/.+\/$/.test(text) ? `/${pattern}/` : text;
}

function convertPackageFields(rule: Rule): Converted {
  const { requiredFields, forbiddenFields, fieldPatterns, ...rest } = PackageFieldsSchema.parse(rule);
  const fields = new Map<string, string | boolean>(requiredFields.map((field) => [field, true]));
  for (const [field, pattern] of Object.entries(fieldPatterns)) fields.set(field, fieldValue(pattern));
  for (const field of forbiddenFields) fields.set(field, false);
  return { rules: [defined({ ...rest, id: rule.id, type: "package-json", fields: Object.fromEntries(fields) })], notes: [] };
}

function convertRetiredPath(rule: Rule): Converted {
  const { paths, ...rest } = RetiredPathSchema.parse(rule);
  const gone = paths.map(({ pattern, reason, migratedTo }) => [pattern, [reason, migratedTo && `Put it in ${migratedTo}`].filter(Boolean).join(". ")]);
  return { rules: [defined({ ...rest, id: rule.id, type: "files", gone: Object.fromEntries(gone) })], notes: [] };
}

/** What an assertion looked for, as a pattern. */
const ASSERTED = new Map([
  ["mustExportDefault", "\\bexport\\s+default\\b"],
  ["mustExportNamed", "\\bexport\\s+(?:const|let|var|function|class|interface|type|enum|async\\s+function)\\b"],
  ["mustBeModule", "\\b(?:import|export)\\s"],
]);

function convertFileContract(rule: Rule): Converted {
  const {
    files,
    forbiddenPatterns,
    requiredPatterns,
    requiredAnyPatterns,
    templatedRequiredPatterns,
    templatedRequiredAnyPatterns,
    templatedForbiddenPatterns,
    captureFromPath: capture,
    assertions: { mustNotImport, maxLines, ...asserted },
    ...rest
  } = FileContractSchema.parse(rule);

  const wanted = Object.entries(asserted).filter(([, value]) => value !== false && value !== undefined).map(([name]) => name);
  const gone = wanted.filter((name) => !ASSERTED.has(name));
  if (templatedForbiddenPatterns.length > 0) gone.push("templatedForbiddenPatterns");
  const templated = [...templatedRequiredPatterns, ...templatedRequiredAnyPatterns];
  if (capture !== undefined && templated.length > 0) {
    // {{name}} is what * stands for, so the capture has to be just that
    const end = capture.pattern.startsWith("([^/]+)") ? literalEnd(capture.pattern.slice("([^/]+)".length)) : null;
    const isName = end !== null && lastPart(files) === `*${end}` && capture.group === 1 && capture.transform === undefined;
    if (!isName) gone.push("captureFromPath");
  }
  if (gone.length > 0) return byHand(rule, `${gone.join(", ")} has no replacement`);

  const any = [...requiredAnyPatterns, ...templatedRequiredAnyPatterns];
  const has = [
    ...requiredPatterns,
    ...templatedRequiredPatterns,
    ...(any.length > 0 ? [`(?:${any.join("|")})`] : []),
    ...wanted.map((name) => ASSERTED.get(name) ?? ""),
  ].map((pattern) => pattern.replaceAll("{{capture}}", "{{name}}"));

  // There, ^ and $ meant the file's start and end
  const flagsFor = (patterns: string[]): string | undefined => (patterns.some(hasAnchor) ? "" : undefined);
  const notes: string[] = [];
  const noteFlags = (id: string, patterns: string[]): void => {
    if (patterns.some(hasAnchor)) notes.push(`${id}: ^ or $ means the start or end of the file here ("flags": ""); remove flags to mean the line`);
  };
  const { examples, ...shared } = rest;
  const rules: Rule[] = [];
  const requires = has.length > 0 || maxLines !== undefined;
  if (requires) {
    noteFlags(rule.id, has);
    const list = has.length > 0 ? oneOrList(has) : undefined;
    rules.push(defined({ ...shared, id: rule.id, type: "files", files, has: list, flags: flagsFor(has), maxLines, examples }));
  }
  if (forbiddenPatterns.length > 0 || mustNotImport.length > 0) {
    const id = requires ? `${rule.id}-forbids` : rule.id;
    noteFlags(id, forbiddenPatterns);
    if (requires) notes.push(`${rule.id}: what it forbids is now a rule of its own, ${id}`);
    rules.push(
      defined({
        ...shared,
        id,
        type: "only-in",
        files,
        code: forbiddenPatterns.length > 0 ? oneOrList(forbiddenPatterns) : undefined,
        flags: flagsFor(forbiddenPatterns),
        import: mustNotImport.length > 0 ? oneOrList(mustNotImport) : undefined,
        includeTypeImports: mustNotImport.length > 0 ? true : undefined,
        message: rest.message ?? "This is not allowed here",
        examples: requires ? undefined : examples,
      })
    );
  }
  return { rules, notes };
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
  ["file-pairing", "files"],
  ["retired-path", "files"],
  ["package-fields", "package-json"],
  ["duplicate-code", "no-repeats"],
  ["repeated-literal", "no-repeats"],
  ["unique-capture", "no-repeats"],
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
    case "file-pairing":
      return convertFilePairing(rule);
    case "retired-path":
      return convertRetiredPath(rule);
    case "package-fields":
      return convertPackageFields(rule);
    case "duplicate-code":
      return convertDuplicateCode(rule);
    case "repeated-literal":
      return convertRepeatedLiteral(rule);
    case "unique-capture":
      return convertUniqueCapture(rule);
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
  for (const entry of [config.extends ?? []].flat()) {
    const preset = typeof entry === "string" ? entry : entry.preset;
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
