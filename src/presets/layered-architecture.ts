import type { ChaperonePreset } from "./types.ts";

export const layeredArchitecturePreset: ChaperonePreset = {
  name: "layered-architecture",
  description:
    "Enforces FSD-style layered architecture with import boundaries, public APIs, and legacy directory retirement",
  settings: {
    root: { description: "The folder that holds the layers", default: "src" },
  },
  rules: {
    custom: [
      // ── Layer import boundaries ──────────────────────────────────
      {
        type: "layers",
        id: "preset/layer-boundaries",
        examples: {
          bad: [
            { file: "src/shared/format-price.ts", code: "import { cart } from \"../features/cart\";\n", with: { "src/features/cart/index.ts": "export const cart = [];\n" } },
            { file: "src/app/page.tsx", code: "import { total } from \"../features/cart/model/total\";\n", with: { "src/features/cart/index.ts": "export { total } from \"./model/total\";\n", "src/features/cart/model/total.ts": "export const total = 0;\n" } },
            { file: "src/features/cart/model/total.ts", code: "import { user } from \"../../auth\";\n", with: { "src/features/cart/index.ts": "export {};\n", "src/features/auth/index.ts": "export const user = 1;\n" } },
          ],
          good: [
            { file: "src/features/cart/index.ts", code: "import { formatPrice } from \"../../shared/format-price\";\n", with: { "src/shared/format-price.ts": "export const formatPrice = String;\n" } },
            { file: "src/app/page.tsx", code: "import { total } from \"../features/cart\";\n", with: { "src/features/cart/index.ts": "export { total } from \"./model/total\";\n", "src/features/cart/model/total.ts": "export const total = 0;\n" } },
          ],
        },
        severity: "error",
        layers: {
          shared: {
            files: "{{root}}/shared/**/*.{ts,tsx}",
            mayUse: [],
          },
          entities: {
            files: "{{root}}/entities/**/*.{ts,tsx}",
            mayUse: ["shared"],
          },
          // Without "features" in mayUse, one feature can't import another
          features: {
            files: "{{root}}/features/**/*.{ts,tsx}",
            modules: "{{root}}/features/*",
            mayUse: ["shared", "entities"],
          },
          widgets: {
            files: "{{root}}/widgets/**/*.{ts,tsx}",
            mayUse: ["shared", "entities", "features"],
          },
          app: {
            files: "{{root}}/app/**/*.{ts,tsx}",
            mayUse: ["shared", "entities", "features", "widgets"],
          },
        },
        files: "{{root}}/**/*.{ts,tsx}",
      },

      // ── Public API enforcement for entities ──────────────────────
      {
        type: "layers",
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
        layers: { entities: { modules: "{{root}}/entities/*" } },
        files: "{{root}}/**/*.{ts,tsx}",
      },

      // ── Block legacy directories ─────────────────────────────────
      {
        type: "files",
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
        gone: {
          "{{root}}/components/**/*": "Put it in {{root}}/shared/ui/ or {{root}}/features/<feature>/ui/",
          "{{root}}/hooks/**/*": "Put it in {{root}}/shared/hooks/ or {{root}}/features/<feature>/model/",
          "{{root}}/lib/**/*": "Put it in {{root}}/shared/lib/",
        },
      },
    ],
  },
};
