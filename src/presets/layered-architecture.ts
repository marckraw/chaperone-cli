import type { ChaperonePreset } from "./types.ts";

export const layeredArchitecturePreset: ChaperonePreset = {
  name: "layered-architecture",
  description:
    "Enforces FSD-style layered architecture with import boundaries, public APIs, and legacy directory retirement",
  rules: {
    custom: [
      // ── Layer import boundaries ──────────────────────────────────
      {
        type: "import-boundary",
        id: "preset/layer-boundaries",
        examples: {
          bad: [
            { file: "src/shared/format-price.ts", code: "import { cart } from \"../features/cart\";\n", with: { "src/features/cart/index.ts": "export const cart = [];\n" } },
          ],
          good: [
            { file: "src/features/cart/index.ts", code: "import { formatPrice } from \"../../shared/format-price\";\n", with: { "src/shared/format-price.ts": "export const formatPrice = String;\n" } },
          ],
        },
        severity: "error",
        layers: {
          shared: {
            files: "src/shared/**/*.{ts,tsx}",
            allowImportsFrom: [],
          },
          entities: {
            files: "src/entities/**/*.{ts,tsx}",
            allowImportsFrom: ["shared"],
          },
          features: {
            files: "src/features/**/*.{ts,tsx}",
            allowImportsFrom: ["shared", "entities"],
          },
          widgets: {
            files: "src/widgets/**/*.{ts,tsx}",
            allowImportsFrom: ["shared", "entities", "features"],
          },
          app: {
            files: "src/app/**/*.{ts,tsx}",
            allowImportsFrom: ["shared", "entities", "features", "widgets"],
          },
        },
      },

      // ── Public API enforcement for features ──────────────────────
      {
        type: "public-api",
        id: "preset/feature-public-api",
        examples: {
          bad: [
            { file: "src/app/page.tsx", code: "import { total } from \"../features/cart/model/total\";\n", with: { "src/features/cart/index.ts": "export { total } from \"./model/total\";\n", "src/features/cart/model/total.ts": "export const total = 0;\n" } },
          ],
          good: [
            { file: "src/app/page.tsx", code: "import { total } from \"../features/cart\";\n", with: { "src/features/cart/index.ts": "export { total } from \"./model/total\";\n", "src/features/cart/model/total.ts": "export const total = 0;\n" } },
          ],
        },
        severity: "error",
        modules: "src/features/*",
        files: "src/**/*.{ts,tsx}",
        barrelFile: "index.ts",
        allowSameModule: true,
      },

      // ── Public API enforcement for entities ──────────────────────
      {
        type: "public-api",
        id: "preset/entity-public-api",
        examples: {
          bad: [
            { file: "src/app/page.tsx", code: "import { total } from \"../entities/order/model/total\";\n", with: { "src/entities/order/index.ts": "export { total } from \"./model/total\";\n", "src/entities/order/model/total.ts": "export const total = 0;\n" } },
          ],
          good: [
            { file: "src/app/page.tsx", code: "import { total } from \"../entities/order\";\n", with: { "src/entities/order/index.ts": "export { total } from \"./model/total\";\n", "src/entities/order/model/total.ts": "export const total = 0;\n" } },
          ],
        },
        severity: "error",
        modules: "src/entities/*",
        files: "src/**/*.{ts,tsx}",
        barrelFile: "index.ts",
        allowSameModule: true,
      },

      // ── Block legacy directories ─────────────────────────────────
      {
        type: "retired-path",
        id: "preset/no-legacy-dirs",
        examples: {
          bad: [
            { file: "src/hooks/useCart.ts", code: "export const useCart = () => [];\n" },
          ],
          good: [
            { file: "src/shared/hooks/useCart.ts", code: "export const useCart = () => [];\n" },
          ],
        },
        severity: "error",
        paths: [
          {
            pattern: "src/components/**/*",
            reason: "Use layered architecture",
            migratedTo: "src/shared/ui/ or src/features/<feature>/ui/",
          },
          {
            pattern: "src/hooks/**/*",
            reason: "Use layered architecture",
            migratedTo: "src/shared/hooks/ or src/features/<feature>/model/",
          },
          {
            pattern: "src/lib/**/*",
            reason: "Use layered architecture",
            migratedTo: "src/shared/lib/",
          },
        ],
      },
    ],
  },
};
