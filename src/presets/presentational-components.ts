import type { ChaperonePreset } from "./types.ts";

export const presentationalComponentsPreset: ChaperonePreset = {
  name: "presentational-components",
  description:
    "Enforces the .presentational.tsx discipline: render-only components with no hooks, state, or side effects",
  rules: {
    custom: [
      // ── No side effects in .presentational.tsx ───────────────────
      {
        type: "file-contract",
        id: "preset/presentational-no-side-effects",
        examples: {
          bad: [
            { file: "src/Card.presentational.tsx", code: "export function Card({ id }: { id: string }) {\n  useEffect(() => track(id), [id]);\n  return <div />;\n}\n" },
          ],
          good: [
            { file: "src/Card.presentational.tsx", code: "export function Card({ title }: { title: string }) {\n  return <div>{title}</div>;\n}\n" },
          ],
        },
        severity: "error",
        files: "**/*.presentational.tsx",
        forbiddenPatterns: [
          "\\buseEffect\\s*\\(",
          "\\buseLayoutEffect\\s*\\(",
          "\\buseInsertionEffect\\s*\\(",
          "\\bfetch\\s*\\(",
          "\\bXMLHttpRequest\\b",
        ],
        message: "Presentational components must not contain side effects",
      },

      // ── No stateful hooks in .presentational.tsx ─────────────────
      {
        type: "file-contract",
        id: "preset/presentational-no-stateful-hooks",
        examples: {
          bad: [
            { file: "src/Card.presentational.tsx", code: "export function Card() {\n  const [open] = useState(false);\n  return <div hidden={!open} />;\n}\n" },
          ],
          good: [
            { file: "src/Card.presentational.tsx", code: "export function Card({ open }: { open: boolean }) {\n  return <div hidden={!open} />;\n}\n" },
          ],
        },
        severity: "error",
        files: "**/*.presentational.tsx",
        forbiddenPatterns: [
          "\\buseState\\s*\\(",
          "\\buseReducer\\s*\\(",
          "\\buseContext\\s*\\(",
          "\\buseImperativeHandle\\s*\\(",
        ],
        message: "Presentational components must not use stateful hooks",
      },
    ],
  },
};
