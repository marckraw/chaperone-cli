/**
 * Schema and validation for .chaperone.json files and presets.
 *
 * Every config source (the user's file, local preset files and built-in presets) is
 * validated when it is loaded. Validation produces diagnostics:
 * - errors (unknown or removed rule types, invalid severities, missing or mistyped
 *   fields, invalid regexes or globs) stop the run with exit code 2;
 * - warnings (unknown fields, deprecated options, suspicious patterns) are reported
 *   alongside the results and never change the exit code.
 */

import { z } from "zod";
import { checkPinValue, isMisspelledPinKey, misspelledPinKeyMessage, PIN_FIELD } from "../launcher/pin.ts";
import { checkGlobSyntax, exactPaths, fileNamePart } from "../utils/glob.ts";
import { closestMatch, didYouMean } from "../utils/suggest.ts";
import { slashedRegex } from "../utils/text.ts";
import { CASE_TRANSFORMS, captureGroupsOf } from "./rules/utils/captures.ts";
import { TYPE_NAME } from "./rules/utils/type-names.ts";
import type { ConfigDiagnostic, CustomRule } from "./types.ts";

export const RULE_TYPES = [
  "only-in",
  "files",
  "package-json",
  "component-location",
  "react-component-count",
  "command",
  "symbol-reference",
  "layers",
  "directive-export-pattern",
  "comment-integrity",
  "no-repeats",
  "reserved-names",
  "registered-in-map",
] as const;

/** These run a command, or read installed packages or a whole TypeScript program. */
const TYPES_WITHOUT_EXAMPLES: ReadonlySet<string> = new Set(["command", "registered-in-map", "reserved-names"]);

/** Whether a rule of this type can be tried on the files of an example alone. */
export function canHaveExamples(type: string): boolean {
  return !TYPES_WITHOUT_EXAMPLES.has(type);
}

export type RuleType = (typeof RULE_TYPES)[number];

/**
 * Rule types that were removed, with what to use instead.
 */
export const REMOVED_RULE_TYPES: Readonly<Record<string, string>> = {
  regex:
    'was removed in chaperone 0.16.0. Use "only-in": rename "pattern" to "code". For "mustMatch": true, use ' +
    '"files" with the pattern in "has".',
  "forbidden-import":
    'was removed in chaperone 0.16.0. Use "only-in": a restriction\'s "source" becomes "import" (a module\'s name, or a ' +
    'regex between slashes), a checkPattern\'s "pattern" becomes "code", and each "allowedIn" with its message is a rule of its own.',
  "file-pairing":
    'was removed in chaperone 0.16.0. Use "files": "pair" becomes "needs", as in "files": "src/**/*.pure.ts" with ' +
    '"needs": "*.pure.test.ts". A regex still works: "needs": { "from": …, "to": … }.',
  "retired-path":
    'was removed in chaperone 0.16.0. Use "files": each path goes in "gone", with what to do instead, as in ' +
    '"gone": { "src/hooks/**": "Put it in src/features/<feature>/model/" }.',
  "file-contract":
    'was removed in chaperone 0.16.0. Use "files": "requiredPatterns" becomes "has" and "assertions.maxLines" becomes ' +
    '"maxLines". What a file must not have ("forbiddenPatterns", "mustNotImport") goes in an "only-in" rule.',
  "import-boundary":
    'was removed in chaperone 0.16.0. Use "layers": rename each layer\'s "allowImportsFrom" to "mayUse".',
  "public-api":
    'was removed in chaperone 0.16.0. Use "layers": "modules" goes in a layer, as in ' +
    '"layers": { "features": { "modules": "src/features/*" } }, with "barrelFile" as its "entry". "files" stays on the rule.',
  "package-fields":
    'was removed in chaperone 0.16.0. Use "package-json" with one map, "fields": true for a field that must be there, ' +
    'false for one that must not, a text for exactly that, and a regex between slashes: "packageManager": "/^pnpm@/".',
  "duplicate-code": 'was removed in chaperone 0.16.0. Use "no-repeats" with "of": "code". The options are the same.',
  "repeated-literal":
    'was removed in chaperone 0.16.0. Use "no-repeats" with "of": "strings". "maxOccurrences" becomes "max", ' +
    '"literalPattern" "matching", "contextPattern" "within", "contextFiles" "withinFiles", and in "allow" "literal" becomes "string".',
  "unique-capture":
    'was removed in chaperone 0.16.0. Use "no-repeats" with "of": "names". "capture" becomes "key", a regex on the ' +
    'file\'s name: "key": "^(\\\\d{4})_".',
  relationship:
    'was removed in chaperone 0.5.0. Use "files" with "needs" for a file that must be next to it, "has" for what it must ' +
    'have and "maxLines", and "only-in" for what it must not have.',
  "file-naming": 'was removed in chaperone 0.5.0. Use "files": rename "pattern" to "files", and say what must be next to it in "needs".',
  "file-structure":
    'was removed in chaperone 0.5.0. Use "files": "needs" for required companions and "gone" for unwanted locations. For ' +
    'anything else, a "command" rule can run your own check.',
  "file-suffix-content":
    'was removed in chaperone 0.5.0. Use "files" with the suffix in "files" (e.g. "src/**/*.presentational.tsx") and the ' +
    'patterns in "has", or "only-in" for what the files must not have.',
};

// ─── Shapes ──────────────────────────────────────────────────────────────────

const severity = z.enum(["error", "warning"]);

/**
 * A string of at least one character. zod 4's `.min(1)` also runs on a value that is not a string
 * (an empty array would be "empty" too); this check, like zod 3's, runs only on a string.
 */
const nonEmpty = z.string().check((ctx) => {
  if (ctx.value === "") {
    ctx.issues.push({
      code: "too_small",
      origin: "string",
      minimum: 1,
      inclusive: true,
      input: ctx.value,
      message: "must not be empty",
      continue: true,
    });
  }
});
const stringList = z.array(z.string());

/**
 * An array with a length check, reported the way zod 3 reported it: only for an array, and ahead
 * of its items' issues, since zod 3 checked the length before the items. zod 4's `.min()` and
 * `.length()` also run on a value that is not an array, and report after the items.
 */
