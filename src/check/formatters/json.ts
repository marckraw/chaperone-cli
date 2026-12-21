import type { BaselineEntry } from "../baseline/baseline.ts";
import type { CheckResult, CheckSummary, ConfigDiagnostic, RuleSummary, RunnerSummary } from "../types.ts";
import { baselinedCounts, describeGaps } from "./shared.ts";

export interface JsonFormatOptions {
  /** Include only errors in results/bySource (summary counts are unchanged) */
  quiet?: boolean;
}

/**
 * JSON output format
 */
export interface JsonOutput {
  success: boolean;
  /** "passed", "passed-with-gaps" (something was skipped) or "failed" */
  status: "passed" | "passed-with-gaps" | "failed";
  /** What was not checked (skipped tools, ...), so a pass is never mistaken for a full pass */
  gaps: string[];
  summary: {
    totalFiles: number;
    totalErrors: number;
    totalWarnings: number;
    duration: number;
  };
  /** The violations that count: with a baseline, only the ones it does not cover */
  results: JsonResult[];
  bySource: Record<
    string,
    Array<{
      file: string;
      rule: string;
      message: string;
      line?: number;
      column?: number;
      severity: "error" | "warning";
      context?: Record<string, unknown>;
    }>
  >;
  /** Configuration warnings */
  diagnostics: ConfigDiagnostic[];
  /** What each tool runner did, including why it was skipped */
  runners: RunnerSummary[];
  /** What each custom rule did; status "no-files" means its globs matched nothing */
  rules: RuleSummary[];
  /** Rules switched off with `disabled: true` */
  disabledRules: Array<{ id: string; source: string }>;
  /** Present when custom rules were limited to files changed since a git ref */
  since?: { ref: string; changedFiles: number };
  /** Paths that could not be read, so were not checked */
  unreadable: string[];
  /** Present when `.chaperone-baseline.json` was applied; `results` and the counts then hold only new violations */
  baseline?: {
    file: string;
    /** Violations the baseline covers: not counted in `summary`, never fail the check */
    baselined: { errors: number; warnings: number; results: JsonResult[] };
    /** Entries that no longer occur: `chaperone baseline` removes them */
    stale: BaselineEntry[];
    /** Entries that did not occur, but whose tool or file was not checked in this run */
    unverified: BaselineEntry[];
    /**
     * Entries written by Chaperone 0.14.2 or older for a count rule with a custom message: they do
     * not record the count, so they cover the violation at any size. `chaperone baseline` records it.
     */
    unsized: BaselineEntry[];
  };
}

export interface JsonResult {
  file: string;
  rule: string;
  message: string;
  line?: number;
  column?: number;
  severity: "error" | "warning";
  source?: string;
  fixable?: boolean;
  suggestion?: string;
  context?: Record<string, unknown>;
}

function toJsonResult(r: CheckResult): JsonResult {
  return {
    file: r.file,
    rule: r.rule,
    message: r.message,
    line: r.line,
    column: r.column,
    severity: r.severity,
    source: r.source,
    fixable: r.fixable,
    suggestion: r.suggestion,
    context: r.context,
  };
}

/**
 * Format check results as JSON
 */
export function formatJson(summary: CheckSummary, options: JsonFormatOptions = {}): string {
  const listed = options.quiet
    ? summary.results.filter((result) => result.severity === "error")
    : summary.results;
  const gaps = describeGaps(summary);
  const output: JsonOutput = {
    success: summary.success,
    status: !summary.success ? "failed" : gaps.length > 0 ? "passed-with-gaps" : "passed",
    gaps,
    summary: {
      totalFiles: summary.totalFiles,
      totalErrors: summary.totalErrors,
      totalWarnings: summary.totalWarnings,
      duration: summary.duration,
    },
    results: listed.map(toJsonResult),
    bySource: {},
    diagnostics: summary.diagnostics ?? [],
    runners: summary.runners ?? [],
    rules: summary.rules ?? [],
    disabledRules: summary.disabledRules ?? [],
    since: summary.since,
    unreadable: summary.unreadable ?? [],
  };

  if (summary.baseline) {
    const baselined = options.quiet
      ? summary.baseline.baselined.filter((result) => result.severity === "error")
      : summary.baseline.baselined;
    output.baseline = {
      file: summary.baseline.file,
      baselined: { ...baselinedCounts(summary), results: baselined.map(toJsonResult) },
      stale: summary.baseline.stale,
      unverified: summary.baseline.unverified,
      unsized: summary.baseline.unsized ?? [],
    };
  }

  // Group by source
  for (const result of listed) {
    const source = result.source ?? "unknown";
    if (!output.bySource[source]) {
      output.bySource[source] = [];
    }
    output.bySource[source].push({
      file: result.file,
      rule: result.rule,
      message: result.message,
      line: result.line,
      column: result.column,
      severity: result.severity,
      context: result.context,
    });
  }

  return JSON.stringify(output, null, 2);
}
