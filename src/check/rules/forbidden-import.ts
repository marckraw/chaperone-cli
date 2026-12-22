import { matchGlob } from "../../utils/glob.ts";
import { regexMatches } from "../../utils/text.ts";
import type { CheckResult, ForbiddenImportRule } from "../types.ts";
import type { RuleResult, RuleRunnerOptions } from "./types.ts";
import { codeMatches } from "./utils/code-matches.ts";
import { getRuleContext } from "./utils/rule-context.ts";

function compileRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

export async function runForbiddenImportRule(
  rule: ForbiddenImportRule,
  options: RuleRunnerOptions
): Promise<RuleResult> {
  const context = getRuleContext(options);
  const { index } = context;
  const results: CheckResult[] = [];

  const files = index.glob(rule.files, rule.exclude ?? []);

  const includeTypeImports = rule.includeTypeImports ?? false;

  for (const file of context.inScope(files)) {
    const content = index.read(file);
    if (content === null) {
      continue;
    }

    // Check import restrictions
    if (rule.restrictions) {
      const imports = context
        .imports(file)
        .filter((entry) => includeTypeImports || !entry.isTypeImport);

      for (const imp of imports) {
        for (const restriction of rule.restrictions) {
          const sourceRegex = compileRegex(restriction.source);
          if (!sourceRegex) {
            return {
              ruleId: rule.id,
              results: [
                {
                  file: ".chaperone.json",
                  rule: `forbidden-import/${rule.id}`,
                  message: `Invalid restriction source regex: ${restriction.source}`,
                  ruleError: true,
                  severity: "error",
                  source: "custom",
                },
              ],
            };
          }

          if (sourceRegex.test(imp.source)) {
            // Check if this file is in the allowedIn list
            const isAllowed = (restriction.allowedIn ?? []).some((glob) =>
              matchGlob(file, glob)
            );
            if (!isAllowed) {
              results.push({
                file,
                rule: `forbidden-import/${rule.id}`,
                message:
                  restriction.message ||
                  rule.message ||
                  `Import "${imp.source}" is not allowed in this file`,
                severity: rule.severity,
                source: "custom",
                line: imp.line,
                context: {
                  matchedText: imp.source,
                },
              });
            }
          }
        }
      }
    }

    // Check code patterns (e.g., function calls)
    if (rule.checkPatterns) {
      for (const checkPattern of rule.checkPatterns) {
        const regex = compileRegex(checkPattern.pattern);
        if (!regex) {
          return {
            ruleId: rule.id,
            results: [
              {
                file: ".chaperone.json",
                rule: `forbidden-import/${rule.id}`,
                message: `Invalid checkPattern regex: ${checkPattern.pattern}`,
                ruleError: true,
                severity: "error",
                source: "custom",
              },
            ],
          };
        }

        const isAllowed = (checkPattern.allowedIn ?? []).some((glob) => matchGlob(file, glob));
        if (isAllowed) continue;

        // Only the first match per file and pattern is reported, to avoid noise
        const globalRegex = new RegExp(checkPattern.pattern, "g");
        const matches =
          checkPattern.in === "file"
            ? regexMatches(content, globalRegex, { includeEmpty: true })
            : codeMatches(content, globalRegex, () => context.comments(file), { includeEmpty: true });
        const first = matches.next();
        if (first.done) continue;

        results.push({
          file,
          rule: `forbidden-import/${rule.id}`,
          message:
            checkPattern.message ||
            rule.message ||
            `Pattern "${checkPattern.pattern}" is not allowed in this file`,
          severity: rule.severity,
          source: "custom",
          line: content.slice(0, first.value.index).split("\n").length,
          context: {
            matchedText: first.value[0],
          },
        });
      }
    }
  }

  return {
    ruleId: rule.id,
    results,
    filesChecked: files.length,
  };
}

export function isForbiddenImportRule(
  rule: unknown
): rule is ForbiddenImportRule {
  // SAFETY: reads `type` of the non-null object checked just before, to compare it; a missing
  // `type` is undefined, which fails the comparison.
  return (
    typeof rule === "object" &&
    rule !== null &&
    (rule as ForbiddenImportRule).type === "forbidden-import"
  );
}
