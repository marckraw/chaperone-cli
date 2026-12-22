import type { ChaperoneConfig, CheckResult, CustomRule, RuleSummary } from "../types.ts";
import { canHaveExamples, formatDiagnostic, validateRule } from "../config-schema.ts";
import type { RuleRunnerOptions, RuleResult } from "./types.ts";
import { checkExamples } from "../rule-examples.ts";
import { runFilePairingRule, isFilePairingRule } from "./file-pairing.ts";
import { runFileContractRule, isFileContractRule } from "./file-contract.ts";
import { runRegexRule, isRegexRule } from "./regex.ts";
import { runPackageFieldsRule, isPackageFieldsRule } from "./package-fields.ts";
import { runComponentLocationRule, isComponentLocationRule } from "./component-location.ts";
import {
  runReactComponentCountRule,
  isReactComponentCountRule,
} from "./react-component-count.ts";
import { runCommandRule, isCommandRule } from "./command.ts";
import { runSymbolReferenceRule, isSymbolReferenceRule } from "./symbol-reference.ts";
import { runRetiredPathRule, isRetiredPathRule } from "./retired-path.ts";
import { runForbiddenImportRule, isForbiddenImportRule } from "./forbidden-import.ts";
import { runImportBoundaryRule, isImportBoundaryRule } from "./import-boundary.ts";
import { runPublicApiRule, isPublicApiRule } from "./public-api.ts";
import {
  runDirectiveExportPatternRule,
  isDirectiveExportPatternRule,
} from "./directive-export-pattern.ts";
import { runCommentIntegrityRule, isCommentIntegrityRule } from "./comment-integrity.ts";
import { runUniqueCaptureRule, isUniqueCaptureRule } from "./unique-capture.ts";
import { runRepeatedLiteralRule, isRepeatedLiteralRule } from "./repeated-literal.ts";
import { runDuplicateCodeRule, isDuplicateCodeRule } from "./duplicate-code.ts";
import { runReservedNamesRule, isReservedNamesRule } from "./reserved-names.ts";
import { runRegisteredInMapRule, isRegisteredInMapRule } from "./registered-in-map.ts";

export * from "./types.ts";
export { runReservedNamesRule, isReservedNamesRule } from "./reserved-names.ts";
export { runRegisteredInMapRule, isRegisteredInMapRule } from "./registered-in-map.ts";
export { runFilePairingRule, isFilePairingRule } from "./file-pairing.ts";
export { runFileContractRule, isFileContractRule } from "./file-contract.ts";
export { runRegexRule, isRegexRule } from "./regex.ts";
export { runPackageFieldsRule, isPackageFieldsRule } from "./package-fields.ts";
export { runComponentLocationRule, isComponentLocationRule } from "./component-location.ts";
export {
  runReactComponentCountRule,
  isReactComponentCountRule,
} from "./react-component-count.ts";
export { runCommandRule, isCommandRule } from "./command.ts";
export { runSymbolReferenceRule, isSymbolReferenceRule } from "./symbol-reference.ts";
export { runRetiredPathRule, isRetiredPathRule } from "./retired-path.ts";
export { runForbiddenImportRule, isForbiddenImportRule } from "./forbidden-import.ts";
export { runImportBoundaryRule, isImportBoundaryRule } from "./import-boundary.ts";
export { runPublicApiRule, isPublicApiRule } from "./public-api.ts";
export {
  runDirectiveExportPatternRule,
  isDirectiveExportPatternRule,
} from "./directive-export-pattern.ts";
export { runCommentIntegrityRule, isCommentIntegrityRule, findCommentProblems } from "./comment-integrity.ts";
export { runUniqueCaptureRule, isUniqueCaptureRule, findDuplicateCaptures } from "./unique-capture.ts";
export { runRepeatedLiteralRule, isRepeatedLiteralRule } from "./repeated-literal.ts";
export { runDuplicateCodeRule, isDuplicateCodeRule } from "./duplicate-code.ts";

/**
 * Result from running all custom rules
 */
export interface AllRulesResult {
  results: CheckResult[];
  byRule: Record<string, RuleResult>;
}

type Debug = RuleRunnerOptions["onDebug"];

/**
 * Run one rule with the runner for its type.
 */
