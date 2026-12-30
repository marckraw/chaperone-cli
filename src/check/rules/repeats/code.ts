import { compileGlob } from "../../../utils/glob.ts";
import type { CheckResult, RepeatedCodeRule } from "../../types.ts";
import type { RuleResult, RuleRunnerOptions } from "../types.ts";
import { type AllTokens, type Clone, type CloneLocation, type FileTokens, findClones, joinTokens, readTokens } from "../utils/clones.ts";
import { findingMessage } from "../utils/findings.ts";
import { CHAPERONE_IGNORE, JSCPD_IGNORE } from "../utils/ignore-regions.ts";
import { getRuleContext } from "../utils/rule-context.ts";

export const REPEATED_CODE_DEFAULTS = { minTokens: 100, minLines: 5 } as const;

const LEFT_OUT_BETWEEN = [CHAPERONE_IGNORE, JSCPD_IGNORE];

function place(location: CloneLocation): string {
  return `${location.file}:${location.startLine}-${location.endLine}`;
}

/**
 * no-repeats of code: no block of `minTokens` tokens (spanning `minLines` lines)
 * may appear twice across the matched files, unless the rule allows that pair of files.
 * Each copy is reported once, against the first place the block appears.
 */
/** The first half: each file on its own. */
export async function readCode(rule: RepeatedCodeRule, options: RuleRunnerOptions): Promise<FileTokens> {
  const context = getRuleContext(options);
  const { index } = context;
  const files = index.glob(rule.files, rule.exclude ?? []);
  await index.readAhead(files);
  const sources = files.values().flatMap((path) => {
    const content = index.read(path);
    return content === null ? [] : [{ path, content, ...context.lexed(path) }];
  });
  return readTokens(sources, LEFT_OUT_BETWEEN);
}

export async function findRepeatedCode(rule: RepeatedCodeRule, options: RuleRunnerOptions): Promise<RuleResult> {
  return compareCode(rule, joinTokens([await readCode(rule, options)]), options);
}

/** The second half: the files with each other. */
export function compareCode(rule: RepeatedCodeRule, tokens: AllTokens, options: RuleRunnerOptions): RuleResult {
  const context = getRuleContext(options);
  const { index } = context;
  const files = index.glob(rule.files, rule.exclude ?? []);
  const minTokens = rule.minTokens ?? REPEATED_CODE_DEFAULTS.minTokens;
  const minLines = rule.minLines ?? REPEATED_CODE_DEFAULTS.minLines;
  const ruleName = `no-repeats/${rule.id}`;

  const clones = findClones(tokens, { minTokens, minLines }, {
    read: (path) => index.read(path) ?? "",
    tokens: (path) => readTokens([{ path, content: index.read(path) ?? "", ...context.lexed(path) }], LEFT_OUT_BETWEEN),
  });

  const allow = (rule.allow ?? []).map((entry) => ({
    first: compileGlob(entry.files[0]),
    second: compileGlob(entry.files[1]),
  }));
  const used = new Set<number>();
  const allowedBy = (clone: Clone): number =>
    allow.findIndex(
      ({ first, second }) =>
        (first(clone.first.file) && second(clone.second.file)) || (second(clone.first.file) && first(clone.second.file))
    );

  // Under --since, report a copy when either of its files changed
  const inScope = new Set(context.inScope(files));
  const reported = clones
    .filter((clone) => {
      const position = allowedBy(clone);
      if (position === -1) return true;
      used.add(position);
      return false;
    })
    .filter((clone) => inScope.has(clone.first.file) || inScope.has(clone.second.file))
    .sort(
      (a, b) =>
        b.tokens - a.tokens ||
        (place(a.second) < place(b.second) ? -1 : place(a.second) > place(b.second) ? 1 : 0) ||
        (place(a.first) < place(b.first) ? -1 : place(a.first) > place(b.first) ? 1 : 0)
    );

  const results: CheckResult[] = reported.map((clone) => {
    const lines = clone.second.endLine - clone.second.startLine + 1;
    return {
      file: clone.second.file,
      line: clone.second.startLine,
      rule: ruleName,
      message: findingMessage(
        rule.message,
        `lines ${clone.second.startLine}-${clone.second.endLine} repeat ${place(clone.first)}, ${clone.tokens} tokens`
      ),
      severity: rule.severity,
      source: "custom",
      suggestion:
        "Make the copies one shared function, hook or component. If they must stay apart, add the two files to the rule's allow list with a reason, or wrap one copy in chaperone-ignore-start / chaperone-ignore-end comments that say why.",
      context: {
        expectedValue: `no copied block of ${minTokens}+ tokens`,
        actualValue: `${clone.tokens} tokens over ${lines} lines`,
        locations: [place(clone.first), place(clone.second)],
      },
    };
  });

  // An allow entry that excuses nothing is reported, so the list cannot outlive its reasons
  (rule.allow ?? []).forEach((entry, position) => {
    if (used.has(position)) return;
    results.push({
      file: ".chaperone.json",
      rule: ruleName,
      message: `allow entry for ${entry.files[0]} and ${entry.files[1]} no longer matches a copy. Remove it from the allow list.`,
      severity: rule.severity,
      source: "custom",
      context: { expectedValue: "a copy between the two files", actualValue: "none" },
    });
  });

  return { ruleId: rule.id, results, filesChecked: files.length };
}