function sizedArray<Item extends z.core.$ZodType>(
  item: Item,
  size: { min: number } | { exact: number },
  message?: string
) {
  return z.array(item).superRefine(
    (items, ctx) => {
      const exact = "exact" in size;
      const bound = exact ? size.exact : size.min;
      const common = {
        origin: "array",
        inclusive: true,
        exact,
        input: items,
        continue: true,
        ...(message === undefined ? {} : { message }),
      };
      let issue: z.core.$ZodRawIssue | undefined;
      if (items.length < bound) {
        issue = { code: "too_small", minimum: bound, ...common };
      } else if (exact && items.length > bound) {
        issue = { code: "too_big", maximum: bound, ...common };
      }
      // Each sized array is an object field, which zod parses with an issue list of its own, so the
      // issues already on it are its items'.
      if (issue) ctx.issues.unshift(issue);
    },
    { when: (payload) => Array.isArray(payload.value) }
  );
}

/**
 * A whole number, checked the way zod 3's `z.number().int()` checked it, so the diagnostics stay
 * as they were: Infinity (what JSON.parse gives for 1e400) is a number, integers beyond the safe
 * range pass, and a fraction is reported without stopping the range checks after it.
 * zod 4's `z.number().int()` rejects the first two and stops at the third.
 */
const integer = z.custom<number>().check((ctx) => {
  const value: unknown = ctx.value;
  if (typeof value !== "number" || Number.isNaN(value)) {
    ctx.issues.push({ code: "invalid_type", expected: "number", input: value });
  } else if (!Number.isInteger(value)) {
    ctx.issues.push({ code: "invalid_type", expected: "integer", input: value, continue: true });
  }
});

const examplePath = nonEmpty.describe("Path from the project root");

const exampleShape = z.object({
  file: examplePath.describe("Where the code would be, as a path from the project root"),
  code: z.string().describe("The file's whole content"),
  with: z.record(examplePath, z.string()).optional().describe("Other files the example needs, by path"),
});

const baseRuleShape = {
  type: z.string(),
  id: nonEmpty.describe("Unique identifier for the rule"),
  severity: severity.describe("error fails the check; warning is reported only"),
  exclude: stringList.optional().describe("Glob patterns excluded from this rule"),
  disabled: z.boolean().optional().describe("Set to true to switch off a rule inherited from a preset"),
  source: z.string().optional().describe("Where the rule came from (written by chaperone analyze before 0.14; not read)"),
  originalText: z.string().optional().describe("Instruction the rule came from (not read)"),
  message: z.string().optional().describe("Custom violation message"),
  examples: z
    .object({
      bad: z.array(exampleShape).min(1).describe("Code the rule must flag"),
      good: z.array(exampleShape).optional().describe("Code the rule must let pass"),
    })
    .optional()
    .describe("Checked on every run, and shown with a violation"),
};

const caseTransform = z.enum(CASE_TRANSFORMS).describe("Case a capture is converted to: fan-stack → FanStack, fanStack, fan-stack, fan_stack");

const patternScope = z
  .enum(["code", "file"])
  .describe('Where the pattern looks: "code" (default) skips comments in JavaScript and TypeScript files, "file" does not');

const pairShape = z.object({
  from: nonEmpty.describe("Regex applied to the file path"),
  to: z.string().describe("Replacement producing the companion path"),
});

const noRepeatsShape = {
  ...baseRuleShape,
  type: z.literal("no-repeats"),
  files: nonEmpty.describe("Glob for the files to compare"),
};

const atLeastOne = integer.check(z.gte(1, "must be at least 1"));

/** The options of each kind of no-repeats rule. */
const NO_REPEATS_SCHEMAS = {
  code: z.object({
    ...noRepeatsShape,
    of: z.literal("code"),
    minTokens: atLeastOne.optional().describe("Fewest tokens a copy has (default 100)"),
    minLines: atLeastOne.optional().describe("Fewest lines a copy spans (default 5)"),
    allow: z
      .array(
        z.object({
          files: sizedArray(nonEmpty, { exact: 2 }, "must name exactly two files"),
          reason: nonEmpty.describe("Why the copy is kept"),
        })
      )
      .optional(),
  }),
  strings: z.object({
    ...noRepeatsShape,
    of: z.literal("strings"),
    max: atLeastOne.optional().describe("Most times a string may appear (default 2)"),
    matching: nonEmpty.optional().describe("Regex the whole string must match to count"),
    minTokens: atLeastOne.optional().describe("Fewest whitespace-separated tokens a string needs to count"),
    within: nonEmpty.optional().describe("Regex on the code: only strings in the places it finds count"),
    withinFiles: stringList.optional().describe("Globs for files where every string counts"),
    ignoreOrder: z.boolean().optional().describe("The same tokens in any order are the same string"),
    allow: z.array(z.object({ string: nonEmpty, reason: nonEmpty.describe("Why this string may repeat") })).optional(),
  }),
  names: z.object({
    ...noRepeatsShape,
    of: z.literal("names"),
    key: nonEmpty.describe("Regex on the file's name: the key is its first group, or all it matched"),
  }),
};

