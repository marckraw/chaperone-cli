import { describeEntry } from "../baseline/baseline.ts";
import type { CheckResult, CheckSummary } from "../types.ts";
import {
  baselinedByRule,
  describeBaselined,
  describeDiagnostic,
  describeExampleFiles,
  describeMissingExamples,
  describeRetired,
  describeSkipped,
  formatDuration,
  formatLocation,
  groupBySource,
  orderedSources,
  shownExamples,
  splitStale,
  statusLine,
} from "./shared.ts";

export interface AIFormatOptions {
  /** List only errors (counts still include warnings) */
  quiet?: boolean;
  /** Maximum results listed per rule before "… and N more" (default: 20) */
  maxPerRule?: number;
}

const DEFAULT_MAX_PER_RULE = 20;

/**
 * Get markdown-friendly source heading
 */
function getSourceHeading(source: string): string {
  switch (source) {
    case "custom":
      return "Custom Rule Violations";
    case "ai-instructions":
      return "AI Instruction Rule Violations";
    default:
      return source;
  }
}

/** Inline code that survives backticks in the content */
function code(text: string): string {
  const fence = text.includes("`") ? "``" : "`";
  return `${fence}${text}${fence}`;
}

/** A code block whose fence is longer than any in the content */
function codeBlock(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text.trimEnd()}\n${fence}`;
}

/**
 * Format a single result for AI consumption, with the context needed to fix it.
 */
function formatResultForAI(result: CheckResult): string {
  const lines = [`- **${formatLocation(result)}** — ${result.severity.toUpperCase()}: ${result.message}`];
  const ctx = result.context;

  if (ctx?.matchedText) {
    lines.push(`  - Found: ${code(ctx.matchedText)}`);
  }
  if (ctx?.symbol) {
    lines.push(`  - Symbol: ${code(ctx.symbol)}`);
  }
  if (ctx?.field) {
    lines.push(`  - Field: ${code(ctx.field)}`);
  }
  if (ctx?.expectedValue || ctx?.actualValue) {
    const sides = [ctx.expectedValue && `expected: ${ctx.expectedValue}`, ctx.actualValue && `actual: ${ctx.actualValue}`];
    const text = sides.filter(Boolean).join("; ");
    lines.push(`  - ${text.charAt(0).toUpperCase()}${text.slice(1)}`);
  }
  if (ctx?.detectedPatterns?.length) {
    lines.push(`  - Detected: ${ctx.detectedPatterns.join(", ")}`);
  }
  if (ctx?.locations?.length) {
    lines.push(`  - Locations: ${ctx.locations.map(code).join(", ")}`);
  }
  if (result.suggestion) {
    lines.push(`  - Suggestion: ${result.suggestion}`);
  }
  if (ctx?.commandOutput) {
    lines.push("  - Output:");
    lines.push("    ```");
    for (const outputLine of ctx.commandOutput.split("\n")) {
      lines.push(`    ${outputLine}`);
    }
    lines.push("    ```");
  }

  return lines.join("\n");
}

/**
 * Format check results in AI-optimized markdown format
 * Designed for consumption by LLMs like Claude, GPT, etc.
 */
