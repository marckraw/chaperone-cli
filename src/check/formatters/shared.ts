/**
 * Helpers shared by the text, json and ai formatters.
 */

import { isRetiredToolEntry, type BaselineEntry } from "../baseline/baseline.ts";
import { isRuleError } from "../rule-error.ts";
import type { CheckResult, CheckSummary, ConfigDiagnostic, RuleExample, RuleSummary } from "../types.ts";

export const SOURCE_ORDER = ["custom", "ai-instructions"];

/**
 * Group results by source
 */
export function groupBySource(results: CheckResult[]): Record<string, CheckResult[]> {
  const groups: Record<string, CheckResult[]> = {};

  for (const result of results) {
    const source = result.source ?? "unknown";
    (groups[source] ??= []).push(result);
  }

  return groups;
}

/**
 * Sources in display order: known sources first, then anything else alphabetically.
 */
export function orderedSources(grouped: Record<string, CheckResult[]>): string[] {
  const known = SOURCE_ORDER.filter((source) => grouped[source]?.length);
  const other = Object.keys(grouped)
    .filter((source) => !SOURCE_ORDER.includes(source) && grouped[source]?.length)
    .sort();
  return [...known, ...other];
}

/**
 * "file:line:col" or "file"
 */
export function formatLocation(result: CheckResult): string {
  if (!result.file) return "(project)";
  return result.line ? `${result.file}:${result.line}${result.column ? `:${result.column}` : ""}` : result.file;
}

export function formatDuration(ms: number | undefined): string {
  return ms === undefined ? "" : `${(ms / 1000).toFixed(2)}s`;
}

/**
 * One line describing a configuration diagnostic.
 */
export function describeDiagnostic(diagnostic: ConfigDiagnostic): string {
  const location = [diagnostic.source, diagnostic.path].filter(Boolean).join(" › ");
  const rule = diagnostic.ruleId ? ` (rule "${diagnostic.ruleId}")` : "";
  return `${location}${rule}: ${diagnostic.message}`;
}

/**
 * Things that did not run. A PASSED status is always qualified by these,
 * so a partial check is never mistaken for a complete one.
 */
export function describeGaps(summary: CheckSummary): string[] {
  const gaps: string[] = [];
  if (summary.rules?.length === 0) {
    gaps.push("no rules ran, so nothing was checked");
  }
  const unreadable = summary.unreadable ?? [];
  if (unreadable.length > 0) {
    gaps.push(`${unreadable.length} path(s) could not be read (${unreadable.slice(0, 3).join(", ")}${unreadable.length > 3 ? ", …" : ""})`);
  }
  if (summary.since) {
    gaps.push(
      `custom rules only checked the ${summary.since.changedFiles} file(s) changed since ${summary.since.ref}`
    );
  }
  const emptyRules = rulesWithoutFiles(summary);
  if (emptyRules.length > 0) {
    gaps.push(
      `${emptyRules.length} rule${emptyRules.length === 1 ? "" : "s"} matched no files (${emptyRules
        .map((rule) => rule.id)
        .join(", ")})`
    );
  }
  const partialRules = (summary.rules ?? []).filter((rule) => rule.status !== "no-files" && rule.notices.length > 0);
  if (partialRules.length > 0) {
    gaps.push(
      `${partialRules.length} rule${partialRules.length === 1 ? "" : "s"} only partly checked (${partialRules
        .map((rule) => rule.id)
        .join(", ")}; see the notices)`
    );
  }
  return gaps;
}

/**
 * Rules that passed only because their globs matched nothing.
 */
export function rulesWithoutFiles(summary: CheckSummary): RuleSummary[] {
  return (summary.rules ?? []).filter((rule) => rule.status === "no-files");
}

/**
 * Every "this was not (fully) checked" line, for the skipped/notices sections of a report.
 */
