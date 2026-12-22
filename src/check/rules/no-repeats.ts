/** no-repeats: this must not be there twice. `of` says what: copied code, strings, or keys in file names. */

import type { NoRepeatsRule } from "../types.ts";
import { findRepeatedCode } from "./repeats/code.ts";
import { findRepeatedNames } from "./repeats/names.ts";
import { findRepeatedStrings } from "./repeats/strings.ts";
import type { RuleResult, RuleRunnerOptions } from "./types.ts";

export async function runNoRepeatsRule(rule: NoRepeatsRule, options: RuleRunnerOptions): Promise<RuleResult> {
  switch (rule.of) {
    case "code":
      return await findRepeatedCode(rule, options);
    case "strings":
      return await findRepeatedStrings(rule, options);
    case "names":
      return await findRepeatedNames(rule, options);
  }
}

export function isNoRepeatsRule(rule: unknown): rule is NoRepeatsRule {
  return typeof rule === "object" && rule !== null && "type" in rule && rule.type === "no-repeats";
}
