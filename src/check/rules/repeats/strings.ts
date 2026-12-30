import { compileGlob } from "../../../utils/glob.ts";
import { neededTexts } from "../../../utils/regex-needs.ts";
import { createLineIndex, matchesEmptyString, truncate, type LineIndex } from "../../../utils/text.ts";
import type { CheckResult, RepeatedStringsRule } from "../../types.ts";
import type { RuleResult, RuleRunnerOptions } from "../types.ts";
import { findingMessage } from "../utils/findings.ts";
import { findLiterals, literalKey, normalizeLiteral } from "../utils/literals.ts";
import { getRuleContext } from "../utils/rule-context.ts";

export const REPEATED_STRINGS_DEFAULTS = { minTokens: 1, max: 2 } as const;

interface Place {
  file: string;
  offset: number;
}

interface Group {
  /** The literal as first seen, normalized */
  literal: string;
  places: Place[];
}

function invalid(rule: RepeatedStringsRule, field: string, pattern: string, error: unknown): RuleResult {
  return {
    ruleId: rule.id,
    results: [
      {
        file: ".chaperone.json",
        rule: `no-repeats/${rule.id}`,
        message: `Invalid ${field} /${pattern}/: ${error instanceof Error ? error.message : String(error)}`,
        ruleError: true,
        severity: "error",
        source: "custom",
      },
    ],
  };
}

/**
 * no-repeats of strings: a string literal (normalized) that matches the rule's filters
 * may appear at most `max` times across the matched files. Each literal over the
 * limit is reported once, with every place it appears.
 */
export async function findRepeatedStrings(
  rule: RepeatedStringsRule,
  options: RuleRunnerOptions
): Promise<RuleResult> {
  const context = getRuleContext(options);
  const { index } = context;
  const files = index.glob(rule.files, rule.exclude ?? []);
  const minTokens = rule.minTokens ?? REPEATED_STRINGS_DEFAULTS.minTokens;
  const max = rule.max ?? REPEATED_STRINGS_DEFAULTS.max;
  const ignoreOrder = rule.ignoreOrder ?? false;
  const ruleName = `no-repeats/${rule.id}`;

  // Validated at load time; guard programmatic callers
  let matching: RegExp | undefined;
  let within: RegExp | undefined;
  try {
    matching = rule.matching === undefined ? undefined : new RegExp(`^(?:${rule.matching})$`);
  } catch (error) {
    return invalid(rule, "matching", rule.matching ?? "", error);
  }
  try {
    within = rule.within === undefined ? undefined : new RegExp(rule.within, "mg");
  } catch (error) {
    return invalid(rule, "within", rule.within ?? "", error);
  }
  const includeEmptyContextMatches = within ? !matchesEmptyString(within) : true;
  // codeOnly only turns characters into spaces, so any required text without spaces must appear in the raw file
  const withinNeeds = within
    ? neededTexts(within).filter((list) => list.every((text) => !text.includes(" ")))
    : [];
  const wholeFiles = (rule.withinFiles ?? []).map((pattern) => compileGlob(pattern));

  const groups = new Map<string, Group>();
  let contextMatches = 0;
  let contextFileCount = 0;

  await index.readAhead(files);
  for (const file of files) {
    const content = index.read(file);
    if (content === null) continue;

    const wholeFile = wholeFiles.some((matches) => matches(file));
    if (wholeFile) contextFileCount++;
    if (!wholeFile && withinNeeds.length > 0 && !withinNeeds.every((list) => list.some((text) => content.includes(text)))) {
      continue;
    }
    if ((wholeFile || !within || contextMatches > 0) && !content.includes('"') && !content.includes("'") && !content.includes("`")) {
      continue;
    }
    const scan = findLiterals(content, {
      path: file,
      context: wholeFile ? undefined : within,
      includeEmptyContextMatches,
    });
    contextMatches += scan.contextMatches;

    for (const { value, offset } of scan.literals) {
      const literal = normalizeLiteral(value);
      const { key, tokens } = literalKey(literal, ignoreOrder);
      if (tokens < minTokens) continue;
      if (matching && !matching.test(literal)) continue;

      const group = groups.get(key);
      if (group) group.places.push({ file, offset });
      else groups.set(key, { literal, places: [{ file, offset }] });
    }
  }

  const allowed = new Map<string, number>();
  const used = new Set<number>();
  (rule.allow ?? []).forEach((entry, position) => {
    const { key } = literalKey(normalizeLiteral(entry.string), ignoreOrder);
    if (!allowed.has(key)) allowed.set(key, position);
  });

  const lineIndexes = new Map<string, LineIndex>();
  const where = ({ file, offset }: Place) => {
    let lines = lineIndexes.get(file);
    if (!lines) {
      lines = createLineIndex(index.read(file) ?? "");
      lineIndexes.set(file, lines);
    }
    return { file, line: lines.lineAt(offset), column: lines.columnAt(offset) };
  };

  // Under --since, report a repeat when one of its copies is in a changed file
  const inScope = new Set(context.inScope(files));
  const repeats = [...groups.entries()]
    .filter(([key, group]) => {
      if (group.places.length <= max) return false;
      const allowedAt = allowed.get(key);
      if (allowedAt === undefined) return true;
      used.add(allowedAt);
      return false;
    })
    .map(([, group]) => group)
    .filter((group) => group.places.some((place) => inScope.has(place.file)))
    .sort(
      (a, b) =>
        b.places.length - a.places.length || (a.literal < b.literal ? -1 : a.literal > b.literal ? 1 : 0)
    );

  const results: CheckResult[] = repeats.map((group) => {
    const places = group.places.map(where);
    const first = places[0]!;
    const shown = truncate(group.literal, 120);
    return {
      file: first.file,
      line: first.line,
      column: first.column,
      rule: ruleName,
      message: findingMessage(rule.message, `"${shown}" appears ${places.length} times, at most ${max} allowed`),
      severity: rule.severity,
      source: "custom",
      suggestion:
        "Extract it into one shared place (a constant, a component or a variant of one), or add it to the rule's allow list with a reason.",
      context: {
        matchedText: truncate(group.literal),
        expectedValue: `at most ${max} occurrences`,
        actualValue: `${places.length} occurrences`,
        locations: places.map((place) => `${place.file}:${place.line}:${place.column}`),
      },
    };
  });

  // An allow entry that excuses nothing is reported, so the list cannot outlive its reasons
  (rule.allow ?? []).forEach((entry, position) => {
    if (used.has(position)) return;
    const { key } = literalKey(normalizeLiteral(entry.string), ignoreOrder);
    if (allowed.get(key) !== position) return; // a duplicate entry: validation warns about it
    const count = groups.get(key)?.places.length ?? 0;
    results.push({
      file: ".chaperone.json",
      rule: ruleName,
      message: `allow entry "${truncate(normalizeLiteral(entry.string), 120)}" no longer excuses anything: it is counted ${count} time(s), within the limit of ${max}. Remove it from the allow list.`,
      severity: rule.severity,
      source: "custom",
      context: { expectedValue: `more than ${max} occurrences`, actualValue: `${count}` },
    });
  });

  const notices: string[] = [];
  if (within && files.length > contextFileCount && contextMatches === 0) {
    notices.push(
      `"within" /${rule.within}/ matched nowhere in ${files.length - contextFileCount} file(s), so no literal there was counted`
    );
  }

  return { ruleId: rule.id, results, filesChecked: files.length, notices };
}
