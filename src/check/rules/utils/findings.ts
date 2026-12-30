import type { CheckResult } from "../../types.ts";

/**
 * How the rules that report what they found (comment-integrity, no-repeats) word a result: the rule's own `message` with the finding in parentheses, or the
 * finding alone. Every place a finding involves goes in `context.locations`.
 */
export function findingMessage(custom: string | undefined, finding: string): string {
  if (custom) return `${custom} (${finding})`;
  return finding.charAt(0).toUpperCase() + finding.slice(1);
}

/**
 * The message of a result whose rule's own message has a count ("has 312 lines"): the config's
 * custom `message` when there is one, shown as it is, with the rule's own message kept beside it
 * for the baseline, so the count still decides whether the violation is new.
 */
export function countedMessage(custom: string | undefined, defaultMessage: string): Pick<CheckResult, "message" | "defaultMessage"> {
  return custom ? { message: custom, defaultMessage } : { message: defaultMessage };
}

/** Findings of one file after another, in the order of the project's files. Those of one file keep theirs. */
export function inFileOrder(a: { file: string }, b: { file: string }): number {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
}
