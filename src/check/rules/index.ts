import type { ChaperoneConfig, CheckResult, CustomRule, RuleSummary } from "../types.ts";
import { canHaveExamples, formatDiagnostic, validateRule } from "../config-schema.ts";
import type { RuleRunnerOptions, RuleResult } from "./types.ts";
import { checkExamples } from "../rule-examples.ts";
import { describeRule } from "../run/describe.ts";
import { crashed, dispatchRule, runRule } from "../run/dispatch.ts";
import { runRules } from "../run/threads.ts";

export * from "./types.ts";
export { runReservedNamesRule, isReservedNamesRule } from "./reserved-names.ts";
export { runRegisteredInMapRule, isRegisteredInMapRule } from "./registered-in-map.ts";
export { runFilesRule, isFilesRule } from "./files.ts";
export { runOnlyInRule, isOnlyInRule } from "./only-in.ts";
export { runPackageJsonRule, isPackageJsonRule } from "./package-json.ts";
export { runComponentLocationRule, isComponentLocationRule } from "./component-location.ts";
export {
  runReactComponentCountRule,
  isReactComponentCountRule,
} from "./react-component-count.ts";
export { runCommandRule, isCommandRule } from "./command.ts";
export { runSymbolReferenceRule, isSymbolReferenceRule } from "./symbol-reference.ts";
export { runLayersRule, isLayersRule } from "./layers.ts";
export {
  runDirectiveExportPatternRule,
  isDirectiveExportPatternRule,
} from "./directive-export-pattern.ts";
export { runCommentIntegrityRule, isCommentIntegrityRule, findCommentProblems } from "./comment-integrity.ts";
export { runNoRepeatsRule, isNoRepeatsRule } from "./no-repeats.ts";

/**
 * Result from running all custom rules
 */
export interface AllRulesResult {
  results: CheckResult[];
  byRule: Record<string, RuleResult>;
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

  // Configs loaded from disk are validated already; this guards programmatic callers.
  const problemsOf = customRules.map((rule, position) =>
    validateRule(rule, "config", ["rules", "custom", position]).diagnostics.filter((diagnostic) => diagnostic.level === "error")
  );
  // To debug, the rules run one by one, so that the last line says which one takes long or never ends
  const resultOf = onDebug ? null : await runRules(customRules.filter((_, position) => problemsOf[position]?.length === 0), options);

  for (const [position, rule] of customRules.entries()) {
    // SAFETY: a programmatic caller may pass anything as a rule (validated above), so `id` is
    // read as unknown; `?.` covers undefined.
    const rawId = (rule as { id?: unknown } | undefined)?.id;
    const ruleId = typeof rawId === "string" ? rawId : `#${position}`;
    const problems = problemsOf[position] ?? [];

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
      onDebug?.(describeRule(rule));
      result = resultOf?.get(rule) ?? (await runRule(rule, options));
      if (!result.crashed) {
        try {
          const broken = await checkExamples(rule, (one, inExample) => dispatchRule(one, inExample), options);
          result = { ...result, results: [...broken, ...result.results] };
        } catch (error) {
          result = crashed(rule, error);
        }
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
    case "layers":
      return "none of its layer globs";
    case "package-json":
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
    // Rules that explain their own empty scope (e.g. layers without modules) keep their notice
    if (noFiles && notices.length === 0) {
      notices.unshift(
        rule.type === "layers"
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
