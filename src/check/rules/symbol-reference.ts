import type { CheckResult, SymbolReferenceRule } from "../types.ts";
import type { RuleResult, RuleRunnerOptions } from "./types.ts";
import { type Comment, jsxEnabledFor, tokenize } from "../../utils/js-lexer.ts";
import { hasReadableComments } from "./utils/code-matches.ts";
import { findExportedFunctions } from "./utils/exported-functions.ts";
import { getRuleContext } from "./utils/rule-context.ts";

function blankComments(content: string, comments: readonly Comment[]): string {
  if (comments.length === 0) return content;
  const chunks: string[] = [];
  let cursor = 0;
  for (let index = 0; index < comments.length; index++) {
    const comment = comments[index]!;
    if (comment.start > cursor) chunks.push(content.slice(cursor, comment.start));
    let pos = comment.start;
    let nl = content.indexOf("\n", pos);
    while (nl !== -1 && nl < comment.end) {
      if (nl > pos) chunks.push(" ".repeat(nl - pos));
      chunks.push("\n");
      pos = nl + 1;
      nl = content.indexOf("\n", pos);
    }
    if (pos < comment.end) chunks.push(" ".repeat(comment.end - pos));
    cursor = comment.end;
  }
  if (cursor < content.length) chunks.push(content.slice(cursor));
  return chunks.join("");
}

/**
 * A file's text with its comments blanked out (offsets kept): a name that appears only in a
 * comment ("this test forgets to call countWords") is not a reference to it.
 */
export function withoutComments(content: string, filePath: string): string {
  if (!content.includes("//") && !content.includes("/*")) return content;
  const comments: Comment[] = [];
  tokenize(content, { jsx: jsxEnabledFor(filePath), comments });
  return blankComments(content, comments);
}

interface TargetReferenceScope {
  files: string[];
  content: string;
  expectedLabel: string;
}

function extractExportedSymbols(
  content: string,
  kinds: Array<"function-declaration" | "function-variable">,
  filePath: string
): Array<{ name: string; line: number }> {
  const uniqueByName = new Map<string, { name: string; line: number }>();
  for (const symbol of findExportedFunctions(content, filePath)) {
    if (kinds.includes(symbol.kind) && !uniqueByName.has(symbol.name)) {
      uniqueByName.set(symbol.name, { name: symbol.name, line: symbol.line });
    }
  }
  return Array.from(uniqueByName.values());
}