export const RULE_SCHEMAS = {
  "reserved-names": z.object({
    ...baseRuleShape,
    type: z.literal("reserved-names"),
    includeTypes: z.boolean().optional(),
    package: nonEmpty.regex(/^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/, "must be a package name"),
    files: nonEmpty,
    compare: sizedArray(z.enum(["file-name", "folder-name", "exported-identifier", "component-name"]), { min: 1 }).optional(),
    caseSensitive: z.boolean().optional(),
    allow: stringList.optional(),
  }),
  "registered-in-map": z.object({
    ...baseRuleShape,
    type: z.literal("registered-in-map"),
    files: nonEmpty,
    mapFile: nonEmpty,
    mapExport: nonEmpty.optional(),
    schemaExport: nonEmpty.optional(),
    exceptionsFile: nonEmpty.optional().describe("JSON file mapping schema names to the reason they are not in the map"),
  }),
  "only-in": z.object({
    ...baseRuleShape,
    type: z.literal("only-in"),
    files: nonEmpty.describe("Glob for the files to look in"),
    code: z.union([nonEmpty, stringList]).optional().describe("Regex, or several, for code that belongs in allowedIn"),
    import: z
      .union([nonEmpty, stringList])
      .optional()
      .describe('Module, or several: a name ("lodash", "@tauri-apps/*"), or a regex between slashes ("/^lodash/")'),
    types: z
      .union([nonEmpty, stringList])
      .optional()
      .describe('Name of a type, or several ("any", "React.FC"), where it is written as a type (TypeScript)'),
    comments: z.boolean().optional().describe("true: every comment (JavaScript and TypeScript)"),
    allowedComments: stringList
      .optional()
      .describe('Regexes for comments that are fine anywhere, tested on their first line without the signs ("^@ts-expect-error")'),
    allowedIn: stringList.optional().describe("Globs for the files it belongs in (default: none)"),
    message: z.string().describe("Violation message"),
    in: patternScope.optional(),
    flags: z
      .string()
      .optional()
      .describe('RegExp flags for "code" (default "m": ^ and $ match at line boundaries). "g" is added automatically'),
    reportOnce: z.boolean().optional().describe("Report only the first place in each file"),
    includeTypeImports: z.boolean().optional().describe("Count type-only imports too (default: false)"),
  }),
  files: z.object({
    ...baseRuleShape,
    type: z.literal("files"),
    files: nonEmpty.optional().describe("Glob for the files to check. Files it names one by one must exist"),
    needs: z
      .union([
        nonEmpty,
        stringList,
        pairShape.extend({
          transform: z
            .union([caseTransform, z.record(z.string(), caseTransform)])
            .optional()
            .describe('Case transform for the captures "to" substitutes: every group, or by group number or name'),
        }),
      ])
      .optional()
      .describe('What must be next to each file: a path from its folder, where * is what * in "files" matched ("*.test.ts")'),
    has: z
      .union([nonEmpty, stringList])
      .optional()
      .describe('Regex, or several, that each file must match. {{name}} is what * in "files" matched'),
    maxLines: integer.check(z.nonnegative()).optional().describe("The most lines a file may have"),
    gone: z
      .record(z.string(), z.string())
      .optional()
      .describe("Globs for places where nothing belongs any more, each with what to do instead"),
    in: patternScope.optional(),
    flags: z.string().optional().describe('RegExp flags for "has" (default "m": ^ and $ match at line boundaries)'),
  }),
  "package-json": z.object({
    ...baseRuleShape,
    type: z.literal("package-json"),
    fields: z
      .record(z.string(), z.union([z.boolean(), nonEmpty]))
      .describe("What each field must be: true (there), false (not there), a text (exactly this) or a regex between slashes"),
  }),
  "component-location": z.object({
    ...baseRuleShape,
    type: z.literal("component-location"),
    files: nonEmpty,
    componentType: z.enum(["presentational", "stateful"]),
    requiredLocation: nonEmpty,
    mustBeIn: z.boolean(),
  }),
  "react-component-count": z.object({
    ...baseRuleShape,
    type: z.literal("react-component-count"),
    files: nonEmpty,
    maxComponents: integer.check(z.gte(1, "must be at least 1")).optional(),
    ignoreNames: stringList.optional(),
  }),
  command: z.object({
    ...baseRuleShape,
    type: z.literal("command"),
    command: nonEmpty,
    args: stringList.optional(),
    cwd: z.string().optional(),
    timeoutMs: integer.check(z.positive()).optional(),
    expectedExitCode: integer.optional(),
    stdoutPattern: z.string().optional(),
    stderrPattern: z.string().optional(),
    output: z
      .literal("results")
      .optional()
      .describe('"results": stdout is a JSON result list, each result reported and baselined on its own'),
  }),
  "symbol-reference": z.object({
    ...baseRuleShape,
    type: z.literal("symbol-reference"),
    sourceFiles: nonEmpty,
    targetFiles: nonEmpty,
    targetPair: pairShape.optional(),
    symbolKinds: z.array(z.enum(["function-declaration", "function-variable"])).optional(),
    symbolPattern: z.string().optional(),
    ignoreSymbols: stringList.optional(),
  }),
  layers: z.object({
    ...baseRuleShape,
    type: z.literal("layers"),
    layers: z.record(
      z.string(),
      z.object({
        files: nonEmpty.optional().describe("Glob for the layer's files (default: everything in its modules)"),
        mayUse: stringList.optional().describe("Names of the layers it may import from (default: any). With modules, its own name lets them use each other"),
        modules: nonEmpty.optional().describe('Glob for folders that others import only through their entry ("src/features/*")'),
        entry: nonEmpty.optional().describe('A module\'s entry file (default "index.ts")'),
      })
    ),
    files: nonEmpty
      .optional()
      .describe("Glob for the files whose imports are checked (default: the layers' files; with modules, all code)"),
    includeTypeImports: z.boolean().optional().describe("Check type-only imports too (default: true)"),
    includeDynamicImports: z.boolean().optional().describe('Check import("x") too (default: true)'),
  }),
  "directive-export-pattern": z.object({
    ...baseRuleShape,
    type: z.literal("directive-export-pattern"),
    files: nonEmpty,
    directive: nonEmpty,
    allowedExportNamePatterns: sizedArray(z.string(), { min: 1 }, "must contain at least one pattern"),
  }),
  "comment-integrity": z.object({
    ...baseRuleShape,
    type: z.literal("comment-integrity"),
    files: nonEmpty.describe("Glob for JavaScript and TypeScript files to scan"),
  }),
  // Which of NO_REPEATS_SCHEMAS a rule has to follow depends on its `of`: see schemaOf
  "no-repeats": z.object({
    ...noRepeatsShape,
    of: z.enum(["code", "strings", "names"]).describe("What must not be there twice"),
  }),
} satisfies Record<RuleType, z.ZodObject>;

