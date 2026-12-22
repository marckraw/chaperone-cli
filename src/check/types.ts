import type { BaselineEntry } from "./baseline/baseline.ts";

/**
 * Unified check result format
 */
export interface CheckResult {
  file: string;
  rule: string; // e.g., "regex/no-console", "command/oxlint"
  message: string;
  line?: number;
  column?: number;
  severity: "error" | "warning";
  source?: string; // The source of the rule ("custom" for the rules in the configuration)
  suggestion?: string;
  /**
   * The rule could not check, so this is not a violation: an invalid pattern, a crash,
   * a file it could not parse. Never baselined; the rule's baseline entries count as unverified.
   * Set it with `ruleError()` from ./rule-error.
   */
  ruleError?: true;
  /**
   * The violation's identity, when the rule knows it better than its text does (a command rule's
   * result list). Replaces the computed baseline fingerprint.
   */
  fingerprint?: string;
  /**
   * The rule's own message, when `message` is the config's custom one and leaves out a count the
   * rule's own message has ("has 312 lines"). The baseline fingerprint is computed from it instead
   * of `message`, so a count that changes is a new violation whatever the message says.
   */
  defaultMessage?: string;
  // Additional context for debugging/fixing
  context?: {
    matchedText?: string; // For regex: the text that matched
    surroundingLines?: string[]; // Lines around the error for context
    field?: string; // For package-fields: which field
    expectedValue?: string; // What was expected
    actualValue?: string; // What was found
    componentType?: string; // For component-location: presentational/stateful
    symbol?: string; // For symbol-reference: symbol that should be referenced
    command?: string; // For command: executed command
    exitCode?: number; // For command: actual exit code
    commandOutput?: string; // For command: stderr/stdout details
    detectedPatterns?: string[]; // What patterns were detected (e.g., hooks found)
    locations?: string[]; // For repeated-literal and duplicate-code: every place involved, "path:line" or "path:start-end"
  };
}

/**
 * A problem found in the configuration itself (not in the code being checked).
 * Errors stop the run (exit code 2); warnings are reported alongside the results.
 */
export interface ConfigDiagnostic {
  level: "error" | "warning";
  /** Where the problem is: a config file path relative to cwd, or a built-in preset name */
  source: string;
  /** JSON path inside the source, e.g. "rules.custom[2].severity" */
  path?: string;
  /** Id of the rule the problem belongs to, when known */
  ruleId?: string;
  message: string;
}

/**
 * What happened to one custom rule during a check.
 */
export interface RuleSummary {
  id: string;
  type: string;
  /**
   * passed/failed: the rule checked at least one file (or does not scan files);
   * no-files: its file globs matched nothing, so it checked nothing
   */
  status: "passed" | "failed" | "no-files";
  /** Files selected by the rule's globs (undefined for rules that do not scan files) */
  filesChecked?: number;
  errors: number;
  warnings: number;
  /** Scope notices, e.g. a glob that matched no files */
  notices: string[];
  /** Whether the rule has examples; undefined for types that can't have any */
  hasExamples?: boolean;
  /** The rule's examples, when it found something: what is wrong, and what to write instead */
  examples?: RuleExamples;
}

/**
 * Summary of check results
 */
export interface CheckSummary {
  totalFiles: number;
  totalErrors: number;
  totalWarnings: number;
  duration: number;
  success: boolean;
  results: CheckResult[];
  bySource: Record<string, CheckResult[]>;
  /** Configuration warnings (unknown fields, deprecated options, ...) */
  diagnostics?: ConfigDiagnostic[];
  /** What each custom rule did, including rules whose globs matched no files */
  rules?: RuleSummary[];
  /** Rules switched off with `disabled: true` */
  disabledRules?: Array<{ id: string; source: string }>;
  /** Set when custom rules were limited to files changed since a git ref (`--since`) */
  since?: { ref: string; changedFiles: number };
  /** Directories (ending in "/") and files that could not be read, so were not checked */
  unreadable?: string[];
  /** Set when a baseline was applied: `results` and the counts then hold only the new violations */
  baseline?: BaselineReport;
}

/**
 * What applying `.chaperone-baseline.json` did to a check.
 */
