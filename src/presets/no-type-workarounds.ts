import type { ChaperonePreset } from "./types.ts";

/** A type that every value goes into, or that goes into every type: a cast through it is never refused. */
const MIDDLE = "(?:unknown|any|never|object|\\{\\s*\\})";

/** `(row as unknown) as Order`. In `read(row as unknown) as Order` the bracket is a call's: those are two casts of two values. */
const IN_BRACKETS = `\\bas(?=\\s+${MIDDLE}\\s*\\)\\s*as\\b)(?<=(?<![\\w$)\\]>.])\\((?:[^()]|\\([^()]*\\))*as)\\s+${MIDDLE}\\s*\\)\\s*as\\b`;

const DIRECTIVE = "(?:^|[\\s;,(){}])(?://+|/\\*+)\\s*@ts-";

const settings = {
  files: "{{files}}",
  allowedIn: ["{{allowedIn}}"],
};

export const noTypeWorkaroundsPreset: ChaperonePreset = {
  name: "no-type-workarounds",
  description: "No way around the type checker: a type that hides an error is one the next agent believes",
  settings: {
    files: { description: "The files to look in", default: "**/*.{ts,tsx,mts,cts}" },
    allowedIn: {
      description: "Globs for the files where these are fine",
      default: [],
      example: ["**/*.test.{ts,tsx}"],
    },
  },
  rules: {
    custom: [
      {
        ...settings,
        type: "only-in",
        id: "preset/no-double-cast",
        severity: "error",
        code: [`\\bas\\s+${MIDDLE}\\s+as\\b`, IN_BRACKETS, `<[^<>;()]+>\\s*\\(?\\s*<${MIDDLE}>`],
        message:
          "The compiler says these types don't fit, and a second cast only stops it from asking. " +
          "Correct the type where the value comes from. If that can't be known, take it as unknown and check it: a type guard, or a schema.",
        examples: {
          bad: [
            { file: "src/order.ts", code: "export const order = row as unknown as Order;\n" },
            { file: "src/order.ts", code: "export const id = (row as unknown as { id: string }).id;\n" },
          ],
          good: [
            { file: "src/order.ts", code: "export const order: Order = { id: row.id, price: row.price };\n" },
            { file: "src/order.ts", code: "const value: unknown = JSON.parse(text);\nexport const order = isOrder(value) ? value : null;\n" },
            { file: "src/order.ts", code: "export const order = read(row as unknown) as Order;\n" },
            { file: "src/order.ts", code: "// Not row as unknown as Order\nexport const order = OrderSchema.parse(row);\n" },
            { file: "src/order.test.ts", code: "const order = { id: '1' } as unknown as Order;\n" },
          ],
        },
      },
      {
        ...settings,
        type: "only-in",
        id: "preset/no-cast-to-never",
        severity: "error",
        code: `\\bas\\s+never\\b(?=\\s*(?:$|[),;:?}\\]|&=.\`]|//|/\\*))`,
        message:
          "never fits everywhere, so this hides that the value has the wrong type for its place. " +
          "Give the value the type that is asked for there, or correct what the function takes.",
        examples: {
          bad: [
            { file: "src/save.ts", code: "save(order as never);\n" },
            { file: "src/save.ts", code: "export const first: Order = order as never;\n" },
          ],
          good: [
            { file: "src/save.ts", code: "save({ id: order.id, price: order.price });\n" },
            { file: "src/fail.ts", code: "export const fail = (text: string): never => {\n  throw new Error(text);\n};\n" },
            { file: "src/text.ts", code: 'export const text = "as never before";\n' },
          ],
        },
      },
      {
        ...settings,
        type: "only-in",
        id: "preset/no-ts-ignore",
        severity: "error",
        in: "file",
        code: `${DIRECTIVE}(?:ignore|nocheck|expect-error)\\b`,
        message:
          "This hides the error, and the wrong type stays. Correct the type. " +
          "If a package's own types are wrong, declare the right ones in one .d.ts file.",
        examples: {
          bad: [
            { file: "src/order.ts", code: "// @ts-ignore\nexport const price: number = order.price;\n" },
            { file: "src/order.ts", code: "// @ts-expect-error the price is a text\nexport const price: number = order.price;\n" },
            { file: "src/Order.tsx", code: "export const Order = () => (\n  <p>\n    {/* @ts-ignore */}\n    <Price of={1} />\n  </p>\n);\n" },
          ],
          good: [
            { file: "src/order.ts", code: "export const price = Number(order.price);\n" },
            { file: "src/text.ts", code: 'export const text = "// @ts-ignore";\n' },
          ],
        },
      },
    ],
  },
};