export function describeSkipped(summary: CheckSummary): string[] {
  const lines: string[] = [];
  for (const rule of summary.rules ?? []) {
    for (const notice of rule.notices) {
      lines.push(`Rule "${rule.id}" (${rule.type}): ${notice}`);
    }
  }
  for (const disabled of summary.disabledRules ?? []) {
    lines.push(`Rule "${disabled.id}" is disabled (${disabled.source})`);
  }
  for (const path of summary.unreadable ?? []) {
    lines.push(`Could not read ${path}`);
  }
  return lines;
}

/**
 * "PASSED", "PASSED (with gaps)" or "FAILED".
 */
export function statusLine(summary: CheckSummary): string {
  if (!summary.success) return "FAILED";
  const gaps = describeGaps(summary);
  return gaps.length > 0 ? `PASSED, but not everything was checked: ${gaps.join("; ")}` : "PASSED";
}

/**
 * How many baselined results are errors and warnings.
 */
export function baselinedCounts(summary: CheckSummary): { errors: number; warnings: number } {
  const baselined = summary.baseline?.baselined ?? [];
  const errors = baselined.filter((result) => result.severity === "error").length;
  return { errors, warnings: baselined.length - errors };
}

/**
 * "2 (1 error, 1 warning)": the baselined count with its split.
 */
export function describeBaselined(summary: CheckSummary): string {
  const { errors, warnings } = baselinedCounts(summary);
  const parts = [
    ...(errors > 0 ? [`${errors} error${errors === 1 ? "" : "s"}`] : []),
    ...(warnings > 0 ? [`${warnings} warning${warnings === 1 ? "" : "s"}`] : []),
  ];
  return `${errors + warnings}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
}

/**
 * Baselined results per rule, most first: "only-in/no-todo: 3".
 */
export function baselinedByRule(summary: CheckSummary): Array<{ rule: string; count: number }> {
  const counts = new Map<string, number>();
  for (const result of summary.baseline?.baselined ?? []) {
    counts.set(result.rule, (counts.get(result.rule) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([rule, count]) => ({ rule, count }))
    .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule));
}

/**
 * Stale entries, with the ones of the tools Chaperone no longer runs apart: those did not get fixed,
 * and there can be hundreds, so they are counted and not listed.
 */
export function splitStale(summary: CheckSummary): { gone: BaselineEntry[]; retired: BaselineEntry[] } {
  const stale = summary.baseline?.stale ?? [];
  return {
    gone: stale.filter((entry) => !isRetiredToolEntry(entry)),
    retired: stale.filter(isRetiredToolEntry),
  };
}

/**
 * "3 entries are from TypeScript, ESLint or Prettier, which Chaperone no longer runs".
 */
export function describeRetired(retired: readonly BaselineEntry[]): string {
  const one = retired.length === 1;
  return `${retired.length} entr${one ? "y is" : "ies are"} from TypeScript, ESLint or Prettier, which Chaperone no longer runs`;
}

/** The examples to show next to a rule's violations: the first bad one and the first good one. */
export function shownExamples(summary: CheckSummary, results: readonly CheckResult[]): Array<{ label: string; example: RuleExample }> {
  // A rule that is wrong itself has no example to follow
  const violation = results.find((result) => !isRuleError(result));
  const examples = violation && summary.rules?.find((rule) => `${rule.type}/${rule.id}` === violation.rule)?.examples;
  if (!examples) return [];
  const bad = examples.bad[0];
  const good = examples.good?.[0];
  return [
    ...(bad ? [{ label: "Wrong", example: bad }] : []),
    ...(good ? [{ label: "Right", example: good }] : []),
  ];
}

/** Where an example's code is: "src/a.pure.ts, with src/a.pure.test.ts beside it" */
export function describeExampleFiles(example: RuleExample): string {
  const others = Object.keys(example.with ?? {});
  return others.length === 0 ? example.file : `${example.file}, together with ${others.join(" and ")}`;
}

/** How many of the rules that can have examples have none; null when every one has some. */
export function describeMissingExamples(summary: CheckSummary): string | null {
  const rules = (summary.rules ?? []).filter((rule) => rule.hasExamples !== undefined);
  const without = rules.filter((rule) => !rule.hasExamples).length;
  return without === 0 ? null : `${without} without examples`;
}
