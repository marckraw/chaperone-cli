/**
 * no-repeats of names: files whose names have the same key.
 *
 * Numbered files that two branches add at once collide after the merge: two migrations numbered
 * 0016, two ADRs numbered 0007. Each branch was fine on its own, and the folder can still look
 * fine. The key is what the rule's regex finds in the file's name.
 */

import { basename } from "node:path";
import type { CheckResult, RepeatedNamesRule } from "../../types.ts";
import type { RuleResult, RuleRunnerOptions } from "../types.ts";
import { findingMessage } from "../utils/findings.ts";
import { getRuleContext } from "../utils/rule-context.ts";

/** The files sharing each key: only keys with more than one file, in path order. */
export function filesByRepeatedKey(files: readonly string[], key: string): Map<string, string[]> {
  const pattern = new RegExp(key);
  const byKey = new Map<string, string[]>();
  for (const file of [...files].sort()) {
    const match = pattern.exec(basename(file));
    // Its first group, or all of it when it has none. A group that took no part is no key.
    const found = match === null ? undefined : match.length > 1 ? match[1] : match[0];
    if (found === undefined) continue;
    byKey.set(found, [...(byKey.get(found) ?? []), file]);
  }
  for (const [found, sharing] of byKey) {
    if (sharing.length < 2) byKey.delete(found);
  }
  return byKey;
}

export async function findRepeatedNames(rule: RepeatedNamesRule, options: RuleRunnerOptions): Promise<RuleResult> {
  const context = getRuleContext(options);
  const files = context.index.glob(rule.files, rule.exclude ?? []);
  const inScope = new Set(context.inScope(files));
  const results: CheckResult[] = [];

  // Each shared key is reported once, at its first file, with every file that shares it.
  // Under --since, a key is reported when one of its files changed.
  for (const [key, sharing] of filesByRepeatedKey(files, rule.key)) {
    const [first] = sharing;
    if (first === undefined || !sharing.some((file) => inScope.has(file))) continue;
    results.push({
      file: first,
      rule: `no-repeats/${rule.id}`,
      message: findingMessage(rule.message, `${sharing.length} files share the key "${key}"`),
      severity: rule.severity,
      source: "custom",
      suggestion: "Give all but one of the files a key of their own (a numbered migration: generate it again after the other branch's)",
      context: {
        matchedText: key,
        expectedValue: "one file per key",
        actualValue: `${sharing.length} files`,
        locations: sharing,
      },
    });
  }

  return { ruleId: rule.id, results, filesChecked: files.length };
}