function isValidRegex(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isWordChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

/** Exact equivalent of `/\b${escapeRegex(name)}\b/.test(content)` without compiling a regex per symbol. */
function containsWholeWord(content: string, name: string): boolean {
  if (name.length === 0) return false;
  if (!isWordChar(name.charCodeAt(0)) || !isWordChar(name.charCodeAt(name.length - 1))) {
    return new RegExp(`\\b${escapeRegex(name)}\\b`).test(content);
  }
  const len = name.length;
  const contentLen = content.length;
  let at = content.indexOf(name);
  while (at !== -1) {
    if ((at === 0 || !isWordChar(content.charCodeAt(at - 1))) && (at + len === contentLen || !isWordChar(content.charCodeAt(at + len)))) {
      return true;
    }
    at = content.indexOf(name, at + 1);
  }
  return false;
}

function resolveTargetScope(params: {
  sourceFile: string;
  targetFiles: string[];
  targetContentByFile: Map<string, string>;
  joinedTargetContent: string;
  pairRegex: RegExp | null;
  rule: SymbolReferenceRule;
}): TargetReferenceScope {
  if (!params.rule.targetPair || !params.pairRegex) {
    return {
      files: params.targetFiles,
      content: params.joinedTargetContent,
      expectedLabel: params.rule.targetFiles,
    };
  }

  const pairedTargetFile = params.sourceFile.replace(params.pairRegex, params.rule.targetPair.to);

  return {
    files: [pairedTargetFile],
    content: params.targetContentByFile.get(pairedTargetFile) ?? "",
    expectedLabel: pairedTargetFile,
  };
}

/** Where to use the symbol: in its paired file, or in any file that `targetFiles` matches. */
function nextStep(symbol: string, rule: SymbolReferenceRule, scope: TargetReferenceScope, exists: (path: string) => boolean): string {
  const [paired] = scope.files;
  if (!rule.targetPair || paired === undefined) return `Use "${symbol}" in a file that matches ${rule.targetFiles}`;
  return exists(paired) ? `Use "${symbol}" in ${paired}` : `Create ${paired} and use "${symbol}" in it`;
}

/**
 * Run symbol-reference rule to ensure exported symbols are referenced in target files.
 */
export async function runSymbolReferenceRule(
  rule: SymbolReferenceRule,
  options: RuleRunnerOptions
): Promise<RuleResult> {
  const context = getRuleContext(options);
  const { index } = context;
  const ruleExcludes = rule.exclude ?? [];
  const results: CheckResult[] = [];

  const sourceFiles = index.glob(rule.sourceFiles, ruleExcludes);
  const targetFiles = index.glob(rule.targetFiles, ruleExcludes);

  const targetContentByFile = new Map<string, string>();
  await index.readAhead(targetFiles);
  for (const filePath of targetFiles) {
    const content = index.read(filePath) ?? "";
    const stripped = hasReadableComments(filePath)
      ? blankComments(content, context.comments(filePath))
      : withoutComments(content, filePath);
    targetContentByFile.set(filePath, stripped);
  }
  const joinedTargetContent = rule.targetPair
    ? ""
    : targetFiles.map((filePath) => targetContentByFile.get(filePath) ?? "").join("\n");
  const pairRegex = rule.targetPair ? new RegExp(rule.targetPair.from) : null;

  const kinds = rule.symbolKinds ?? ["function-declaration", "function-variable"];
  const ignoreSet = new Set(rule.ignoreSymbols ?? []);

  if (rule.symbolPattern && !isValidRegex(rule.symbolPattern)) {
    results.push({
      file: ".chaperone.json",
      rule: `symbol-reference/${rule.id}`,
      message: `Invalid symbolPattern regex: ${rule.symbolPattern}`,
      ruleError: true,
      severity: "error",
      source: "custom",
    });
    return { ruleId: rule.id, results };
  }

  const symbolFilter = rule.symbolPattern ? new RegExp(rule.symbolPattern) : null;

  const inScope = context.inScope(sourceFiles);
  await index.readAhead(inScope);
  for (const sourceFile of inScope) {
    const content = index.read(sourceFile);
    if (content === null) {
      continue;
    }

    const exportedSymbols = extractExportedSymbols(content, kinds, sourceFile);
    const targetScope = resolveTargetScope({
      sourceFile,
      targetFiles,
      targetContentByFile,
      joinedTargetContent,
      pairRegex,
      rule,
    });

    for (const symbol of exportedSymbols) {
      if (ignoreSet.has(symbol.name)) {
        continue;
      }
      if (symbolFilter && !symbolFilter.test(symbol.name)) {
        continue;
      }

      if (containsWholeWord(targetScope.content, symbol.name)) {
        continue;
      }

      const targetExists = targetScope.files.every((filePath) => targetContentByFile.has(filePath));

      results.push({
        file: sourceFile,
        line: symbol.line,
        rule: `symbol-reference/${rule.id}`,
        message: rule.message || `Exported symbol "${symbol.name}" is not referenced in target files`,
        severity: rule.severity,
        source: "custom",
        suggestion: nextStep(symbol.name, rule, targetScope, (path) => index.exists(path)),
        context: {
          symbol: symbol.name,
          expectedValue: `Referenced in ${targetScope.expectedLabel}`,
          actualValue: targetExists ? "No reference found" : "Target file not found",
        },
      });
    }
  }

  return {
    ruleId: rule.id,
    results,
    filesChecked: sourceFiles.length,
  };
}

/**
 * Check if a rule is a SymbolReferenceRule.
 */
export function isSymbolReferenceRule(rule: unknown): rule is SymbolReferenceRule {
  // SAFETY: reads `type` of the non-null object checked just before, to compare it; a missing
  // `type` is undefined, which fails the comparison.
  return (
    typeof rule === "object"
    && rule !== null
    && (rule as SymbolReferenceRule).type === "symbol-reference"
  );
}
