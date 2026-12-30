/**
 * only-in: code, an import, a type, or comments that belong in the files of `allowedIn` and nowhere else.
 */

import { isBuiltin } from "node:module";
import type { FileIndex } from "../../utils/file-index.ts";
import { compileGlob } from "../../utils/glob.ts";
import { createLineIndex, matchesEmptyString, regexMatches, slashedRegex, truncate } from "../../utils/text.ts";
import type { CheckResult, OnlyInRule } from "../types.ts";
import type { RuleResult, RuleRunnerOptions } from "./types.ts";
import { codeMatches, hasReadableComments, matchOffset } from "./utils/code-matches.ts";
import { commentTexts, isAllowedComment } from "./utils/comment-texts.ts";
import { getRuleContext } from "./utils/rule-context.ts";
import { hasReadableTypes, typeFinder } from "./utils/type-names.ts";

/** Default flags: `m`, so `^` and `$` match at every line start and end. */
export const DEFAULT_CODE_FLAGS = "m";

/** The flags `code` runs with. "g" and "y" are managed by Chaperone and removed from user input. */
export function resolveCodeFlags(flags: string | undefined): string {
  const requested = (flags ?? DEFAULT_CODE_FLAGS).replace(/[gy]/g, "");
  return `${[...new Set(requested)].join("")}g`;
}

/** "child_process" and "node:child_process" are the same module. */
function canonical(specifier: string): string {
  return !specifier.startsWith("node:") && isBuiltin(specifier) ? `node:${specifier}` : specifier;
}

/**
 * Whether an import is the module `pattern` names: that module and everything under it ("lodash"
 * covers "lodash/fp"), with `*` for any text. Between slashes it's a regex on the import as written.
 */
export function importMatcher(pattern: string): (specifier: string) => boolean {
  const source = slashedRegex(pattern);
  if (source !== null) {
    const regex = new RegExp(source);
    return (specifier) => regex.test(specifier);
  }
  const literal = canonical(pattern)
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  const regex = new RegExp(`^${literal}(?:/|$)`);
  return (specifier) => regex.test(canonical(specifier));
}

function listOf(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return typeof value === "string" ? [value] : value;
}

/** What `code` looks for, as the rule runs it. */
export function codeRegexes(rule: OnlyInRule): RegExp[] {
  return listOf(rule.code).map((source) => new RegExp(source, resolveCodeFlags(rule.flags)));
}