export interface BaselineReport {
  /** The baseline file, relative to cwd */
  file: string;
  /** Violations the baseline covers: not counted, never fail the check */
  baselined: CheckResult[];
  /** Entries that no longer occur: `chaperone baseline` removes them */
  stale: BaselineEntry[];
  /** Entries that did not occur, but whose file was not checked this run */
  unverified: BaselineEntry[];
  /**
   * Entries written by Chaperone 0.14.2 or older for a count rule with a custom message: they do not
   * record the count, so they cover the violation at any size. `chaperone baseline` records it.
   */
  unsized?: BaselineEntry[];
}

/**
 * Check options passed from CLI
 */
export interface CheckOptions {
  configPath?: string;
  cwd: string;
  format: "text" | "json" | "ai";
  quiet?: boolean;
  noWarnings?: boolean;
  include?: string[];
  exclude?: string[];
  debug?: boolean;
  /** ANSI colours in text output (default: false) */
  color?: boolean;
  /** Limit file-scoped custom rules to files changed since this git ref */
  since?: string;
  /** Apply `.chaperone-baseline.json` when it exists (default: true) */
  useBaseline?: boolean;
}

/**
 * Base interface for all custom rules
 */
export interface BaseRule {
  type: string;
  id: string;
  severity: "error" | "warning";
  exclude?: string[]; // Glob patterns to exclude from this rule (e.g., ["**/*.test.ts", "src/generated/**"])
  disabled?: boolean; // Override a preset rule to disable it
  examples?: RuleExamples;
}

/** One file a rule is tried on, and what is beside it. Paths are relative to the project root. */
export interface RuleExample {
  file: string;
  code: string;
  /** Other files the example needs, by path: a companion, or a module it imports */
  with?: Record<string, string>;
}

/** Code the rule must flag, and code it must let pass. Checked on every run. */
export interface RuleExamples {
  bad: RuleExample[];
  good?: RuleExample[];
}

/**
 * Where a rule came from. Not read; `chaperone analyze` wrote it before 0.14.0.
 */
export interface AIGeneratedMetadata {
  source?: string; // File it was extracted from (e.g., "CLAUDE.md")
  originalText?: string; // The original instruction text
}

/**
 * File pairing rule - map each matched file path to a companion path and enforce existence/non-existence
 * Also supports simple $1-style transforms (legacy file-naming syntax)
 */
/** A case a path capture is converted to: `fan-stack` → `FanStack`, `fanStack`, `fan-stack`, `fan_stack` */
export type CaseTransform = "pascal" | "camel" | "kebab" | "snake";

export interface FilePairingRule extends BaseRule, AIGeneratedMetadata {
  type: "file-pairing";
  files: string; // Glob for source files
  pair: {
    from: string; // Regex pattern applied to relative file path
    to: string; // Replacement string
    /** Case transform for the captures `to` substitutes: every group, or by group number/name */
    transform?: CaseTransform | Record<string, CaseTransform>;
  };
  mustExist?: boolean; // true = companion must exist, false = companion must NOT exist
  requireTransformMatch?: boolean; // true = rule errors when pair.from doesn't match a file path
  message?: string;
}

/**
 * File contract assertions - semantic content checks beyond regex
 */
export interface FileContractAssertions {
  firstLine?: string; // First non-empty, non-comment line must match (string or regex)
  mustExportDefault?: boolean;
  mustExportNamed?: boolean;
  mustNotImport?: string[]; // Module patterns that must not be imported (supports * glob)
  mustImport?: string[]; // Module patterns that must be imported
  maxLines?: number;
  minLines?: number;
  mustHaveJSDoc?: boolean; // Exported functions must have JSDoc
  maxExports?: number;
  mustBeModule?: boolean; // Must have at least one import or export
}

/**
 * File contract rule - enforce required/forbidden content patterns per file with optional filename capture templating
 */
export interface FileContractRule extends BaseRule, AIGeneratedMetadata {
  type: "file-contract";
  files: string; // Glob for files to check
  requiredPatterns?: string[]; // Patterns that must match each file
  requiredAnyPatterns?: string[]; // At least one pattern must match each file
  forbiddenPatterns?: string[]; // Patterns that must not match each file
  captureFromPath?: {
    pattern: string; // Regex pattern applied to file path or basename
    group?: number | string; // Capture group index or named group
    source?: "path" | "basename"; // Defaults to path
    transform?: CaseTransform; // Case the capture is converted to before {{capture}} substitution
  };
  templatedRequiredPatterns?: string[]; // Supports {{capture}} placeholder
  templatedRequiredAnyPatterns?: string[]; // Supports {{capture}} placeholder
  templatedForbiddenPatterns?: string[]; // Supports {{capture}} placeholder
  assertions?: FileContractAssertions; // Semantic content checks
  message?: string;
}