/** The tools `chaperone check` ran before 0.15.0: `rules.<tool>` settings still load, and do nothing. */
const RETIRED_TOOL_SETTINGS = { typescript: "TypeScript", eslint: "ESLint", prettier: "Prettier" } as const;

const toolConfigSchema = z.object({
  enabled: z.boolean().optional(),
  extensions: stringList.optional(),
  args: stringList.optional(),
});

/**
 * Top-level shape of a config file or local preset file.
 * `rules.custom` entries are validated individually by {@link validateRule}.
 */
const presetWithSettings = z.looseObject({ preset: z.string() });

export const configFileSchema = z.object({
  $schema: z.string().optional(),
  // Validated by checkPinValue (exact version, "did you mean" suggestions), not by zod.
  [PIN_FIELD]: z.unknown().optional().describe("The Chaperone version this project runs, e.g. \"0.10.0\""),
  name: z.string().optional(),
  description: z.string().optional(),
  settings: z.record(z.string(), z.unknown()).optional().describe("In a preset: what a project can fill in"),
  version: z.string().optional(),
  // The loader says what is wrong inside an entry; it knows the preset and its settings
  extends: z.union([z.string(), presetWithSettings, z.array(z.union([z.string(), presetWithSettings]))]).optional(),
  project: z.looseObject({}).optional(),
  rules: z
    .object({
      typescript: toolConfigSchema.optional(),
      eslint: toolConfigSchema.optional(),
      prettier: toolConfigSchema.optional(),
      custom: z.array(z.unknown()).optional(),
    })
    .optional(),
  include: stringList.optional(),
  exclude: stringList.optional(),
  integrations: z
    .object({
      respectEslintIgnore: z.boolean().optional(),
      respectPrettierIgnore: z.boolean().optional(),
      useTypescriptPaths: z.boolean().optional(),
    })
    .optional(),
  aiInstructions: z
    .object({
      autoDetect: z.boolean().optional(),
      files: stringList.optional(),
      extractRules: z.boolean().optional(),
    })
    .optional(),
});

// ─── Validation ──────────────────────────────────────────────────────────────

type PathSegment = string | number;