async function dispatchRule(rule: CustomRule, options: RuleRunnerOptions, onDebug: Debug): Promise<RuleResult> {
  const typeLabel = rule.source ? `${rule.type}*` : rule.type;
  const excludeInfo = rule.exclude?.length ? ` (excluding: ${rule.exclude.join(", ")})` : "";
  const debug = (message: string) => onDebug?.(`  [${typeLabel}] ${rule.id}: ${message}${excludeInfo}`);

  if (isReservedNamesRule(rule)) {
    debug(`checking names reserved by "${rule.package}" in "${rule.files}"`);
    return runReservedNamesRule(rule, options);
  }
  if (isRegisteredInMapRule(rule)) {
    debug(`checking schemas in "${rule.files}" against "${rule.mapFile}"`);
    return runRegisteredInMapRule(rule, options);
  }

  if (isFilePairingRule(rule)) {
    debug(`checking pairing for "${rule.files}"`);
    return runFilePairingRule(rule, options);
  }
  if (isFileContractRule(rule)) {
    debug(`checking file contract in "${rule.files}"`);
    return runFileContractRule(rule, options);
  }
  if (isRegexRule(rule)) {
    debug(`${rule.mustMatch ? "must match" : "must NOT match"} /${rule.pattern}/ in "${rule.files}"`);
    return runRegexRule(rule, options);
  }
  if (isPackageFieldsRule(rule)) {
    debug(`checking package.json fields [${(rule.requiredFields ?? []).join(", ")}]`);
    return runPackageFieldsRule(rule, options);
  }
  if (isComponentLocationRule(rule)) {
    debug(`${rule.componentType} components ${rule.mustBeIn ? "must be in" : "must NOT be in"} "${rule.requiredLocation}"`);
    return runComponentLocationRule(rule, options);
  }
  if (isReactComponentCountRule(rule)) {
    debug(`limiting React components to ${rule.maxComponents ?? 1} per file in "${rule.files}"`);
    return runReactComponentCountRule(rule, options);
  }
  if (isCommandRule(rule)) {
    debug(`running command "${[rule.command, ...(rule.args ?? [])].join(" ").trim()}"`);
    return runCommandRule(rule, options);
  }
  if (isSymbolReferenceRule(rule)) {
    debug(`checking exported symbols from "${rule.sourceFiles}" against "${rule.targetFiles}"`);
    return runSymbolReferenceRule(rule, options);
  }
  if (isRetiredPathRule(rule)) {
    debug(`checking retired paths (${rule.paths.length} pattern(s))`);
    return runRetiredPathRule(rule, options);
  }
  if (isForbiddenImportRule(rule)) {
    debug(`checking forbidden imports in "${rule.files}"`);
    return runForbiddenImportRule(rule, options);
  }
  if (isImportBoundaryRule(rule)) {
    debug(`checking import boundaries across layers [${Object.keys(rule.layers).join(", ")}]`);
    return runImportBoundaryRule(rule, options);
  }
  if (isPublicApiRule(rule)) {
    debug(`checking public API imports for modules "${rule.modules}"`);
    return runPublicApiRule(rule, options);
  }
  if (isDirectiveExportPatternRule(rule)) {
    debug(`checking exports in files with "${rule.directive}"`);
    return runDirectiveExportPatternRule(rule, options);
  }
  if (isCommentIntegrityRule(rule)) {
    debug(`checking block comments in "${rule.files}"`);
    return runCommentIntegrityRule(rule, options);
  }
  if (isUniqueCaptureRule(rule)) {
    debug(`checking that /${rule.capture.pattern}/ captures a different key from each of "${rule.files}"`);
    return runUniqueCaptureRule(rule, options);
  }
  if (isRepeatedLiteralRule(rule)) {
    debug(`allowing each literal at most ${rule.maxOccurrences ?? 2} times in "${rule.files}"`);
    return runRepeatedLiteralRule(rule, options);
  }
  if (isDuplicateCodeRule(rule)) {
    debug(`looking for copies of ${rule.minTokens ?? 100}+ tokens in "${rule.files}"`);
    return runDuplicateCodeRule(rule, options);
  }

  // Unreachable for validated configs; never skip a rule silently.
  // SAFETY: compatibility: kept as in 1.x: reached only for a rule whose `type` no guard above
  // matched, which a validated config cannot have; it is read only to report it, assuming its `id`
  // is a string, as 1.x did.
  // oxlint-disable-next-line quality/no-chained-type-assertions -- compatibility: kept as in 1.x: reached only for a rule of a type no runner handles, which a validated config cannot have; `id` and `type` are read to report it
  const unknownRule = rule as unknown as { id: string; type?: unknown };
  return errorResult(unknownRule.id, `config/${unknownRule.id}`, `Unknown rule type "${String(unknownRule.type)}"`);
}