/**
 * Regex rule - search for forbidden/required patterns
 */
export interface RegexRule extends BaseRule, AIGeneratedMetadata {
  type: "regex";
  pattern: string; // Regex to find
  files: string; // Glob for files
  message: string;
  mustMatch?: boolean; // true = must exist, false = must NOT exist (default)
  /** "code" (default): skip matches in comments. "file": the whole file, comments included. */
  in?: "code" | "file";
  reportOnce?: boolean; // true = report only first match per file (useful for file-level rules like "must use .tsx")
  /** RegExp flags (default "m": ^ and $ match per line). "g" is always added. */
  flags?: string;
  /** @deprecated Use mustMatch. `forbidden: true` means `mustMatch: false`. Normalized away at load time. */
  forbidden?: boolean;
}

/**
 * Package fields rule - validate package.json has required fields
 */
export interface PackageFieldsRule extends BaseRule, AIGeneratedMetadata {
  type: "package-fields";
  requiredFields?: string[]; // Fields that must exist (supports dot notation: "scripts.build")
  forbiddenFields?: string[]; // Fields that must NOT exist
  fieldPatterns?: Record<string, string>; // Field value must match regex pattern
  message?: string;
}

/**
 * Component location rule - ensure component types are in correct folders
 */
export interface ComponentLocationRule extends BaseRule, AIGeneratedMetadata {
  type: "component-location";
  files: string; // Glob for component files to check
  componentType: "presentational" | "stateful"; // Type of component to check
  requiredLocation: string; // Folder/pattern where these components should be
  mustBeIn: boolean; // true = must be in location, false = must NOT be in location
  message?: string;
}

/**
 * React component count rule - limit how many React components may live in a file
 */
export interface ReactComponentCountRule extends BaseRule, AIGeneratedMetadata {
  type: "react-component-count";
  files: string; // Glob for React component files to scan
  maxComponents?: number; // Default: 1
  ignoreNames?: string[]; // Component names to ignore
  message?: string;
}

/**
 * Command rule - run command-based invariant checks
 */
export interface CommandRule extends BaseRule, AIGeneratedMetadata {
  type: "command";
  command: string; // Executable to run (e.g., "node", "npm")
  args?: string[]; // Command arguments
  cwd?: string; // Optional working directory (relative to project root)
  timeoutMs?: number; // Optional command timeout (default: 30000)
  expectedExitCode?: number; // Optional expected exit code (default: 0)
  stdoutPattern?: string; // Optional regex that stdout must match
  stderrPattern?: string; // Optional regex that stderr must match
  /** "results": stdout is a JSON result list, each result reported (and baselined) on its own */
  output?: "results";
  message?: string;
}

/**
 * Symbol reference rule - ensure exported symbols are referenced in target files
 */
export interface SymbolReferenceRule extends BaseRule, AIGeneratedMetadata {
  type: "symbol-reference";
  sourceFiles: string; // Glob for source files that define exported symbols
  targetFiles: string; // Glob for files where symbols must be referenced
  targetPair?: {
    from: string; // Regex pattern applied to source file path
    to: string; // Replacement string to resolve the paired target file
  };
  symbolKinds?: Array<"function-declaration" | "function-variable">;
  symbolPattern?: string; // Optional regex to filter symbol names
  ignoreSymbols?: string[]; // Symbols to ignore
  message?: string;
}

/**
 * Retired path rule - prevent files in deprecated directories
 */
export interface RetiredPathRule extends BaseRule, AIGeneratedMetadata {
  type: "retired-path";
  paths: Array<{
    pattern: string; // Glob for retired location
    reason?: string; // Why retired
    migratedTo?: string; // Where to put files instead
  }>;
  message?: string;
}


/**
 * Forbidden import rule - restrict imports to specific files
 */