export function formatPath(segments: readonly PathSegment[]): string {
  let out = "";
  for (const segment of segments) {
    out += typeof segment === "number" ? `[${segment}]` : out === "" ? segment : `.${segment}`;
  }
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** The schema inside `.optional()`, `.nullable()` and `.default()`. */
function unwrap(schema: z.core.$ZodType): z.core.$ZodType {
  let current = schema;
  while (current instanceof z.ZodOptional || current instanceof z.ZodNullable || current instanceof z.ZodDefault) {
    current = current.unwrap();
  }
  return current;
}

interface UnknownKey {
  path: PathSegment[];
  key: string;
  known: string[];
}

/**
 * Walk a value alongside its schema and collect keys the schema does not declare.
 */
function collectUnknownKeys(
  schema: z.core.$ZodType,
  value: unknown,
  path: PathSegment[],
  out: UnknownKey[]
): void {
  const inner = unwrap(schema);

  if (inner instanceof z.ZodObject) {
    // A loose object (z.looseObject) keeps every key it does not declare.
    if (!isPlainObject(value) || inner.def.catchall instanceof z.ZodUnknown) {
      return;
    }
    const shape: Record<string, z.core.$ZodType> = inner.shape;
    const known = Object.keys(shape);
    for (const [key, child] of Object.entries(value)) {
      const childSchema = shape[key];
      if (!childSchema) {
        out.push({ path: [...path, key], key, known });
      } else {
        collectUnknownKeys(childSchema, child, [...path, key], out);
      }
    }
  } else if (inner instanceof z.ZodArray) {
    if (Array.isArray(value)) {
      value.forEach((item, index) => collectUnknownKeys(inner.element, item, [...path, index], out));
    }
  } else if (inner instanceof z.ZodRecord) {
    if (isPlainObject(value)) {
      for (const [key, child] of Object.entries(value)) {
        collectUnknownKeys(inner.valueType, child, [...path, key], out);
      }
    }
  }
}

/**
 * The schema the value at `path` is checked against, through objects, arrays and records;
 * undefined where the path leaves the schema.
 */
function schemaAt(schema: z.core.$ZodType, path: readonly PathSegment[]): z.core.$ZodType | undefined {
  let current = unwrap(schema);
  for (const segment of path) {
    let next: z.core.$ZodType | undefined;
    if (current instanceof z.ZodObject && typeof segment === "string") {
      const shape: Record<string, z.core.$ZodType> = current.shape;
      next = Object.hasOwn(shape, segment) ? shape[segment] : undefined;
    } else if (current instanceof z.ZodArray && typeof segment === "number") {
      next = current.element;
    } else if (current instanceof z.ZodRecord) {
      next = current.valueType;
    }
    if (next === undefined) return undefined;
    current = unwrap(next);
  }
  return current;
}

/**
 * A zod issue path as config path segments. zod allows symbol keys; a parsed JSON value has none.
 */
function issuePath(issue: z.core.$ZodIssue): PathSegment[] {
  return issue.path.map((segment) => (typeof segment === "symbol" ? String(segment) : segment));
}

// oxlint-disable-next-line quality/no-unknown-returns -- returns whatever an invalid config holds at the path; the callers narrow it
function valueAt(root: unknown, path: readonly PathSegment[]): unknown {
  let current = root;
  for (const segment of path) {
    if (current === null || typeof current !== "object") return undefined;
    // SAFETY: `current` is a non-null object (checked above), and reading any key of one is
    // defined: the own or inherited value, or undefined.
    current = (current as Record<string | number, unknown>)[segment];
  }
  return current;
}

/**
 * Turn a zod issue into a human-readable sentence. The wording is the one chaperone used with
 * zod 3, whose issue codes it was written against.
 *
 * @param schema the schema `root` was parsed with, which tells a literal from an enum
 */
function describeIssue(issue: z.core.$ZodIssue, schema: z.core.$ZodType, root: unknown): string {
  const path = issuePath(issue);
  const field = path.length > 0 ? `"${formatPath(path)}"` : "value";
  const received = valueAt(root, path);

  switch (issue.code) {
    case "invalid_type": {
      if (received === undefined) {
        return `missing required field ${field}`;
      }
      // zod 3 called a record an object.
      const expected = issue.expected === "record" ? "object" : issue.expected;
      return `${field} must be ${expected === "array" ? "an array" : `a ${expected}`} (got ${describeType(received)})`;
    }
    case "invalid_value": {
      // zod 4 reports a wrong literal and a wrong enum option with the same code.
      if (schemaAt(schema, path) instanceof z.ZodLiteral) {
        return `${field} must be ${JSON.stringify(issue.values[0])}`;
      }
      if (received === undefined) {
        return `missing required field ${field}`;
      }
      // zod 3 reported an enum given anything but a string as a wrong type, listing its options.
      if (typeof received !== "string") {
        const expected = issue.values.map((option) => `'${String(option)}'`).join(" | ");
        return `${field} must be a ${expected} (got ${describeType(received)})`;
      }
      const options = issue.values.map((option) => `"${String(option)}"`).join(", ");
      const suggestion = didYouMean(received, issue.values.map(String));
      return `${field} must be one of ${options} (got ${JSON.stringify(received)})${suggestion}`;
    }
    case "too_small":
      if (issue.origin === "array") {
        return `${field} ${issue.message.startsWith("must") ? issue.message : `must contain at least ${String(issue.minimum)} item(s)`}`;
      }
      if (issue.origin === "string") {
        return `${field} must not be empty`;
      }
      return `${field} ${issue.message.startsWith("must") ? issue.message : `must be at least ${String(issue.minimum)}`}`;
    case "invalid_union":
      return `${field} has an invalid value (got ${describeType(received)})`;
    default:
      return `${field}: ${issue.message}`;
  }
}

function compileCheck(pattern: string, flags?: string): string | null {
  try {
    new RegExp(pattern, flags);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

interface RuleIssueSink {
  error(message: string, path?: PathSegment[]): void;
  warning(message: string, path?: PathSegment[]): void;
}

/** The flags a rule's patterns run with, or null when they aren't valid. */
function effectiveFlags(flags: unknown, sink: RuleIssueSink): string | null {
  if (typeof flags !== "string") return "m";
  const invalid = [...flags].filter((flag) => !"dimsuvgy".includes(flag));
  if (invalid.length === 0) return flags.replace(/[gy]/g, "");
  sink.error(`"flags" contains unsupported flag(s) "${invalid.join("")}"; allowed: d, i, m, s, u, v`, ["flags"]);
  return null;
}

/** The path of each value of a field that takes one or a list. */
function pathsOf(rule: Record<string, unknown>, field: string): PathSegment[][] {
  const value = rule[field];
  if (value === undefined) return [];
  return Array.isArray(value) ? value.map((_, index) => [field, index]) : [[field]];
}

/** A pattern that starts with what only a comment holds: `//`, `/*`, TODO, @ts-ignore, eslint-disable. */
const STARTS_WITH_COMMENT =
  /^(?:\^|\\s[*+]|\\b|\(\?:|\()*(?:\/\/|\\\/\\\/|\\?\/\\\*|TODO\b|FIXME\b|HACK\b|XXX\b|@ts-(?:ignore|expect-error|nocheck)|(?:eslint|oxlint|biome|prettier|stylelint)-(?:disable|ignore))/;

/** Such a rule would check nothing, and never say so. */
function warnWhenOnlyInComments(pattern: string, path: PathSegment[], sink: RuleIssueSink): void {
  if (!STARTS_WITH_COMMENT.test(pattern)) return;
  sink.warning(
    `/${pattern}/ looks for a comment, and comments are skipped; add "in": "file" to find it there (or "in": "code" if it is meant for code)`,
    path
  );
}

function checkNeedsRegex(needs: Record<string, unknown>, regex: (path: PathSegment[]) => void, sink: RuleIssueSink): void {
  regex(["needs", "from"]);
  const { from, transform } = needs;
  if (typeof from !== "string" || compileCheck(from) !== null || !isPlainObject(transform)) return;
  const groups = captureGroupsOf(new RegExp(from));
  for (const key of Object.keys(transform)) {
    const exists = /^\d+$/.test(key) ? Number(key) >= 1 && Number(key) <= groups.count : groups.names.includes(key);
    if (!exists) sink.error(`"needs.transform" names group "${key}", which "needs.from" does not have`, ["needs", "transform", key]);
  }
}

/** Examples for a type that can't have them, and paths outside the project. */
function checkExampleSemantics(rule: Record<string, unknown>, type: RuleType, sink: RuleIssueSink): void {
  const examples = rule["examples"];
  if (!isPlainObject(examples)) return;
  if (!canHaveExamples(type)) {
    sink.error(`"${type}" rules can't have examples: they need more than the example's own files`, ["examples"]);
    return;
  }
  for (const kind of ["bad", "good"]) {
    const list: unknown = examples[kind];
    if (!Array.isArray(list)) continue;
    list.forEach((example: unknown, index) => {
      if (!isPlainObject(example)) return;
      const beside = isPlainObject(example["with"]) ? Object.keys(example["with"]) : [];
      for (const path of [example["file"], ...beside]) {
        if (typeof path === "string" && /^(?:[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)) {
          sink.error(`"${path}" must be a path inside the project`, ["examples", kind, index]);
        }
      }
    });
  }
}

/**
 * Checks the zod shapes cannot express: regex and glob syntax, cross-field requirements.
 */
function checkRuleSemantics(rule: Record<string, unknown>, type: RuleType, sink: RuleIssueSink): void {
  const regex = (path: PathSegment[], flags?: string) => {
    const value = valueAt(rule, path);
    if (typeof value !== "string") return;
    const problem = compileCheck(value, flags);
    if (problem) {
      sink.error(`"${formatPath(path)}" is not a valid regular expression: ${problem}`, path);
    }
  };
  const regexList = (field: string) => {
    const value = rule[field];
    if (Array.isArray(value)) value.forEach((_, index) => regex([field, index]));
  };
  const glob = (path: PathSegment[]) => {
    const value = valueAt(rule, path);
    if (typeof value !== "string") return;
    const problem = checkGlobSyntax(value);
    if (problem) {
      sink.error(`"${formatPath(path)}" is not a valid glob: ${problem}`, path);
    }
  };
  const globList = (path: PathSegment[]) => {
    const value = valueAt(rule, path);
    if (Array.isArray(value)) value.forEach((_, index) => glob([...path, index]));
  };

  globList(["exclude"]);

  switch (type) {
    case "only-in": {
      glob(["files"]);
      globList(["allowedIn"]);
      const flags = effectiveFlags(rule["flags"], sink);
      if (flags === null) break;
      const patterns = pathsOf(rule, "code");
      for (const path of patterns) {
        regex(path, flags);
        const pattern = valueAt(rule, path);
        if (typeof pattern !== "string") continue;
        if (rule["in"] === undefined) warnWhenOnlyInComments(pattern, path, sink);
        if (compileCheck(pattern, flags) === null && new RegExp(pattern, flags).test("")) {
          sink.warning(
            `/${pattern}/ can match an empty string (e.g. a trailing "|"), so it would match everywhere; its zero-length matches are ignored and only non-empty matches count`,
            path
          );
        }
      }
      const imports = pathsOf(rule, "import");
      for (const path of imports) {
        const pattern = valueAt(rule, path);
        const source = typeof pattern === "string" ? slashedRegex(pattern) : null;
        const problem = source === null ? null : compileCheck(source);
        if (problem) sink.error(`invalid regex ${String(pattern)}: ${problem}`, path);
      }
      const types = pathsOf(rule, "types");
      for (const path of types) {
        const name = valueAt(rule, path);
        if (typeof name === "string" && !TYPE_NAME.test(name)) sink.error(`"${name}" isn't the name of a type: write it as "any" or "React.FC"`, path);
      }
      for (const path of pathsOf(rule, "allowedComments")) {
        const pattern = valueAt(rule, path);
        const problem = typeof pattern === "string" ? compileCheck(pattern) : null;
        if (problem) sink.error(`invalid regex ${String(pattern)}: ${problem}`, path);
        else if (typeof pattern === "string" && new RegExp(pattern).test("")) {
          sink.warning(`/${pattern}/ matches any comment, so none is reported`, path);
        }
      }
      if (rule["allowedComments"] !== undefined && rule["comments"] !== true) {
        sink.warning('"allowedComments" has no effect without "comments": true', ["allowedComments"]);
      }
      if (patterns.length + imports.length + types.length === 0 && rule["comments"] !== true) {
        sink.error('defines nothing to look for: add "code", "import", "types" or "comments"');
      }
      break;
    }
    case "files": {
      glob(["files"]);
      const files = rule["files"];
      const { needs, gone } = rule;
      if (isPlainObject(gone)) {
        for (const pattern of Object.keys(gone)) {
          const problem = checkGlobSyntax(pattern);
          if (problem) sink.error(`"${pattern}" in "gone" is not a valid glob: ${problem}`, ["gone", pattern]);
        }
      }
      const perFile = ["needs", "has", "maxLines"].filter((field) => rule[field] !== undefined);
      if (typeof files !== "string") {
        if (perFile.length > 0) sink.error(`"${perFile.join('", "')}" needs "files": the files to check`);
        else if (!isPlainObject(gone) || Object.keys(gone).length === 0) {
          sink.error('defines nothing to check: add "files" with "needs", "has" or "maxLines", or add "gone"');
        }
        break;
      }
      if (perFile.length === 0 && exactPaths(files).length === 0) {
        sink.error('defines nothing to check in "files": add "needs", "has" or "maxLines", or name the exact file that must exist');
      }

      const hasName = fileNamePart(files) !== null;
      const noName = `"${files}" doesn't say what that is: its last part needs exactly one *, as in "src/**/*.pure.ts"`;
      for (const path of pathsOf(rule, "needs")) {
        const needed = valueAt(rule, path);
        if (typeof needed === "string" && needed.includes("*") && !hasName) sink.error(`"${needed}" has a *, but ${noName}`, path);
      }
      if (isPlainObject(needs)) checkNeedsRegex(needs, regex, sink);

      const flags = effectiveFlags(rule["flags"], sink);
      if (flags === null) break;
      for (const path of pathsOf(rule, "has")) {
        const pattern = valueAt(rule, path);
        if (typeof pattern !== "string") continue;
        if (pattern.includes("{{name}}") && !hasName) sink.error(`/${pattern}/ has {{name}}, but ${noName}`, path);
        const problem = compileCheck(pattern.replaceAll("{{name}}", "name"), flags);
        if (problem) sink.error(`"${formatPath(path)}" is not a valid regular expression: ${problem}`, path);
        else if (rule["in"] === undefined) warnWhenOnlyInComments(pattern, path, sink);
      }
      break;
    }
    case "package-json": {
      const { fields } = rule;
      if (!isPlainObject(fields)) break;
      if (Object.keys(fields).length === 0) sink.error('defines nothing to check: add a field to "fields", as in "scripts.test": true');
      for (const [field, wanted] of Object.entries(fields)) {
        const source = typeof wanted === "string" ? slashedRegex(wanted) : null;
        const problem = source === null ? null : compileCheck(source);
        if (problem) sink.error(`"${field}" in "fields" is not a valid regular expression: ${problem}`, ["fields", field]);
      }
      break;
    }
    case "component-location":
    case "reserved-names":
    case "registered-in-map":
      glob(["files"]);
      break;
    case "react-component-count":
      glob(["files"]);
      break;
    case "command":
      regex(["stdoutPattern"]);
      regex(["stderrPattern"]);
      if (rule["output"] === "results") {
        for (const field of ["stdoutPattern", "stderrPattern"]) {
          if (rule[field] !== undefined) {
            sink.error(
              `"${field}" cannot be combined with "output": "results": the result list is the verdict, so list every violation in it`,
              [field]
            );
          }
        }
      }
      break;
    case "symbol-reference":
      glob(["sourceFiles"]);
      glob(["targetFiles"]);
      regex(["symbolPattern"]);
      regex(["targetPair", "from"]);
      break;
    case "layers": {
      glob(["files"]);
      const layers = rule["layers"];
      if (!isPlainObject(layers)) break;
      const names = Object.keys(layers);
      let checks = false;
      for (const [name, layer] of Object.entries(layers)) {
        if (!isPlainObject(layer)) continue;
        glob(["layers", name, "files"]);
        glob(["layers", name, "modules"]);
        if (layer["files"] === undefined && layer["modules"] === undefined) {
          sink.error(`layer "${name}" has no files: add "files" or "modules"`, ["layers", name]);
        }
        if (layer["entry"] !== undefined && layer["modules"] === undefined) {
          sink.warning(`"entry" of layer "${name}" has no effect without "modules"`, ["layers", name, "entry"]);
        }
        const mayUse = layer["mayUse"];
        if (mayUse !== undefined || layer["modules"] !== undefined) checks = true;
        if (!Array.isArray(mayUse)) continue;
        mayUse.forEach((reference, index) => {
          if (typeof reference === "string" && !names.includes(reference)) {
            sink.error(`layer "${name}" may use unknown layer "${reference}"${didYouMean(reference, names)}`, ["layers", name, "mayUse", index]);
          }
        });
      }
      if (names.length === 0) sink.error('"layers" must define at least one layer', ["layers"]);
      else if (!checks) sink.error('defines nothing to check: give a layer "mayUse" or "modules"', ["layers"]);
      break;
    }
    case "directive-export-pattern":
      glob(["files"]);
      regexList("allowedExportNamePatterns");
      break;
    case "comment-integrity":
      glob(["files"]);
      break;
    case "no-repeats": {
      glob(["files"]);
      regex(["key"]);
      globList(["withinFiles"]);
      regex(["matching"]);
      regex(["within"], "m");
      const { within, withinFiles } = rule;
      if (typeof within === "string" && compileCheck(within, "m") === null && new RegExp(within, "m").test("")) {
        sink.warning(`"within" /${within}/ can match an empty string, so it would match everywhere; its zero-length matches are ignored`, ["within"]);
      }
      if (Array.isArray(withinFiles) && withinFiles.length > 0 && within === undefined) {
        sink.warning('"withinFiles" has no effect without "within": every string counts already', ["withinFiles"]);
      }
      const seen = new Map<string, number>();
      const allow = Array.isArray(rule["allow"]) ? rule["allow"] : [];
      allow.forEach((entry, index) => {
        if (!isPlainObject(entry)) return;
        if (entry["files"] !== undefined) globList(["allow", index, "files"]);
        if (typeof entry["string"] !== "string") return;
        const text = entry["string"].trim();
        const first = seen.get(text);
        if (first === undefined) seen.set(text, index);
        else sink.warning(`"allow[${index}]" repeats "allow[${first}]" ("${text}")`, ["allow", index]);
      });
      break;
    }
  }
}

type NoRepeatsKind = keyof typeof NO_REPEATS_SCHEMAS;

function isNoRepeatsKind(value: unknown): value is NoRepeatsKind {
  return typeof value === "string" && Object.hasOwn(NO_REPEATS_SCHEMAS, value);
}

/** The kinds of no-repeats rule that have this option. */
function kindsWith(option: string): string[] {
  return Object.entries(NO_REPEATS_SCHEMAS).flatMap(([kind, schema]) => (Object.hasOwn(schema.shape, option) ? [kind] : []));
}

/** The fields a rule may have: for no-repeats they depend on what must not repeat. */
function schemaOf(type: RuleType, rule: Record<string, unknown>): z.ZodObject {
  if (type === "no-repeats" && isNoRepeatsKind(rule["of"])) return NO_REPEATS_SCHEMAS[rule["of"]];
  return RULE_SCHEMAS[type];
}

export interface RuleValidation {
  diagnostics: ConfigDiagnostic[];
  /** The normalized rule, or null when it has errors */
  rule: CustomRule | null;
}

/**
 * Validate one entry of `rules.custom`.
 *
 * @param raw the entry as written in the source
 * @param source where it came from (file path or preset name)
 * @param path JSON path of the entry, e.g. ["rules", "custom", 3]
 */
export function validateRule(raw: unknown, source: string, path: PathSegment[]): RuleValidation {
  const diagnostics: ConfigDiagnostic[] = [];
  const ruleId = isPlainObject(raw) && typeof raw["id"] === "string" ? raw["id"] : undefined;
  const add = (level: "error" | "warning", message: string, subPath: PathSegment[] = []) => {
    diagnostics.push({ level, source, path: formatPath([...path, ...subPath]), ruleId, message });
  };

  if (!isPlainObject(raw)) {
    add("error", `rule must be an object (got ${describeType(raw)})`);
    return { diagnostics, rule: null };
  }

  if (typeof raw["id"] !== "string" || raw["id"].trim() === "") {
    add("error", 'missing required field "id"');
  }

  const type = raw["type"];

  // A disabled entry only needs an id: it switches off a rule with the same id.
  if (raw["disabled"] === true) {
    // SAFETY: widening only: a readonly tuple of strings is a readonly string[], so `includes`
    // takes any string.
    if (typeof type === "string" && !(RULE_TYPES as readonly string[]).includes(type)) {
      add("warning", `disabled rule has unknown type "${type}"`, ["type"]);
    }
    return {
      diagnostics,
      // SAFETY: compatibility: kept as in 1.x: a disabled entry with an `id` and no error is
      // returned as written, typed as a CustomRule although it may have only `id` and `disabled`;
      // the loader reads those two and drops it before any runner sees it.
      // oxlint-disable-next-line quality/no-chained-type-assertions -- compatibility: kept as in 1.x: a disabled entry needs only an `id`, so it is not a full CustomRule; the loader reads its `id` and `disabled` and drops it before any runner sees it
      rule: diagnostics.some((d) => d.level === "error") ? null : (raw as unknown as CustomRule),
    };
  }

  if (type === undefined) {
    add("error", 'missing required field "type"');
    return { diagnostics, rule: null };
  }
  if (typeof type !== "string") {
    add("error", `"type" must be a string (got ${describeType(type)})`, ["type"]);
    return { diagnostics, rule: null };
  }

  const removed = REMOVED_RULE_TYPES[type];
  if (removed) {
    add("error", `rule type "${type}" ${removed}`, ["type"]);
    return { diagnostics, rule: null };
  }

  // SAFETY: widening only: a readonly tuple of strings is a readonly string[], so `includes` takes
  // any string.
  if (!(RULE_TYPES as readonly string[]).includes(type)) {
    add(
      "error",
      `unknown rule type "${type}"${didYouMean(type, RULE_TYPES)}. Valid types: ${RULE_TYPES.join(", ")}`,
      ["type"]
    );
    return { diagnostics, rule: null };
  }

  // SAFETY: the `includes` check above returned unless `type` is one of RULE_TYPES.
  const ruleType = type as RuleType;
  const schema = schemaOf(ruleType, raw);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      add("error", describeIssue(issue, schema, raw), issuePath(issue));
    }
  }

  const unknownKeys: UnknownKey[] = [];
  collectUnknownKeys(schema, raw, [], unknownKeys);
  for (const unknown of unknownKeys) {
    const kinds = ruleType === "no-repeats" && unknown.path.length === 1 ? kindsWith(unknown.key) : [];
    if (kinds.length > 0) {
      add("error", `"${unknown.key}" is only for "of": "${kinds.join('" or "')}"`, unknown.path);
      continue;
    }
    const suggestion = closestMatch(unknown.key, unknown.known);
    add(
      "warning",
      `unknown field "${formatPath(unknown.path)}" is ignored${suggestion ? ` (did you mean "${suggestion}"?)` : ""}`,
      unknown.path
    );
  }

  const sink: RuleIssueSink = {
    error: (message, subPath) => add("error", message, subPath),
    warning: (message, subPath) => add("warning", message, subPath),
  };
  checkRuleSemantics(raw, ruleType, sink);
  checkExampleSemantics(raw, ruleType, sink);

  if (diagnostics.some((diagnostic) => diagnostic.level === "error")) {
    return { diagnostics, rule: null };
  }

  // SAFETY: compatibility: kept as in 1.x: no error was found, but validation checked the values
  // the zod shape and the checks above read from `raw`. Returning `raw` itself rather than zod's
  // parsed copy assumes it gives the same values when read again, which a parsed JSON object does
  // and an object with getters need not. Unknown fields stay on it.
  // oxlint-disable-next-line quality/no-chained-type-assertions -- the zod shape for this type and the checks above found no error, so the entry has a CustomRule's fields; unknown fields stay on it, as in 1.x
  return { diagnostics, rule: raw as unknown as CustomRule };
}

/**
 * Validate the top-level shape of a config or preset file.
 * Does not validate `rules.custom` entries (see {@link validateRule}).
 */
export function validateConfigShape(raw: unknown, source: string): ConfigDiagnostic[] {
  const diagnostics: ConfigDiagnostic[] = [];

  if (!isPlainObject(raw)) {
    diagnostics.push({
      level: "error",
      source,
      message: `config must be a JSON object (got ${describeType(raw)})`,
    });
    return diagnostics;
  }

  const parsed = configFileSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      diagnostics.push({
        level: "error",
        source,
        path: formatPath(issuePath(issue)),
        message: describeIssue(issue, configFileSchema, raw),
      });
    }
  }

  if (raw[PIN_FIELD] !== undefined) {
    const pin = checkPinValue(raw[PIN_FIELD]);
    if (!pin.ok) diagnostics.push({ level: "error", source, path: PIN_FIELD, message: pin.message });
  }

  const unknownKeys: UnknownKey[] = [];
  collectUnknownKeys(configFileSchema, raw, [], unknownKeys);
  for (const unknown of unknownKeys) {
    // A misspelled pin pins nothing, and the project would run whichever version is installed.
    if (unknown.path.length === 1 && !(PIN_FIELD in raw) && isMisspelledPinKey(unknown.key)) {
      diagnostics.push({ level: "error", source, path: unknown.key, message: misspelledPinKeyMessage(unknown.key) });
      continue;
    }
    const suggestion = closestMatch(unknown.key, unknown.known);
    diagnostics.push({
      level: "warning",
      source,
      path: formatPath(unknown.path),
      message: `unknown field "${formatPath(unknown.path)}" is ignored${suggestion ? ` (did you mean "${suggestion}"?)` : ""}`,
    });
  }

  // Switched off already is what it does now, so only a tool someone may count on is worth a warning.
  const settings = isPlainObject(raw["rules"]) ? raw["rules"] : {};
  for (const [tool, label] of Object.entries(RETIRED_TOOL_SETTINGS)) {
    const setting = settings[tool];
    if (!isPlainObject(setting) || setting["enabled"] === false) continue;
    diagnostics.push({
      level: "warning",
      source,
      path: formatPath(["rules", tool]),
      message: `Chaperone no longer runs ${label} (since 0.15.0), so this setting does nothing: run ${label} in the project's own scripts and CI, then remove it`,
    });
  }

  for (const field of ["include", "exclude"] as const) {
    const value = raw[field];
    if (!Array.isArray(value)) continue;
    value.forEach((pattern, index) => {
      if (typeof pattern !== "string") return;
      const problem = checkGlobSyntax(pattern);
      if (problem) {
        diagnostics.push({
          level: "error",
          source,
          path: formatPath([field, index]),
          message: `"${field}[${index}]" is not a valid glob: ${problem}`,
        });
      }
    });
  }

  return diagnostics;
}

/**
 * Render a diagnostic as one line: `source › path (rule "id"): message`.
 */
export function formatDiagnostic(diagnostic: ConfigDiagnostic): string {
  const location = [diagnostic.source, diagnostic.path].filter(Boolean).join(" › ");
  const rule = diagnostic.ruleId ? ` (rule "${diagnostic.ruleId}")` : "";
  return `${location}${rule}: ${diagnostic.message}`;
}