function errorResult(ruleId: string, ruleName: string, message: string): RuleResult {
  return {
    ruleId,
    results: [{ file: ".chaperone.json", rule: ruleName, message, severity: "error", source: "custom", ruleError: true }],
  };
}

/**
 * Run all custom rules
 */
export async function runAllRules(
  config: ChaperoneConfig,
  options: RuleRunnerOptions
): Promise<AllRulesResult> {
  const { onDebug } = options;
  const allResults: CheckResult[] = [];
  const byRule: Record<string, RuleResult> = {};
  const customRules = config.rules?.custom ?? [];

  onDebug?.(`Found ${customRules.length} custom rule(s) in config`);

  for (const [position, rule] of customRules.entries()) {
    // SAFETY: a programmatic caller may pass anything as a rule (validated just below), so `id` is
    // read as unknown; `?.` covers undefined.
    const rawId = (rule as { id?: unknown } | undefined)?.id;
    const ruleId = typeof rawId === "string" ? rawId : `#${position}`;

    // Configs loaded from disk are validated already; this guards programmatic callers.
    const problems = validateRule(rule, "config", ["rules", "custom", position]).diagnostics.filter(
      (diagnostic) => diagnostic.level === "error"
    );

    let result: RuleResult;
    if (problems.length > 0) {
      result = {
        ruleId,
        results: problems.map((diagnostic) => ({
          file: ".chaperone.json",
          rule: `config/${ruleId}`,
          message: `Invalid rule: ${formatDiagnostic(diagnostic)}`,
          ruleError: true,
          severity: "error",
          source: "custom",
        })),
      };
    } else {
      try {
        result = await dispatchRule(rule, options, onDebug);
        const broken = await checkExamples(rule, (one, inExample) => dispatchRule(one, inExample, undefined), options);
        result = { ...result, results: [...broken, ...result.results] };
      } catch (error) {
        // A crashing rule fails the check loudly instead of vanishing or aborting the run.
        const detail = error instanceof Error ? error.message : String(error);
        result = errorResult(ruleId, `${rule.type}/${ruleId}`, `Rule crashed: ${detail}`);
      }
    }

    byRule[ruleId] = result;
    allResults.push(...result.results);
    onDebug?.(result.results.length > 0 ? `    → ${result.results.length} issue(s) found` : "    → passed");
  }

  return {
    results: allResults,
    byRule,
  };
}

/**
 * The glob a rule's scope is defined by, for "matched no files" notices.
 */
function scopeDescription(rule: CustomRule): string {
  switch (rule.type) {
    case "symbol-reference":
      return `"sourceFiles" glob "${rule.sourceFiles}"`;
    case "import-boundary":
      return "none of its layer globs";
    case "retired-path":
    case "package-fields":
    case "command":
      return "its globs";
    default:
      return `"files" glob "${rule.files}"`;
  }
}

/**
 * Summarize what every rule did. A rule that scans files but whose globs matched
 * nothing is reported as "no-files": it passed only because it checked nothing.
 */
export function summarizeRules(rules: CustomRule[], byRule: Record<string, RuleResult>): RuleSummary[] {
  return rules.map((rule) => {
    const result = byRule[rule.id];
    const errors = result?.results.filter((entry) => entry.severity === "error").length ?? 0;
    const warnings = result?.results.filter((entry) => entry.severity === "warning").length ?? 0;
    const notices = [...(result?.notices ?? [])];
    const noFiles = result?.filesChecked === 0;
    // Rules that explain their own empty scope (e.g. public-api without modules) keep their notice
    if (noFiles && notices.length === 0) {
      notices.unshift(
        rule.type === "import-boundary"
          ? "none of its layer globs matched any file, so it checked nothing"
          : `${scopeDescription(rule)} matched no files, so it checked nothing`
      );
    }

    return {
      id: rule.id,
      type: rule.type,
      status: errors + warnings > 0 ? "failed" : noFiles ? "no-files" : "passed",
      filesChecked: result?.filesChecked,
      errors,
      warnings,
      notices,
      hasExamples: canHaveExamples(rule.type) ? rule.examples !== undefined : undefined,
      examples: errors + warnings > 0 ? rule.examples : undefined,
    };
  });
}
