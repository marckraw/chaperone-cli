/**
 * Rules that can look at each file on its own do so in parts of the project's files, one part after
 * another, on one thread or on several. What they found in all parts then becomes their result.
 */

import type { CheckResult, CustomRule } from "../types.ts";
import { crashed, runRule } from "./dispatch.ts";
import { codeRegexes, isOnlyInRule, onlyInNotices } from "../rules/only-in.ts";
import { compareCode, readCode } from "../rules/repeats/code.ts";
import { compareStrings, type FoundStrings, readStrings } from "../rules/repeats/strings.ts";
import type { RuleContext, RuleResult, RuleRunnerOptions } from "../rules/types.ts";
import { type AllTokens, type FileTokens, joinTokens, type TokenLists, tokensOf } from "../rules/utils/clones.ts";
import { inFileOrder } from "../rules/utils/findings.ts";
import { createPatternFilter } from "../rules/utils/pattern-filter.ts";
import { createRuleContext } from "../rules/utils/rule-context.ts";

type Found<Tokens> =
  | { kind: "results"; results: CheckResult[] }
  | { kind: "code"; tokens: Tokens }
  | { kind: "strings"; found: FoundStrings }
  /** It crashed, or its config is wrong: this is all there is to say */
  | { kind: "failed"; result: RuleResult };

/** What a rule found in some files. */
export type Findings = Found<TokenLists | FileTokens>;

/** What it found in all its files. */
export type AllFindings = Found<AllTokens>;

/** Rules that look at one file at a time, and take their files from `files` and `exclude`. */
type FileRule = Extract<
  CustomRule,
  { type: "only-in" | "comment-integrity" | "react-component-count" | "component-location" | "directive-export-pattern" }
>;
export type PartsRule = FileRule | Exclude<Extract<CustomRule, { type: "no-repeats" }>, { of: "names" }>;

const FILE_BY_FILE: ReadonlySet<CustomRule["type"]> = new Set<FileRule["type"]>([
  "only-in",
  "comment-integrity",
  "react-component-count",
  "component-location",
  "directive-export-pattern",
]);

export function worksInParts(rule: CustomRule): rule is PartsRule {
  return FILE_BY_FILE.has(rule.type) || (rule.type === "no-repeats" && rule.of !== "names");
}

export function hasFailed(result: RuleResult): boolean {
  return result.crashed === true || result.results.some((one) => one.ruleError);
}

async function look(rule: PartsRule, options: RuleRunnerOptions): Promise<Findings> {
  try {
    if (rule.type === "no-repeats" && rule.of === "code") return { kind: "code", tokens: await readCode(rule, options) };
    if (rule.type === "no-repeats" && rule.of === "strings") return { kind: "strings", found: await readStrings(rule, options) };
  } catch (error) {
    return { kind: "failed", result: crashed(rule, error) };
  }
  const result = await runRule(rule, options);
  return hasFailed(result) ? { kind: "failed", result } : { kind: "results", results: result.results };
}

/** What was found in all parts, in the order of the files. Where one part failed, only that. */
export function together(parts: readonly Findings[]): AllFindings {
  const failed = parts.find((part) => part.kind === "failed");
  if (failed) return failed;
  const tokens = parts.flatMap((part) => (part.kind === "code" ? [part.tokens] : []));
  if (tokens.length > 0) return { kind: "code", tokens: joinTokens(tokens) };
  const strings = parts.flatMap((part) => (part.kind === "strings" ? [part.found] : []));
  if (strings.length > 0) {
    return {
      kind: "strings",
      found: { strings: strings.flatMap((found) => found.strings).sort(inFileOrder), matched: strings.flatMap(({ matched }) => matched) },
    };
  }
  return { kind: "results", results: parts.flatMap((part) => (part.kind === "results" ? part.results : [])).sort(inFileOrder) };
}

/** Only what was found in the files that are wanted. */
export function findingsIn(findings: Findings, isWanted: (file: string) => boolean): Findings {
  switch (findings.kind) {
    case "failed":
      return findings;
    case "code":
      return { kind: "code", tokens: tokensOf(findings.tokens, isWanted) };
    case "strings": {
      const { strings, matched } = findings.found;
      return { kind: "strings", found: { strings: strings.filter(({ file }) => isWanted(file)), matched: matched.filter(isWanted) } };
    }
    case "results":
      return { kind: "results", results: findings.results.filter(({ file }) => isWanted(file)) };
  }
}

/** The result of a rule from what was found in all its files. */
export function conclude(rule: PartsRule, findings: AllFindings, options: RuleRunnerOptions & { context: RuleContext }): RuleResult {
  if (findings.kind === "failed") return findings.result;
  const { index, changedFiles } = options.context;
  try {
    if (rule.type === "no-repeats") {
      if (rule.of === "strings") return compareStrings(rule, findings.kind === "strings" ? [findings.found] : [], options);
      return compareCode(rule, findings.kind === "code" ? findings.tokens : joinTokens([]), options);
    }
  } catch (error) {
    return crashed(rule, error);
  }
  const results = findings.kind === "results" ? findings.results : [];
  return {
    ruleId: rule.id,
    results: changedFiles ? results.filter(({ file }) => changedFiles.has(file)) : results,
    filesChecked: index.glob(rule.files, rule.exclude ?? []).length,
    // They are about all files of the rule, not about a part
    ...(isOnlyInRule(rule) ? { notices: onlyInNotices(rule, index) } : {}),
  };
}

/** Some files, and the rules that look at them. */
export interface Part {
  files: readonly string[];
  rules: readonly PartsRule[];
}

/** What every thread needs to know. Copied into each worker, so plain data only. */
export interface Work {
  cwd: string;
  include: string[];
  exclude: string[];
  parts: readonly Part[];
  changedFiles?: ReadonlySet<string>;
  /** One number that all threads share: the next part that nobody has taken */
  next: SharedArrayBuffer;
}

export interface Done {
  /** What each rule of the part found in it, in the order of its rules */
  parts: { part: number; findings: Findings[] }[];
  /** Files that could not be read */
  unreadable: string[];
}

/** Takes one part after another, until there are none. The main thread reads files through its own index. */
export async function workOn(work: Work, main?: RuleContext): Promise<Done> {
  const { cwd, include, exclude, parts, changedFiles } = work;
  const next = new Int32Array(work.next);
  const rules = new Set(parts.flatMap((part) => part.rules));
  const filterFor = createPatternFilter([...rules].filter(isOnlyInRule).flatMap(codeRegexes));
  const done: Done = { parts: [], unreadable: [] };

  for (let part = Atomics.add(next, 0, 1); part < parts.length; part = Atomics.add(next, 0, 1)) {
    const context = createRuleContext(cwd, [], { files: parts[part]!.files, through: main?.index, changedFiles, filterFor });
    const findings: Findings[] = [];
    for (const rule of parts[part]!.rules) findings.push(await look(rule, { cwd, include, exclude, context }));
    done.parts.push({ part, findings });
    done.unreadable.push(...context.index.unreadable());
  }
  return done;
}
