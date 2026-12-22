import type { RuleType } from "../check/config-schema.ts";

/** One valid example of every rule type. */
export const VALID_RULES: Record<RuleType, Record<string, unknown>> = {
  "reserved-names": {
    type: "reserved-names",
    id: "no-backpack-shadowing",
    severity: "error",
    package: "@ef-global/backpack",
    files: "src/components/**/*.{ts,tsx}",
  },
  "registered-in-map": {
    type: "registered-in-map",
    id: "schema-is-registered",
    severity: "error",
    files: "src/**/*.sb.ts",
    mapFile: "src/components/component-list.ts",
  },
  "only-in": {
    type: "only-in",
    id: "no-console",
    severity: "error",
    files: "src/**/*.ts",
    code: "console\\.log\\(",
    message: "No console.log",
  },
  files: {
    type: "files",
    id: "tests",
    severity: "error",
    files: "src/**/*.pure.ts",
    needs: "*.pure.test.ts",
  },
  "package-fields": {
    type: "package-fields",
    id: "pkg",
    severity: "error",
    requiredFields: ["name"],
  },
  "component-location": {
    type: "component-location",
    id: "ui",
    severity: "error",
    files: "src/**/*.tsx",
    componentType: "presentational",
    requiredLocation: "src/ui/",
    mustBeIn: true,
  },
  "react-component-count": {
    type: "react-component-count",
    id: "one-component",
    severity: "error",
    files: "src/**/*.tsx",
    maxComponents: 1,
  },
  command: {
    type: "command",
    id: "cmd",
    severity: "error",
    command: "node",
    args: ["--version"],
  },
  "symbol-reference": {
    type: "symbol-reference",
    id: "symbols",
    severity: "error",
    sourceFiles: "src/**/*.pure.ts",
    targetFiles: "src/**/*.pure.test.ts",
  },
  layers: {
    type: "layers",
    id: "layers",
    severity: "error",
    layers: {
      shared: { files: "src/shared/**", mayUse: [] },
      app: { files: "src/app/**", mayUse: ["shared"] },
    },
  },
  "directive-export-pattern": {
    type: "directive-export-pattern",
    id: "use-client",
    severity: "error",
    files: "src/**/*.tsx",
    directive: "use client",
    allowedExportNamePatterns: ["^[A-Z]"],
  },
  "comment-integrity": {
    type: "comment-integrity",
    id: "comments",
    severity: "error",
    files: "src/**/*.{ts,tsx}",
  },
  "no-repeats": {
    type: "no-repeats",
    id: "copied-code",
    severity: "error",
    files: "src/**/*.{ts,tsx}",
    of: "code",
    minTokens: 100,
    allow: [{ files: ["src/a.ts", "src/b.ts"], reason: "Merged in the next release" }],
  },
};

