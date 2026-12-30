import type { CustomRule } from "../types.ts";
import type { RuleRunnerOptions, RuleResult } from "../rules/types.ts";
import { runFilesRule, isFilesRule } from "../rules/files.ts";
import { runOnlyInRule, isOnlyInRule } from "../rules/only-in.ts";
import { runPackageJsonRule, isPackageJsonRule } from "../rules/package-json.ts";
import { runComponentLocationRule, isComponentLocationRule } from "../rules/component-location.ts";
import {
  runReactComponentCountRule,
  isReactComponentCountRule,
} from "../rules/react-component-count.ts";
import { runCommandRule, isCommandRule } from "../rules/command.ts";
import { runSymbolReferenceRule, isSymbolReferenceRule } from "../rules/symbol-reference.ts";
import { runLayersRule, isLayersRule } from "../rules/layers.ts";
import {
  runDirectiveExportPatternRule,
  isDirectiveExportPatternRule,
} from "../rules/directive-export-pattern.ts";
import { runCommentIntegrityRule, isCommentIntegrityRule } from "../rules/comment-integrity.ts";
import { runNoRepeatsRule, isNoRepeatsRule } from "../rules/no-repeats.ts";
import { runReservedNamesRule, isReservedNamesRule } from "../rules/reserved-names.ts";
import { runRegisteredInMapRule, isRegisteredInMapRule } from "../rules/registered-in-map.ts";

/** Runs a rule with the runner for its type. */
export async function dispatchRule(rule: CustomRule, options: RuleRunnerOptions): Promise<RuleResult> {
  if (isReservedNamesRule(rule)) return runReservedNamesRule(rule, options);
  if (isRegisteredInMapRule(rule)) return runRegisteredInMapRule(rule, options);
  if (isFilesRule(rule)) return runFilesRule(rule, options);
  if (isOnlyInRule(rule)) return runOnlyInRule(rule, options);
  if (isPackageJsonRule(rule)) return runPackageJsonRule(rule, options);
  if (isComponentLocationRule(rule)) return runComponentLocationRule(rule, options);
  if (isReactComponentCountRule(rule)) return runReactComponentCountRule(rule, options);
  if (isCommandRule(rule)) return runCommandRule(rule, options);
  if (isSymbolReferenceRule(rule)) return runSymbolReferenceRule(rule, options);
  if (isLayersRule(rule)) return runLayersRule(rule, options);
  if (isDirectiveExportPatternRule(rule)) return runDirectiveExportPatternRule(rule, options);
  if (isCommentIntegrityRule(rule)) return runCommentIntegrityRule(rule, options);
  if (isNoRepeatsRule(rule)) return runNoRepeatsRule(rule, options);

  // Unreachable for validated configs; never skip a rule silently. No type is left here, so any fits
  const unknownRule: { id: string; type?: unknown } = rule;
  return errorResult(unknownRule.id, `config/${unknownRule.id}`, `Unknown rule type "${String(unknownRule.type)}"`);
}

/** Runs a rule. One that crashes fails the check loudly, instead of vanishing or ending the run. */
export async function runRule(rule: CustomRule, options: RuleRunnerOptions): Promise<RuleResult> {
  try {
    return await dispatchRule(rule, options);
  } catch (error) {
    return crashed(rule, error);
  }
}

export function crashed(rule: CustomRule, error: unknown): RuleResult {
  const detail = error instanceof Error ? error.message : String(error);
  return { ...errorResult(rule.id, `${rule.type}/${rule.id}`, `Rule crashed: ${detail}`), crashed: true };
}

function errorResult(ruleId: string, ruleName: string, message: string): RuleResult {
  return {
    ruleId,
    results: [{ file: ".chaperone.json", rule: ruleName, message, severity: "error", source: "custom", ruleError: true }],
  };
}
