/**
 * files: whether a file has the files it needs next to it, is in a place where nothing belongs any
 * more, holds what it must hold, and isn't too long. A rule that names one exact file also says
 * that the file must be there.
 */

import { posix } from "node:path";
import { exactPaths, fileNamePart } from "../../utils/glob.ts";
import { countLines, regexMatches } from "../../utils/text.ts";
import type { CheckResult, FilesRule } from "../types.ts";
import { resolveCodeFlags } from "./only-in.ts";
import type { RuleResult, RuleRunnerOptions } from "./types.ts";
import { replaceWithTransforms } from "./utils/captures.ts";
import { codeMatches } from "./utils/code-matches.ts";
import { countedMessage } from "./utils/findings.ts";
import { getRuleContext } from "./utils/rule-context.ts";

/** In `has`: what `*` in `files` stands for in this file's name. */
export const NAME = "{{name}}";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The paths `needs` asks for, for one file. Empty when its regex isn't about this file. */
function neededBy(file: string, needs: NonNullable<FilesRule["needs"]>, name: string): string[] {
  if (typeof needs === "string" || Array.isArray(needs)) {
    return [needs].flat().map((one) => posix.join(posix.dirname(file), one.replaceAll("*", () => name)));
  }
  const from = new RegExp(needs.from);
  if (!from.test(file)) return [];
  return [needs.transform ? replaceWithTransforms(file, from, needs.to, needs.transform) : file.replace(from, needs.to)];
}

export async function runFilesRule(rule: FilesRule, options: RuleRunnerOptions): Promise<RuleResult> {
  const context = getRuleContext(options);
  const { index } = context;
  const exclude = rule.exclude ?? [];
  const results: CheckResult[] = [];
  const notices: string[] = [];
  const base = { rule: `files/${rule.id}`, severity: rule.severity, source: "custom" } as const;

  for (const [pattern, instead] of Object.entries(rule.gone ?? {})) {
    const message = [rule.message ?? `Nothing belongs in "${pattern}" any more`, instead].filter(Boolean).join(". ");
    // `instead` says where to go, and is in the message
    const next = instead ? {} : { suggestion: "Move what is still needed to where it belongs now, and delete the file" };
    for (const file of context.inScope(index.glob(pattern, exclude))) results.push({ ...base, file, message, ...next });
  }
  if (rule.files === undefined) return { ruleId: rule.id, results };

  const files = index.glob(rule.files, exclude);
  // Not only the changed files: a file that is missing is never among those
  const missing = exactPaths(rule.files).filter((path) => !index.exists(path, { exactCase: true }));
  for (const file of missing) {
    results.push({ ...base, file, message: rule.message ?? "This file must exist", suggestion: `Create ${file}` });
  }

  const nameOf = fileNamePart(rule.files) ?? (() => "");
  const required = [rule.has ?? []].flat();
  const flags = resolveCodeFlags(rule.flags);
  let paired = 0;

  const inScope = context.inScope(files);
  if (required.length > 0 || rule.maxLines !== undefined) await index.readAhead(inScope);
  for (const file of inScope) {
    const name = nameOf(file);

    if (rule.needs !== undefined) {
      const needed = neededBy(file, rule.needs, name);
      if (needed.length > 0) paired++;
      for (const path of needed) {
        // The very case, also on a Mac, whose disk would take Card.Stories.tsx for card.stories.tsx
        if (index.exists(path, { exactCase: true })) continue;
        results.push({
          ...base,
          file,
          message: rule.message ?? `Needs ${path}, which isn't there`,
          suggestion: `Create ${path}`,
          context: { expectedValue: path, actualValue: "missing" },
        });
      }
    }

    if (required.length === 0 && rule.maxLines === undefined) continue;
    const content = index.read(file);
    if (content === null) continue;

    for (const pattern of required) {
      const regex = new RegExp(pattern.replaceAll(NAME, () => escapeRegExp(name)), flags);
      if (holds(content, regex, rule.in === "file" ? undefined : () => context.comments(file))) continue;
      results.push({
        ...base,
        file,
        message: rule.message ?? `Must have /${regex.source}/`,
        // Not "add": a regex can also say what the file must not have
        suggestion: `Change ${file} so that it matches /${regex.source}/${rule.in === "file" ? "" : " outside its comments"}`,
        context: { expectedValue: `/${regex.source}/`, actualValue: "not found" },
      });
    }

    if (rule.maxLines !== undefined) {
      const lines = countLines(content);
      if (lines > rule.maxLines) {
        results.push({
          ...base,
          file,
          ...countedMessage(rule.message, `File exceeds maximum of ${rule.maxLines} lines (has ${lines})`),
          suggestion: `Move at least ${lines - rule.maxLines} line${lines - rule.maxLines === 1 ? "" : "s"} into other files`,
          context: { expectedValue: `<= ${rule.maxLines}`, actualValue: `${lines}` },
        });
      }
    }
  }

  if (rule.needs !== undefined && files.length > 0 && paired === 0 && inScope.length === files.length) {
    notices.push(`no file matches "needs.from", so none was checked for what it needs`);
  }
  return { ruleId: rule.id, results, filesChecked: files.length + missing.length, notices };
}

/** Whether the regex matches: outside comments when they are given. */
function holds(content: string, regex: RegExp, comments: Parameters<typeof codeMatches>[2] | undefined): boolean {
  const options = { includeEmpty: true };
  for (const match of regexMatches(content, regex, options)) {
    // A match without text, as of ^(?!.*debug), is about the whole file, not about a place in it
    if (comments === undefined || match[0] === "") return true;
    break;
  }
  if (comments === undefined) return false;
  regex.lastIndex = 0;
  return !codeMatches(content, regex, comments, options).next().done;
}

export function isFilesRule(rule: unknown): rule is FilesRule {
  return typeof rule === "object" && rule !== null && "type" in rule && rule.type === "files";
}
