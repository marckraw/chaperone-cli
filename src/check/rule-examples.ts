/**
 * A rule's examples prove that it works: every `bad` one must be flagged and every `good` one must
 * pass. A rule that catches nothing looks just like code without mistakes, and this tells them
 * apart.
 *
 * Each example runs through the rule's own runner, on a project that holds only the example's
 * files, in memory. `exclude` in the config doesn't apply to it; the rule's own globs do.
 */

import { canHaveExamples } from "./config-schema.ts";
import { isRuleError, ruleError } from "./rule-error.ts";
import type { RuleResult, RuleRunnerOptions } from "./rules/types.ts";
import { getRuleContext } from "./rules/utils/rule-context.ts";
import type { CheckResult, CustomRule, RuleExample } from "./types.ts";

type RunRule = (rule: CustomRule, options: RuleRunnerOptions) => Promise<RuleResult>;

/** One rule error for each example that doesn't do what it says. */
export async function checkExamples(rule: CustomRule, run: RunRule, options: RuleRunnerOptions): Promise<CheckResult[]> {
  if (!rule.examples || !canHaveExamples(rule.type)) return [];
  const context = getRuleContext(options);
  const problems: string[] = [];

  const check = async (kind: "bad" | "good", example: RuleExample, position: number): Promise<void> => {
    const name = `${kind === "bad" ? "Bad" : "Good"} example ${position + 1} (${example.file})`;
    const inExample = context.withFiles({ ...example.with, [example.file]: example.code });
    const { results, filesChecked } = await run(rule.exampleRule ?? rule, { cwd: options.cwd, include: options.include, exclude: [], context: inExample });

    const broken = results.find(isRuleError);
    if (broken) {
      problems.push(`${name} could not be checked: ${broken.message}`);
    } else if (kind === "bad" && results.length === 0) {
      const why = filesChecked === 0 ? "the rule's globs don't match the file" : "the rule doesn't catch it";
      problems.push(`${name} is not flagged: ${why}. Fix the rule, or the example.`);
    } else if (kind === "good" && results.length > 0) {
      const found = results[0]?.context?.matchedText;
      problems.push(`${name} is flagged${found ? ` for "${found}"` : ""}: the rule is too strict. Fix the rule, or the example.`);
    }
  };

  for (const [position, example] of rule.examples.bad.entries()) await check("bad", example, position);
  for (const [position, example] of (rule.examples.good ?? []).entries()) await check("good", example, position);

  return problems.map((message) =>
    ruleError({ file: ".chaperone.json", rule: `${rule.type}/${rule.id}`, message, severity: "error", source: "custom" })
  );
}
