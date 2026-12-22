import type { ChaperonePreset } from "./types.ts";

const CODE = "src/**/*.{ts,mts,cts,js,mjs,cjs}";
const TESTS = ["**/*.{test,spec}.*", "**/__tests__/**"];

export const cliPreset: ChaperonePreset = {
  name: "cli",
  description: "A command-line tool: only the files you name print, exit or read the environment, and the command is built",
  settings: {
    entry: { description: "The files that run the command: they may print, exit and read the environment", example: ["src/cli.ts"] },
    printsIn: { description: "Other files that may print", default: [], example: ["src/spinner.ts"] },
    exitsIn: { description: "Other files that may exit", default: [], example: ["src/signals.ts"] },
    readsEnvIn: { description: "Other files that may read the environment", default: [], example: ["src/config.ts"] },
    files: { description: "The code to look in", default: CODE },
    dist: { description: "The folder with the built files", default: "dist" },
  },
  rules: {
    custom: [
      {
        type: "only-in",
        id: "preset/prints-in-entry",
        severity: "error",
        files: "{{files}}",
        exclude: TESTS,
        code: "\\bconsole\\.|\\bprocess\\.(stdout|stderr)\\b",
        allowedIn: ["{{entry}}", "{{printsIn}}"],
        message: "Return the text and let the entry print it ({{entry}}): then it can be tested, and piped.",
        examples: {
          bad: [
            { file: "src/query.ts", code: "export function show(rows: string[]) {\n  console.log(rows.join(\"\\n\"));\n}\n" },
            { file: "src/query.ts", code: "process.stderr.write(\"loading\");\n" },
          ],
          good: [
            { file: "src/cli.ts", code: "console.log(show(rows));\n" },
            { file: "src/spinner.ts", code: "process.stderr.write(frame);\n" },
            { file: "src/query.test.ts", code: "console.log(\"while testing\");\n" },
          ],
        },
      },
      {
        type: "only-in",
        id: "preset/exits-in-entry",
        severity: "error",
        files: "{{files}}",
        exclude: TESTS,
        code: "\\bprocess\\.exit(Code)?\\b",
        allowedIn: ["{{entry}}", "{{exitsIn}}"],
        message: "Throw an error instead, and let the entry choose the exit code ({{entry}}): an exit here cuts off what is still being written.",
        examples: {
          bad: [
            { file: "src/args.ts", code: "if (args.length === 0) process.exit(2);\n" },
            { file: "src/args.ts", code: "process.exitCode = 1;\n" },
          ],
          good: [
            { file: "src/args.ts", code: "if (args.length === 0) throw new UsageError(\"no project given\");\n" },
            { file: "src/cli.ts", code: "process.exitCode = 2;\n" },
          ],
        },
      },
      {
        type: "only-in",
        id: "preset/env-where-listed",
        severity: "error",
        files: "{{files}}",
        exclude: TESTS,
        code: [
          "\\bprocess\\.env\\b",
          "\\{[^{}]*\\benv\\b[^{}]*\\}\\s*=\\s*process\\b(?!\\.)",
          "\\bimport\\s*\\{[^{}]*\\benv\\b[^{}]*\\}\\s*from\\s*[\"'](node:)?process[\"']",
        ],
        allowedIn: ["{{entry}}", "{{readsEnvIn}}"],
        message: "Take the value as a parameter, and read the environment in one place ({{entry}}): then it's clear which variables count.",
        examples: {
          bad: [
            { file: "src/sync.ts", code: "const debug = process.env[\"DEBUG\"];\n" },
            { file: "src/sync.ts", code: "const { env } = process;\n" },
            { file: "src/sync.ts", code: "import { env } from \"node:process\";\n" },
          ],
          good: [
            { file: "src/sync.ts", code: "export const sync = (env: Environment) => env.token;\nconst { env } = process.versions;\n" },
            { file: "src/config.ts", code: "const token = process.env[\"TOKEN\"];\n" },
          ],
        },
      },
      {
        type: "package-json",
        id: "preset/bin-is-built",
        severity: "error",
        fields: { bin: '/^((\\.\\/)?{{dist}}\\/.+|\\{("[^"]+":"(\\.\\/)?{{dist}}\\/[^"]+",?)+\\})$/' },
        message: "Point the command at the built file in {{dist}}/: Node doesn't run TypeScript inside node_modules.",
        examples: {
          bad: [
            { file: "package.json", code: "{ \"bin\": { \"tool\": \"src/cli.ts\" } }\n" },
            { file: "package.json", code: "{ \"bin\": { \"tool\": \"dist/cli.js\", \"other\": \"src/other.ts\" } }\n" },
            { file: "package.json", code: "{ \"name\": \"tool\" }\n" },
          ],
          good: [
            { file: "package.json", code: "{ \"bin\": { \"tool\": \"./dist/cli.js\", \"other\": \"dist/other.js\" } }\n" },
            { file: "package.json", code: "{ \"bin\": \"dist/cli.js\" }\n" },
          ],
        },
      },
    ],
  },
};