export async function runOnlyInRule(rule: OnlyInRule, options: RuleRunnerOptions): Promise<RuleResult> {
  const context = getRuleContext(options);
  const { index } = context;
  const results: CheckResult[] = [];

  const files = index.glob(rule.files, rule.exclude ?? []);
  const allowed = (rule.allowedIn ?? []).map((glob) => compileGlob(glob));
  const importMatchers = listOf(rule.import).map(importMatcher);
  const typeNames = listOf(rule.types);
  const findTypes = typeFinder(typeNames);
  const patterns = codeRegexes(rule).map((regex) => ({
    regex,
    // Zero-length matches are real for lookaheads such as (?=console\.log), but noise for
    // patterns that match the empty string anywhere (such as "TODO|"), which are warned about.
    includeEmpty: !matchesEmptyString(regex),
    couldMatch: context.couldMatch(regex),
  }));
  const onlyCode = importMatchers.length === 0 && typeNames.length === 0 && !rule.comments;
  const allowedComments = (rule.allowedComments ?? []).map((source) => new RegExp(source));
  // The message is the project's own, so this is only the fact beside it
  const allowedPlaces = rule.allowedIn?.length ? { expectedValue: `only in ${rule.allowedIn.join(", ")}` } : {};
  const base = { rule: `only-in/${rule.id}`, message: rule.message, severity: rule.severity, source: "custom" } as const;

  const looked = context.inScope(files).filter((file) => !allowed.some((matches) => matches(file)));
  await index.readAhead(looked);
  for (const file of looked) {
    if (onlyCode && !patterns.some(({ couldMatch }) => couldMatch(file))) continue;
    const content = index.read(file);
    if (content === null) continue;
    const found: CheckResult[] = [];

    if (importMatchers.length > 0) {
      for (const entry of context.imports(file)) {
        if (entry.isTypeImport && !rule.includeTypeImports) continue;
        if (!importMatchers.some((matches) => matches(entry.source))) continue;
        found.push({ ...base, file, line: entry.line, context: { matchedText: entry.source, ...allowedPlaces } });
      }
    }

    const lines = createLineIndex(content);
    const around = (line: number): string[] => {
      const surroundingLines: string[] = [];
      for (let near = Math.max(1, line - 1); near <= Math.min(lines.lineCount, line + 1); near++) {
        surroundingLines.push(`${near === line ? ">" : " "} ${near} | ${lines.line(near)}`);
      }
      return surroundingLines;
    };

    if (typeNames.length > 0) {
      for (const { name, start } of await findTypes(content, file, () => context.comments(file))) {
        const line = lines.lineAt(start);
        found.push({ ...base, file, line, column: lines.columnAt(start), context: { matchedText: name, ...allowedPlaces, surroundingLines: around(line) } });
      }
    }

    if (rule.comments) {
      for (const comment of commentTexts(content, context.comments(file))) {
        if (isAllowedComment(comment, allowedComments)) continue;
        const line = lines.lineAt(comment.start);
        const matchedText = truncate(restOfLine(content, comment.start).trim(), 80);
        found.push({ ...base, file, line, column: lines.columnAt(comment.start), context: { matchedText, ...allowedPlaces } });
      }
    }

    // Two patterns can find the same place: it's one mistake
    const seen = new Set<number>();
    for (const { regex, includeEmpty, couldMatch } of patterns) {
      if (!couldMatch(file)) continue;
      const matches =
        rule.in === "file"
          ? regexMatches(content, regex, { includeEmpty })
          : codeMatches(content, regex, () => context.comments(file), { includeEmpty });
      for (const match of matches) {
        const offset = matchOffset(match);
        if (seen.has(offset)) continue;
        seen.add(offset);
        const line = lines.lineAt(offset);
        // A zero-length match (lookahead) shows the rest of the line it points at
        const text = match[0] === "" ? truncate(restOfLine(content, offset), 80) : truncate(match[0].trim() || match[0]);
        found.push({ ...base, file, line, column: lines.columnAt(offset), context: { matchedText: text, ...allowedPlaces, surroundingLines: around(line) } });
        if (rule.reportOnce) break;
      }
    }

    found.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0));
    results.push(...(rule.reportOnce ? found.slice(0, 1) : found));
  }

  return { ruleId: rule.id, results, filesChecked: files.length, notices: onlyInNotices(rule, index) };
}

/** What the rule couldn't look at in its files. */
export function onlyInNotices(rule: OnlyInRule, index: FileIndex): string[] {
  const findsTypes = listOf(rule.types).length > 0;
  if (!rule.comments && !findsTypes) return [];
  const files = index.glob(rule.files, rule.exclude ?? []);
  const notices: string[] = [];
  const say = (what: string, readable: (file: string) => boolean): void => {
    const unread = files.filter((file) => !readable(file));
    if (unread.length > 0) notices.push(`${what} only: ${unread.length} other file(s) not checked for them, such as ${unread[0]}`);
  };
  if (rule.comments) say("comments are found in JavaScript and TypeScript", hasReadableComments);
  if (findsTypes) say("types are found in TypeScript", hasReadableTypes);
  return notices;
}

function restOfLine(content: string, offset: number): string {
  const lineEnd = content.indexOf("\n", offset);
  return content.slice(offset, lineEnd === -1 ? undefined : lineEnd).replace(/\r$/, "");
}

export function isOnlyInRule(rule: unknown): rule is OnlyInRule {
  return typeof rule === "object" && rule !== null && "type" in rule && rule.type === "only-in";
}
