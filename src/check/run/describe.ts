import type { CustomRule } from "../types.ts";

/** What a rule is about to look at, for `--debug`. */
export function describeRule(rule: CustomRule): string {
  const typeLabel = rule.source ? `${rule.type}*` : rule.type;
  const excludeInfo = rule.exclude?.length ? ` (excluding: ${rule.exclude.join(", ")})` : "";
  return `  [${typeLabel}] ${rule.id}: ${whatItDoes(rule)}${excludeInfo}`;
}

function whatItDoes(rule: CustomRule): string {
  switch (rule.type) {
    case "reserved-names":
      return `checking names reserved by "${rule.package}" in "${rule.files}"`;
    case "registered-in-map":
      return `checking schemas in "${rule.files}" against "${rule.mapFile}"`;
    case "files":
      return `checking files "${rule.files ?? Object.keys(rule.gone ?? {}).join(", ")}"`;
    case "only-in": {
      const what = [rule.code ?? [], rule.import ?? []].flat().map((one) => `"${one}"`).join(", ");
      return `looking for ${what} in "${rule.files}", allowed in [${(rule.allowedIn ?? []).join(", ")}]`;
    }
    case "package-json":
      return `checking package.json fields: ${Object.keys(rule.fields).join(", ")}`;
    case "component-location":
      return `${rule.componentType} components ${rule.mustBeIn ? "must be in" : "must NOT be in"} "${rule.requiredLocation}"`;
    case "react-component-count":
      return `limiting React components to ${rule.maxComponents ?? 1} per file in "${rule.files}"`;
    case "command":
      return `running command "${[rule.command, ...(rule.args ?? [])].join(" ").trim()}"`;
    case "symbol-reference":
      return `checking exported symbols from "${rule.sourceFiles}" against "${rule.targetFiles}"`;
    case "layers":
      return `checking imports across layers [${Object.keys(rule.layers).join(", ")}]`;
    case "directive-export-pattern":
      return `checking exports in files with "${rule.directive}"`;
    case "comment-integrity":
      return `checking block comments in "${rule.files}"`;
    case "no-repeats":
      return `looking for repeated ${rule.of} in "${rule.files}"`;
  }
}
