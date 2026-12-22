import type { ChaperonePreset } from "./types.ts";

export const reactLayeredPreset: ChaperonePreset = {
  name: "react-layered",
  description:
    "Enforces a layered React architecture with Feature-Sliced Design conventions",
  rules: {
    custom: [
      {
        type: "import-boundary",
        id: "preset/fsd-layers",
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
      {
        type: "retired-path",
        id: "preset/no-legacy-dirs",
        examples: {
          bad: [
            { file: "src/hooks/useCart.ts", code: "export const useCart = () => [];\n" },
          ],
          good: [
            { file: "src/features/cart/model/useCart.ts", code: "export const useCart = () => [];\n" },
          ],
        },
        severity: "error",
        paths: [
          {
            pattern: "src/components/**/*",
            reason: "Use layered architecture",
            migratedTo: "src/features/<feature>/ui/",
          },
          {
            pattern: "src/hooks/**/*",
            reason: "Use layered architecture",
            migratedTo: "src/features/<feature>/model/",
          },
          {
            pattern: "src/lib/**/*",
            reason: "Use layered architecture",
            migratedTo: "src/shared/lib/",
          },
        ],
      },
      {
        type: "file-contract",
        id: "preset/presentational-purity",
        examples: {
          bad: [
            { file: "src/Card.presentational.tsx", code: "export function Card() {\n  const [open] = useState(false);\n  return <div hidden={!open} />;\n}\n" },
          ],
          good: [
            { file: "src/Card.presentational.tsx", code: "export function Card({ open }: { open: boolean }) {\n  return <div hidden={!open} />;\n}\n" },
          ],
        },
        severity: "error",
        files: "src/**/*.presentational.tsx",
        forbiddenPatterns: [
          "\\buseEffect\\s*\\(",
          "\\buseState\\s*\\(",
          "\\buseContext\\s*\\(",
          "\\bfetch\\s*\\(",
        ],
        message: "Presentational components must not contain side effects or state",
      },
      {
        type: "file-contract",
        id: "preset/pure-file-purity",
        examples: {
          bad: [
            { file: "src/price.pure.ts", code: "export const loadPrice = (id: string) => fetch(`/prices/${id}`);\n" },
          ],
          good: [
            { file: "src/price.pure.ts", code: "export const addTax = (price: number, rate: number) => price * (1 + rate);\n" },
          ],
        },
        severity: "error",
        files: "src/**/*.pure.ts",
        forbiddenPatterns: [
          "\\buseEffect\\s*\\(",
          "\\buseState\\s*\\(",
          "\\bfetch\\s*\\(",
          "\\bsetTimeout\\s*\\(",
          "\\bsetInterval\\s*\\(",
        ],
        message: "Pure files must not contain side effects",
      },
      {
        type: "file-pairing",
        id: "preset/pure-files-need-tests",
        examples: {
          bad: [
            { file: "src/price.pure.ts", code: "export const addTax = (price: number) => price * 1.2;\n" },
          ],
          good: [
            { file: "src/price.pure.ts", code: "export const addTax = (price: number) => price * 1.2;\n", with: { "src/price.pure.test.ts": "" } },
          ],
        },
        severity: "warning",
        files: "src/**/*.pure.ts",
        pair: {
          from: "\\.pure\\.ts$",
          to: ".pure.test.ts",
        },
        mustExist: true,
      },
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
    ],
  },
};
