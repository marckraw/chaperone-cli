/** A project where rules of every type have something to say, for tests of how a check runs. */

import type { CustomRule } from "../check/types.ts";
import { makeProject } from "./fixtures.ts";

export const RULES: CustomRule[] = [
  { type: "only-in", id: "no-fetch", severity: "error", files: "src/**/*.{ts,tsx}", code: "\\bfetch\\(", allowedIn: ["src/f7.ts"], message: "No fetch" },
  { type: "only-in", id: "no-lodash", severity: "warning", files: "src/**", import: "lodash", message: "No lodash" },
  // It can't look for types or comments in the styles, which it says once for all files
  { type: "only-in", id: "no-any", severity: "error", files: "src/**", types: "any", message: "No any" },
  { type: "only-in", id: "no-comments", severity: "error", files: "src/**", comments: true, message: "No comments" },
  { type: "comment-integrity", id: "comments", severity: "error", files: "src/**/*.{ts,tsx}" },
  { type: "react-component-count", id: "one-component", severity: "error", files: "src/**/*.tsx", maxComponents: 1 },
  {
    type: "component-location",
    id: "ui",
    severity: "error",
    files: "src/**/*.tsx",
    componentType: "presentational",
    requiredLocation: "src/ui/",
    mustBeIn: true,
  },
  { type: "directive-export-pattern", id: "client", severity: "error", files: "src/**/*.tsx", directive: "use client", allowedExportNamePatterns: ["Client$"] },
  { type: "no-repeats", of: "code", id: "copies", severity: "error", files: "src/**/*.{ts,tsx}", minTokens: 30, minLines: 2 },
  { type: "no-repeats", of: "strings", id: "strings", severity: "error", files: "src/**/*.{ts,tsx}", max: 3, minTokens: 2 },
  { type: "no-repeats", of: "strings", id: "classes", severity: "error", files: "src/**/*.{ts,tsx}", within: "className=", max: 3, minTokens: 2 },
  { type: "no-repeats", of: "names", id: "names", severity: "error", files: "src/**/*.ts", key: "^f(\\d)" },
  { type: "layers", id: "layers", severity: "error", layers: { ui: { files: "src/ui/**", mayUse: [] }, code: { files: "src/*.ts" } } },
  { type: "symbol-reference", id: "tested", severity: "error", sourceFiles: "src/*.ts", targetFiles: "src/**/*.test.ts" },
  { type: "files", id: "needs-test", severity: "error", files: "src/*.ts", needs: "*.test.ts" },
];

/** 60 files, every one with something that rules find, and some that only a comparison of files finds. */
export function makeCrowd(): string {
  const files: Record<string, string> = { "src/theme.css": "/* Note */ .a { color: red }\n" };
  for (let index = 0; index < 40; index++) {
    files[`src/f${index}.ts`] = [
      index % 5 === 0 ? 'import map from "lodash";' : `const map = ${index};`,
      // Every sixth is a comment that a merge broke: it opens twice
      ...(index % 6 === 0 ? ["/**", ` * Loads ${index}.`, "/**", ` * Loads it.`, " */"] : [`// Note: ${index}`]),
      `export function load${index}(input: any): unknown {`,
      `  return fetch("two words ${index % 6}") ?? map ?? input;`,
      "}",
      ...(index % 9 === 0 ? ["export function same(a: number, b: number): number {", "  const c = a * b + a - b;", "  const d = c * c + a / b;", "  return c > d ? c - d : d - c;", "}"] : []),
      "",
    ].join("\n");
  }
  for (let index = 0; index < 20; index++) {
    files[`src/${index % 3 === 0 ? "ui" : "pages"}/View${index}.tsx`] = [
      '"use client";',
      `import { load${index} } from "../f${index}.ts";`,
      `export function View${index}() { return <p className="flex gap-2">{String(load${index}(1))}</p>; }`,
      ...(index % 2 === 0 ? [`export function Other${index}() { return <b>{fetch("x")}</b>; }`] : []),
      "",
    ].join("\n");
  }
  return makeProject(files);
}
