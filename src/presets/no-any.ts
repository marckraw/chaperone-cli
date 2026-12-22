import type { ChaperonePreset } from "./types.ts";

export const noAnyPreset: ChaperonePreset = {
  name: "no-any",
  description: "No any: a type says what a value is, and the next agent reads it",
  settings: {
    files: { description: "The files to look in", default: "**/*.{ts,tsx,mts,cts}" },
    allowedIn: {
      description: "Globs for the files where any is fine",
      default: [],
      example: ["src/generated/**"],
    },
  },
  rules: {
    custom: [
      {
        type: "only-in",
        id: "preset/no-any",
        severity: "error",
        files: "{{files}}",
        types: "any",
        allowedIn: ["{{allowedIn}}"],
        message:
          "Write the type it really has. If that isn't known here, take unknown and check it, or a type parameter. " +
          "any switches the compiler off, and the next reader has to guess what the value is.",
        examples: {
          bad: [
            { file: "src/total.ts", code: "export const total = (order: any) => order.price * 1.2;\n" },
            { file: "src/total.ts", code: "export const order = JSON.parse(text) as any;\n" },
            { file: "src/orders.ts", code: "export type Orders = Record<string, any[]>;\n" },
            { file: "src/Price.tsx", code: "export const Price = (props: any) => <p>{props.price}</p>;\n" },
          ],
          good: [
            { file: "src/total.ts", code: "export const total = (order: { price: number }) => order.price * 1.2;\n" },
            { file: "src/read.ts", code: "export const read = (text: string): unknown => JSON.parse(text);\n" },
            { file: "src/some.ts", code: '// any order\nexport const some = Promise.any(orders).then(() => "any: yes");\n' },
            { file: "src/generated/api.ts", code: "export type Body = any;\n" },
          ],
        },
      },
    ],
  },
};