export interface ForbiddenImportRule extends BaseRule, AIGeneratedMetadata {
  type: "forbidden-import";
  files: string; // Glob for files to scan
  restrictions?: Array<{
    source: string; // Regex matching import source
    allowedIn?: string[]; // Globs for files where this import IS allowed (default: nowhere)
    message?: string;
  }>;
  checkPatterns?: Array<{
    pattern: string; // Regex matching code usage (e.g., "\\binvoke\\(")
    in?: "code" | "file"; // default: "code", which skips matches in comments
    allowedIn?: string[]; // default: nowhere
    message?: string;
  }>;
  includeTypeImports?: boolean; // default: false (type imports are safe)
  message?: string;
}

/**
 * Import boundary rule - enforce architectural layer boundaries
 */
export interface ImportBoundaryRule extends BaseRule, AIGeneratedMetadata {
  type: "import-boundary";
  layers: Record<
    string,
    {
      files: string; // Glob for layer files
      allowImportsFrom: string[]; // Layer names allowed to import from
    }
  >;
  includeTypeImports?: boolean; // default: true
  includeDynamicImports?: boolean; // default: true
  message?: string;
}

/**
 * Public API rule - enforce barrel file imports
 */
export interface PublicApiRule extends BaseRule, AIGeneratedMetadata {
  type: "public-api";
  modules: string; // Glob for module roots (e.g., "src/features/*")
  files: string; // Glob for files to check
  barrelFile?: string; // Default: "index.ts"
  allowSameModule?: boolean; // Default: true
  message?: string;
}

/**
 * Directive export pattern rule - enforce export naming conventions only when a file starts with a specific directive.
 */
export interface DirectiveExportPatternRule extends BaseRule, AIGeneratedMetadata {
  type: "directive-export-pattern";
  files: string; // Glob for files to scan
  directive: string; // e.g. "use client"
  allowedExportNamePatterns: string[]; // Regex patterns export names must match
  message?: string;
}

/**
 * Repeated literal rule - the same string literal may appear at most maxOccurrences times
 */
export interface RepeatedLiteralRule extends BaseRule, AIGeneratedMetadata {
  type: "repeated-literal";
  files: string; // Glob for files to scan
  literalPattern?: string; // Regex the whole (whitespace-normalized) literal must match
  minTokens?: number; // Fewest whitespace-separated tokens a literal needs to count (default: 1)
  contextPattern?: string; // Regex on the code: only literals in its contexts count (default: every literal)
  contextFiles?: string[]; // Globs for files where every literal counts, whatever contextPattern says
  ignoreOrder?: boolean; // Literals with the same tokens in any order are the same (default: false)
  maxOccurrences?: number; // Most occurrences allowed (default: 2)
  allow?: Array<{
    literal: string; // A literal allowed to repeat (compared like the literals)
    reason: string; // Why
  }>;
  message?: string;
}

/**
 * Duplicate code rule - copied blocks of at least minTokens tokens
 */
export interface DuplicateCodeRule extends BaseRule, AIGeneratedMetadata {
  type: "duplicate-code";
  files: string; // Glob for files to compare
  minTokens?: number; // Fewest tokens a copy has (default: 100)
  minLines?: number; // Fewest lines a copy spans (default: 5)
  allow?: Array<{
    files: [string, string]; // Paths or globs of two files whose copies are kept on purpose
    reason: string; // Why
  }>;
  message?: string;
}

/**
 * Comment integrity rule - block comments a merge broke (a lost opener or closer)
 */
export interface CommentIntegrityRule extends BaseRule, AIGeneratedMetadata {
  type: "comment-integrity";
  files: string; // Glob for JavaScript / TypeScript files to scan
  message?: string;
}

/**
 * Unique capture rule - no two files may capture the same key from their paths
 */
export interface UniqueCaptureRule extends BaseRule, AIGeneratedMetadata {
  type: "unique-capture";
  files: string; // Glob for the files whose keys must be unique
  capture: {
    pattern: string; // Regex applied to the path (or basename)
    group?: number; // Capture group holding the key (default 1)
    source?: "path" | "basename"; // What the pattern is applied to (default "path")
  };
  message?: string;
}

/**
 * Reserve names exported by an installed package.
 */
export interface ReservedNamesRule extends BaseRule, AIGeneratedMetadata {
  type: "reserved-names";
  package: string;
  files: string;
  /** Include type-only exports as reserved names (default false). */
  includeTypes?: boolean;
  compare?: Array<"file-name" | "folder-name" | "exported-identifier" | "component-name">;
  caseSensitive?: boolean;
  allow?: string[];
  message?: string;
}

