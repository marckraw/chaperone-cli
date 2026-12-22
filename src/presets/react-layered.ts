import type { ChaperonePreset } from "./types.ts";

export const reactLayeredPreset: ChaperonePreset = {
  name: "react-layered",
  description:
    "Enforces a layered React architecture with Feature-Sliced Design conventions",
  settings: {
    root: { description: "The folder that holds the layers", default: "src" },
  },
  rules: {
    custom: [
      {
        type: "layers",
        id: "preset/fsd-layers",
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
      {
        type: "files",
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
        gone: {
          "{{root}}/components/**/*": "Put it in {{root}}/features/<feature>/ui/",
          "{{root}}/hooks/**/*": "Put it in {{root}}/features/<feature>/model/",
          "{{root}}/lib/**/*": "Put it in {{root}}/shared/lib/",
        },
      },
      {
        type: "only-in",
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
        files: "{{root}}/**/*.presentational.tsx",
        code: [
          "\\buseEffect\\s*\\(",
          "\\buseState\\s*\\(",
          "\\buseContext\\s*\\(",
          "\\bfetch\\s*\\(",
        ],
        message: "Presentational components must not contain side effects or state",
      },
      {
        type: "only-in",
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
        files: "{{root}}/**/*.pure.ts",
        code: [
          "\\buseEffect\\s*\\(",
          "\\buseState\\s*\\(",
          "\\bfetch\\s*\\(",
          "\\bsetTimeout\\s*\\(",
          "\\bsetInterval\\s*\\(",
        ],
        message: "Pure files must not contain side effects",
      },
      {
        type: "files",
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
        files: "{{root}}/**/*.pure.ts",
        needs: "*.pure.test.ts",
      },
    ],
  },
};
