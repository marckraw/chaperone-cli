import type { ChaperonePreset } from "./types.ts";

export const packageEssentialsPreset: ChaperonePreset = {
  name: "package-essentials",
  description:
    "Ensures package.json has essential scripts: dev, build, test, lint",
  rules: {
    custom: [
      {
        type: "package-json",
        id: "preset/required-scripts",
        examples: {
          bad: [
            { file: "package.json", code: "{ \"scripts\": { \"dev\": \"vite\", \"build\": \"vite build\" } }\n" },
          ],
          good: [
            { file: "package.json", code: "{ \"scripts\": { \"dev\": \"vite\", \"build\": \"vite build\", \"test\": \"vitest run\", \"lint\": \"oxlint\" } }\n" },
          ],
        },
        severity: "error",
        fields: { "scripts.dev": true, "scripts.build": true, "scripts.test": true, "scripts.lint": true },
        message: "package.json must have dev, build, test, and lint scripts",
      },
    ],
  },
};
