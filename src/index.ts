/**
 * Chaperone - Code enforcer library
 *
 * Programmatic API for running code convention checks
 */

export { VERSION } from "./version.ts";

// Init command exports
export { runInit, detectProjectTools } from "./init/index.ts";
export type {
  ChaperoneConfig as InitChaperoneConfig,
  DetectionResult,
  InitOptions,
  TypeScriptDetection,
  ESLintDetection,
  PrettierDetection,
  PackageManagerDetection,
} from "./init/index.ts";

// Check command exports
export {
  check,
  checkAndFormat,
  createCheckOptions,
  loadConfig,
  loadConfigWithDiagnostics,
  validateConfig,
  ConfigError,
  getEffectivePatterns,
  runAllTools,
  runAllRules,
  format,
  formatText,
  formatJson,
  formatAI,
} from "./check/index.ts";

export type {
  CheckResult,
  CheckSummary,
  CheckOptions,
  ConfigDiagnostic,
  RuleSummary,
  RunnerSummary,
  LoadedConfig,
  ChaperoneConfig,
  CustomRule,
  ReservedNamesRule,
  RegisteredInMapRule,
  FilePairingRule,
  FileContractRule,
  RegexRule,
  PackageFieldsRule,
  ComponentLocationRule,
  ReactComponentCountRule,
  CommandRule,
  SymbolReferenceRule,
  RetiredPathRule,
  ForbiddenImportRule,
  ImportBoundaryRule,
  PublicApiRule,
  DirectiveExportPatternRule,
  CommentIntegrityRule,
  UniqueCaptureRule,
  RepeatedLiteralRule,
  DuplicateCodeRule,
  AIGeneratedMetadata,
  AIInstructionFile,
  ToolConfig,
  RulesConfig,
} from "./check/index.ts";

// Analyze command exports
export { analyze, runAnalyze, formatAnalyzeResult } from "./analyze/index.ts";
export type { AnalyzeOptions, AnalyzeResult, SkippedInstruction } from "./analyze/index.ts";

// Utils exports
export { execCommand, findNpmBinary, commandExists } from "./utils/process.ts";
export { globSync, matchGlob, getAllFiles } from "./utils/glob.ts";
export { fileExists, readJsonFile, readTextFile, findFirstExisting, joinPath } from "./utils/fs.ts";
export { copyToClipboard } from "./utils/clipboard.ts";
