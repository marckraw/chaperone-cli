/** package-json: what package.json must say, field by field. */

import { slashedRegex } from "../../utils/text.ts";
import type { CheckResult, PackageJsonRule } from "../types.ts";
import type { RuleResult, RuleRunnerOptions } from "./types.ts";
import { findingMessage } from "./utils/findings.ts";
import { getRuleContext } from "./utils/rule-context.ts";

const FILE = "package.json";

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** A field's value as text: a string as it is, anything else as JSON. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * The value at a path such as "scripts.build", as text, or null when it isn't there. A name may
 * have dots of its own: "dependencies.socket.io".
 */
export function fieldText(json: unknown, path: string): string | null {
  if (!isObject(json)) return null;
  const entries = new Map<string, unknown>(Object.entries(json));
  if (entries.has(path)) return textOf(entries.get(path));
  for (let dot = path.indexOf("."); dot !== -1; dot = path.indexOf(".", dot + 1)) {
    const text = fieldText(entries.get(path.slice(0, dot)), path.slice(dot + 1));
    if (text !== null) return text;
  }
  return null;
}

/** What is wrong with a field, or null when it is as it should be. */
function problemWith(field: string, wanted: string | boolean, actual: string | null): { finding: string; suggestion: string } | null {
  if (wanted === false) {
    return actual === null ? null : { finding: `"${field}" must not be there`, suggestion: `Remove "${field}" from package.json` };
  }
  if (wanted === true) {
    return actual === null ? { finding: `"${field}" is missing`, suggestion: `Add "${field}" to package.json` } : null;
  }
  const source = slashedRegex(wanted);
  if (actual !== null && (source === null ? actual === wanted : new RegExp(source).test(actual))) return null;
  const rule = source === null ? `be ${JSON.stringify(wanted)}` : `match ${wanted}`;
  return {
    finding: actual === null ? `"${field}" is missing: it must ${rule}` : `"${field}" must ${rule}, but it is ${JSON.stringify(actual)}`,
    suggestion: source === null ? `Set "${field}" to ${JSON.stringify(wanted)}` : `Make "${field}" match ${wanted}`,
  };
}

function expected(wanted: string | boolean): string {
  if (typeof wanted === "string") return wanted;
  return wanted ? "to be there" : "not to be there";
}

export async function runPackageJsonRule(rule: PackageJsonRule, options: RuleRunnerOptions): Promise<RuleResult> {
  const base = { file: FILE, rule: `package-json/${rule.id}`, severity: rule.severity, source: "custom" } as const;
  const content = getRuleContext(options).index.read(FILE);
  if (content === null) return { ruleId: rule.id, results: [{ ...base, message: "package.json not found" }] };

  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch (error) {
    const message = `Failed to parse package.json: ${error instanceof Error ? error.message : String(error)}`;
    return { ruleId: rule.id, results: [{ ...base, message, ruleError: true }] };
  }

  const results: CheckResult[] = [];
  for (const [field, wanted] of Object.entries(rule.fields)) {
    const actual = fieldText(json, field);
    const problem = problemWith(field, wanted, actual);
    if (problem === null) continue;
    results.push({
      ...base,
      message: findingMessage(rule.message, problem.finding),
      suggestion: problem.suggestion,
      context: { field, expectedValue: expected(wanted), actualValue: actual ?? "not there" },
    });
  }
  return { ruleId: rule.id, results };
}

export function isPackageJsonRule(rule: unknown): rule is PackageJsonRule {
  return typeof rule === "object" && rule !== null && "type" in rule && rule.type === "package-json";
}