export interface RegisteredInMapRule extends BaseRule, AIGeneratedMetadata {
  type: "registered-in-map";
  files: string;
  mapFile: string;
  /** Default export, or the sole named export. Set explicitly when there are several. */
  mapExport?: string;
  /** Default export, or the sole named export, in each schema file. */
  schemaExport?: string;
  /** JSON file mapping schema names to the reason they are not in the map; listed names pass */
  exceptionsFile?: string;
  message?: string;
}

/** Union of all custom rule types. */
export type CustomRule =
  | ReservedNamesRule
  | RegisteredInMapRule
  | FilePairingRule
  | FileContractRule
  | RegexRule
  | PackageFieldsRule
  | ComponentLocationRule
  | ReactComponentCountRule
  | CommandRule
  | SymbolReferenceRule
  | RetiredPathRule
  | ForbiddenImportRule
  | ImportBoundaryRule
  | PublicApiRule
  | DirectiveExportPatternRule
  | CommentIntegrityRule
  | UniqueCaptureRule
  | RepeatedLiteralRule
  | DuplicateCodeRule;

/**
 * @deprecated Use RegexRule with source metadata instead
 */
export type AIInstructionsRule = RegexRule;

/**
 * Settings for a tool `chaperone check` ran before 0.15.0.
 * @deprecated Not read since 0.15.0: Chaperone runs no other tools; accepted so old configs load.
 */
export interface ToolConfig {
  enabled?: boolean;
  extensions?: string[];
  args?: string[];
}

/**
 * AI instructions configuration
 * @deprecated Not read since 0.14.0, when `chaperone analyze` was removed; accepted so old configs load.
 */
export interface AIInstructionsConfig {
  autoDetect: boolean;
  files: string[];
  extractRules: boolean;
}

/**
 * Rules configuration in .chaperone.json
 */
export interface RulesConfig {
  /** @deprecated Not read since 0.15.0 */
  typescript?: ToolConfig;
  /** @deprecated Not read since 0.15.0 */
  eslint?: ToolConfig;
  /** @deprecated Not read since 0.15.0 */
  prettier?: ToolConfig;
  custom?: CustomRule[];
}

/**
 * Project detection info (from init command)
 */
export interface ProjectConfig {
  typescript?: {
    detected: boolean;
    configPath?: string;
    settings?: Record<string, unknown>;
  };
  eslint?: {
    detected: boolean;
    configPath?: string;
    configFormat?: string;
  };
  prettier?: {
    detected: boolean;
    configPath?: string;
  };
  packageManager?: {
    name: string;
    lockfile?: string;
  };
}

/**
 * Full chaperone configuration
 */
export interface ChaperoneConfig {
  /** The Chaperone version this project runs (read by the launcher; only in the project's own config) */
  chaperoneVersion?: string;
  version: string;
  extends?: string[]; // Preset specifiers (e.g., "chaperone/react-layered", "./local-preset.json")
  project?: ProjectConfig;
  rules?: RulesConfig;
  include?: string[];
  exclude?: string[];
  integrations?: {
    respectEslintIgnore?: boolean;
    respectPrettierIgnore?: boolean;
    useTypescriptPaths?: boolean;
  };
  aiInstructions?: AIInstructionsConfig;
}

/**
 * Exclude patterns that always apply. User and preset `exclude` lists are added to these.
 * `node_modules` and `.git` match at any depth; `/dist` and `/build` only at the project root.
 */
export const DEFAULT_EXCLUDE: readonly string[] = ["node_modules", ".git", "/dist", "/build"];

/**
 * Default configuration values
 */
export const DEFAULT_CONFIG: ChaperoneConfig = {
  version: "1.0.0",
  rules: {
    custom: [],
  },
  include: ["src/**/*"],
  exclude: [],
  aiInstructions: {
    autoDetect: true,
    files: [
      "AGENTS.md",
      "CLAUDE.md",
      "GEMINI.md",
      "CODEX.md",
      ".cursorrules",
      ".cursor/rules/*.mdc",
      ".github/copilot-instructions.md",
      ".instructions.md",
    ],
    extractRules: true,
  },
};

/**
 * AI instruction file info
 * @deprecated Nothing produces it since 0.14.0, when `chaperone analyze` was removed.
 */
export interface AIInstructionFile {
  path: string;
  name: string;
  tool: string; // e.g., "Claude Code", "GitHub Copilot", etc.
  content: string;
}
