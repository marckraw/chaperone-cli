/**
 * Rules that can look at each file on its own do so in parts of the project's files, one part after
 * another, on one thread or on several. What they found in all parts then becomes their result.
 */

import type { CustomRule } from "../types.ts";
import { crashed, runRule } from "./dispatch.ts";
import { codeRegexes, isOnlyInRule, onlyInNotices } from "../rules/only-in.ts";
import { compareCode, readCode } from "../rules/repeats/code.ts";
import { compareStrings, type FoundStrings, readStrings } from "../rules/repeats/strings.ts";
import type { RuleContext, RuleResult, RuleRunnerOptions } from "../rules/types.ts";
import type { FileTokens } from "../rules/utils/clones.ts";
import { createPatternFilter } from "../rules/utils/pattern-filter.ts";
import { createRuleContext } from "../rules/utils/rule-context.ts";

/** What a rule found in a part of the files. */
export type Findings =
  | { kind: "result"; result: RuleResult }
  | { kind: "code"; tokens: FileTokens }
  | { kind: "strings"; found: FoundStrings };

const FILE_BY_FILE: ReadonlySet<CustomRule["type"]> = new Set([
  "only-in",
  "comment-integrity",
  "react-component-count",
  "component-location",
  "directive-export-pattern",
]);

export function worksInParts(rule: CustomRule): boolean {
  return FILE_BY_FILE.has(rule.type) || (rule.type === "no-repeats" && rule.of !== "names");
}

async function look(rule: CustomRule, options: RuleRunnerOptions): Promise<Findings> {
  try {
    if (rule.type === "no-repeats" && rule.of === "code") return { kind: "code", tokens: await readCode(rule, options) };
    if (rule.type === "no-repeats" && rule.of === "strings") return { kind: "strings", found: await readStrings(rule, options) };
  } catch (error) {
    return { kind: "result", result: crashed(rule, error) };
  }
  return { kind: "result", result: await runRule(rule, options) };
}

/** The result of a rule from what it found in every part, in the order of the parts. */
export function conclude(rule: CustomRule, parts: readonly Findings[], options: RuleRunnerOptions & { context: RuleContext }): RuleResult {
  const results = parts.flatMap((part) => (part.kind === "result" ? [part.result] : []));
  const failed = results.find((result) => result.crashed);
  if (failed) return failed;
  try {
    if (rule.type === "no-repeats" && rule.of === "code") {
      return compareCode(rule, parts.flatMap((part) => (part.kind === "code" ? [part.tokens] : [])), options);
    }
    if (rule.type === "no-repeats" && rule.of === "strings") {
      return compareStrings(rule, parts.flatMap((part) => (part.kind === "strings" ? [part.found] : [])), options);
    }
  } catch (error) {
    return crashed(rule, error);
  }
  return {
    ruleId: rule.id,
    results: results.flatMap((result) => result.results),
    filesChecked: results.reduce((sum, result) => sum + (result.filesChecked ?? 0), 0),
    // They are about all files of the rule, not about a part
    ...(isOnlyInRule(rule) ? { notices: onlyInNotices(rule, options.context.index) } : {}),
  };
}

/** What every thread needs to know. Copied into each worker, so plain data only. */
export interface Work {
  cwd: string;
  include: string[];
  exclude: string[];
  /** Every file of the project, sorted */
  files: readonly string[];
  /** How many files a part has */
  partSize: number;
  changedFiles?: ReadonlySet<string>;
  /** Only rules that work in parts */
  rules: readonly CustomRule[];
  /** One number that all threads share: the next part that nobody has taken */
  next: SharedArrayBuffer;
}

export interface Done {
  parts: { part: number; findings: Findings[] }[];
  /** Files that could not be read */
  unreadable: string[];
}

/** Takes one part after another, until there are none. The main thread reads files through its own index. */
export async function workOn(work: Work, main?: RuleContext): Promise<Done> {
  const { cwd, include, exclude, files, partSize, changedFiles, rules } = work;
  const next = new Int32Array(work.next);
  const filterFor = createPatternFilter(rules.filter(isOnlyInRule).flatMap(codeRegexes));
  const done: Done = { parts: [], unreadable: [] };

  for (let part = Atomics.add(next, 0, 1); part * partSize < files.length; part = Atomics.add(next, 0, 1)) {
    const context = createRuleContext(cwd, [], {
      files: files.slice(part * partSize, (part + 1) * partSize),
      through: main?.index,
      changedFiles,
      filterFor,
    });
    const findings: Findings[] = [];
    for (const rule of rules) findings.push(await look(rule, { cwd, include, exclude, context }));
    done.parts.push({ part, findings });
    done.unreadable.push(...context.index.unreadable());
  }
  return done;
}
