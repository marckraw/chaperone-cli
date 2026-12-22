import type { ChaperonePreset } from "./types.ts";

/** Comments that a tool reads: without them it does something else. */
export const TOOL_COMMENTS = [
  "^@ts-(expect-error|ignore|nocheck|check)\\b",
  "^(eslint|oxlint|stylelint|tslint)[- ](disable|enable)\\b",
  "^eslint-env\\b",
  "^(biome|deno|dprint|prettier|oxfmt|jscpd|chaperone|knip|c8|v8|istanbul|node:coverage)[-: ](lint-)?(ignore|disable|enable)\\b",
  // Pure calls, for bundlers; triple-slash directives; sources of bundled code
  "^[#@]__[A-Z_]+__",
  "^/\\s*<(reference|amd-)",
  "^[#@]\\s*source(MappingURL|URL)=",
  "^(webpack\\w+:|@vite-ignore\\b|turbopackIgnore:)",
  // A test file's environment, JSX settings, and types in JavaScript
  "^@(vitest|jest)-environment\\b",
  "^@jsx\\w*\\s",
  "^@\\w+\\s*\\{",
  // Licenses that minifiers keep
  "^(!|@license\\b|@preserve\\b|SPDX-License-Identifier:)",
];

export const noCommentsPreset: ChaperonePreset = {
  name: "no-comments",
  description: "No comments in the code: they drift from it, and the next agent believes them",
  settings: {
    files: { description: "The files to look in", default: "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}" },
    allowedIn: {
      description: "Globs for the files where comments are fine",
      default: [],
      example: ["src/generated/**"],
    },
    allowed: {
      description: "Regexes for comments that are fine anywhere, on top of those that tools read",
      default: [],
      example: ["^SAFETY:"],
    },
    forTools: {
      description: "Regexes for the comments that tools read. [] forbids those too",
      default: TOOL_COMMENTS,
    },
  },
  rules: {
    custom: [
      {
        type: "only-in",
        id: "preset/no-comments",
        severity: "error",
        files: "{{files}}",
        comments: true,
        allowedIn: ["{{allowedIn}}"],
        allowedComments: ["{{forTools}}", "{{allowed}}"],
        message:
          "Remove the comment and let the code say it: a better name, a smaller function, a type or a test. " +
          "Comments drift from the code, and the next reader believes them.",
        examples: {
          bad: [
            { file: "src/total.ts", code: "// Adds the tax\nexport const total = (price: number) => price * 1.2;\n" },
            { file: "src/total.ts", code: "/** Adds the tax. */\nexport const total = (price: number) => price * 1.2;\n" },
            { file: "src/Price.tsx", code: "export const Price = () => <p>{/* with tax */}12</p>;\n" },
          ],
          good: [
            { file: "src/total.ts", code: "export const addTax = (price: number) => price * 1.2;\n" },
            { file: "src/link.ts", code: 'export const link = "https://example.com/*";\n' },
            { file: "src/old.ts", code: "// @ts-expect-error old types\nimport old from \"old\";\n" },
            { file: "src/generated/api.ts", code: "// Generated from the schema\nexport type Id = string;\n" },
            { file: "src/id.ts", code: "// SAFETY: checked by isId above\nexport const id = text as Id;\n" },
          ],
        },
      },
    ],
  },
};
