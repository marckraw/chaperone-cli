import type { ChaperonePreset } from "./types.ts";

const GOOD = '{ "files": ["dist"], "engines": { "node": ">=24" }, "scripts": { "prepack": "npm run build" } }\n';

export const npmPackagePreset: ChaperonePreset = {
  name: "npm-package",
  description: "An npm package: it ships its built files, builds them before packing, and says which Node it needs",
  settings: {
    dist: { description: "The folder with the built files", default: "dist" },
    prepack: { description: "What scripts.prepack must say: a text, or a regex between slashes", default: "/\\b(build|tsc)\\b/", example: "npm run build" },
    node: { description: "What engines.node must say: a text, or a regex between slashes", default: "/\\d/", example: ">=24" },
  },
  rules: {
    custom: [
      {
        type: "package-json",
        id: "preset/ships-built-files",
        severity: "error",
        fields: {
          files: '/"(\\.\\/)?{{dist}}(\\/[^"]*)?"/',
          "scripts.prepack": "{{prepack}}",
          "engines.node": "{{node}}",
        },
        message: "The package ships what it built ({{dist}}/), builds it before npm pack and npm publish, and says which Node it needs",
        examples: {
          bad: [
            { file: "package.json", code: GOOD.replace('["dist"]', '["src"]') },
            { file: "package.json", code: GOOD.replace("prepack", "build") },
            { file: "package.json", code: GOOD.replace("node", "npm") },
          ],
          good: [{ file: "package.json", code: GOOD }],
        },
      },
    ],
  },
};