export function formatAI(summary: CheckSummary, options: AIFormatOptions = {}): string {
  const maxPerRule = options.maxPerRule ?? DEFAULT_MAX_PER_RULE;
  const lines: string[] = [];
  const listed = options.quiet
    ? summary.results.filter((result) => result.severity === "error")
    : summary.results;

  // Header
  lines.push("## Chaperone Check Report");
  lines.push("");

  // Status summary - clear and concise for LLM parsing
  lines.push(`**Status:** ${statusLine(summary)}`);
  lines.push(`**Files checked:** ${summary.totalFiles}`);
  lines.push(`**Errors:** ${summary.totalErrors}`);
  lines.push(`**Warnings:** ${summary.totalWarnings}`);
  if (summary.baseline) {
    lines.push(`**Baselined:** ${describeBaselined(summary)}, not counted and not listed`);
  }
  const missing = describeMissingExamples(summary);
  if (missing) {
    lines.push(`**Rules:** ${summary.rules?.length ?? 0}, ${missing} (nothing proves that those catch anything)`);
  }
  lines.push(`**Duration:** ${formatDuration(summary.duration)}`);
  lines.push("");

  // Everything that was not (fully) checked, so a pass is never over-trusted
  const skipped = describeSkipped(summary);
  if (skipped.length > 0) {
    lines.push("### Not Fully Checked");
    lines.push("");
    for (const line of skipped) {
      lines.push(`- ${line}`);
    }
    lines.push("");
  }

  const configWarnings = (summary.diagnostics ?? []).filter((diagnostic) => diagnostic.level === "warning");
  if (configWarnings.length > 0) {
    lines.push("### Configuration Warnings");
    lines.push("");
    for (const diagnostic of configWarnings) {
      lines.push(`- ${describeDiagnostic(diagnostic)}`);
    }
    lines.push("");
  }

  if (summary.baseline) {
    lines.push(...formatBaselineSection(summary));
  }

  if (listed.length === 0) {
    const none = summary.baseline ? "No new issues found." : "No issues found.";
    lines.push(summary.results.length === 0 ? none : "No errors found (warnings hidden by --quiet).");
    return lines.join("\n");
  }

  // Group by source, then by rule; errors first, capped per rule
  const grouped = groupBySource(listed);
  let omitted = 0;

  for (const source of orderedSources(grouped)) {
    const results = grouped[source] ?? [];
    lines.push(`### ${getSourceHeading(source)}`);
    lines.push("");

    const byRule = new Map<string, CheckResult[]>();
    for (const result of results) {
      const list = byRule.get(result.rule) ?? [];
      list.push(result);
      byRule.set(result.rule, list);
    }

    const ruleOrder = [...byRule.entries()].sort(([, a], [, b]) => {
      const aErrors = a.some((result) => result.severity === "error") ? 0 : 1;
      const bErrors = b.some((result) => result.severity === "error") ? 0 : 1;
      return aErrors - bErrors;
    });

    for (const [rule, ruleResults] of ruleOrder) {
      const errors = ruleResults.filter((result) => result.severity === "error").length;
      const warnings = ruleResults.length - errors;
      const counts = [errors > 0 ? `${errors} error(s)` : "", warnings > 0 ? `${warnings} warning(s)` : ""]
        .filter(Boolean)
        .join(", ");
      lines.push(`#### ${code(rule)} — ${counts}`);
      lines.push("");

      for (const { label, example } of shownExamples(summary, ruleResults)) {
        lines.push(`${label} (${describeExampleFiles(example)})${example.code.trim() === "" ? "" : ":"}`);
        lines.push("");
        if (example.code.trim() !== "") lines.push(codeBlock(example.code), "");
      }

      const sorted = [...ruleResults].sort((a, b) => {
        if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
        return a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0);
      });
      for (const result of sorted.slice(0, maxPerRule)) {
        lines.push(formatResultForAI(result));
      }
      if (sorted.length > maxPerRule) {
        omitted += sorted.length - maxPerRule;
        lines.push(
          `- … and ${sorted.length - maxPerRule} more for ${code(rule)} (run \`chaperone check --format json\` for the full list)`
        );
      }
      lines.push("");
    }
  }

  // Suggested actions for the AI to take
  if (!summary.success) {
    lines.push("### Suggested Actions");
    lines.push("");

    const actions: string[] = [];
    if (summary.totalErrors > 0) {
      actions.push(`Fix ${summary.totalErrors} error(s) - these must be resolved before proceeding`);
    }

    const stale = summary.baseline?.stale.length ?? 0;
    if (stale > 0) {
      actions.push(`Run \`chaperone baseline\` to remove ${stale} stale baseline entr${stale === 1 ? "y" : "ies"}`);
    }
    const unsized = summary.baseline?.unsized?.length ?? 0;
    if (unsized > 0) {
      actions.push(`Run \`chaperone baseline\` to record the count of ${unsized} baseline entr${unsized === 1 ? "y" : "ies"} written by Chaperone 0.14.2 or older`);
    }
    if (omitted > 0) {
      actions.push(`${omitted} result(s) were omitted above; fix the listed ones, then re-run the check`);
    }

    lines.push(actions.map((action, index) => `${index + 1}. ${action}`).join("\n"));
    lines.push("");
  }

  // File list for context
  const affectedFiles = [...new Set(listed.map((result) => result.file).filter(Boolean))].sort();
  if (affectedFiles.length > 0) {
    lines.push(`### Affected Files (${affectedFiles.length})`);
    lines.push("");
    lines.push("```");
    for (const file of affectedFiles.slice(0, 20)) {
      lines.push(file);
    }
    if (affectedFiles.length > 20) {
      lines.push(`... and ${affectedFiles.length - 20} more files`);
    }
    lines.push("```");
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * What the baseline covered and which entries are stale. Baselined violations are legacy: counted
 * per rule, never listed, so an agent works on what it introduced.
 */
function formatBaselineSection(summary: CheckSummary): string[] {
  const report = summary.baseline!;
  const lines = ["### Baseline", ""];
  lines.push(
    `Violations recorded in ${code(report.file)} are legacy: they do not fail the check and are not listed below. Everything listed below is new.`
  );
  lines.push("");
  for (const { rule, count } of baselinedByRule(summary)) {
    lines.push(`- ${code(rule)}: ${count} baselined`);
  }
  const { gone, retired } = splitStale(summary);
  if (gone.length > 0) {
    lines.push("");
    lines.push(
      `${gone.length} stale entr${gone.length === 1 ? "y no longer occurs" : "ies no longer occur"}; run \`chaperone baseline\` to remove ${gone.length === 1 ? "it" : "them"}:`
    );
    for (const entry of gone) {
      lines.push(`- ${code(describeEntry(entry))}`);
    }
  }
  if (retired.length > 0) {
    lines.push("");
    lines.push(`${describeRetired(retired)}; run \`chaperone baseline\` to remove ${retired.length === 1 ? "it" : "them"}.`);
  }
  const unsized = report.unsized ?? [];
  if (unsized.length > 0) {
    lines.push("");
    lines.push(
      `${unsized.length} entr${unsized.length === 1 ? "y was" : "ies were"} written by Chaperone 0.14.2 or older without ${unsized.length === 1 ? "its" : "their"} count, so ${unsized.length === 1 ? "it covers" : "they cover"} any count; run \`chaperone baseline\` to record it:`
    );
    for (const entry of unsized) {
      lines.push(`- ${code(describeEntry(entry))}`);
    }
  }
  if (report.unverified.length > 0) {
    lines.push("");
    lines.push(
      `${report.unverified.length} entr${report.unverified.length === 1 ? "y was" : "ies were"} not verified: ${report.unverified.length === 1 ? "its" : "their"} file was not checked in this run.`
    );
  }
  lines.push("");
  return lines;
}
