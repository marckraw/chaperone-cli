import type { ChaperonePreset } from "./types.ts";

export const reactNativeExpoPreset: ChaperonePreset = {
  name: "react-native-expo",
  description:
    "Enforces conventions for React Native + Expo apps",
  rules: {
    custom: [
      // ── File extension discipline ────────────────────────────────
      {
        type: "regex",
        id: "preset/require-tsx-for-jsx",
        examples: {
          bad: [
            { file: "src/card.ts", code: "export const Card = () => <Text size=\"small\">Hi</Text>;\n" },
          ],
          good: [
            { file: "src/card.tsx", code: "export const Card = () => <Text size=\"small\">Hi</Text>;\n" },
          ],
        },
        severity: "error",
        pattern:
          "(<[A-Z][a-zA-Z0-9]*\\s+[a-zA-Z]+=|<[A-Z][a-zA-Z0-9]*\\s*/>|<[A-Z][a-zA-Z0-9]*>[^<]*</[A-Z])",
        files: "**/*.ts",
        exclude: ["**/*.d.ts"],
        message: "Files containing JSX must use .tsx extension.",
        mustMatch: false,
        reportOnce: true,
      },

      // ── No console.log in production code ────────────────────────
      {
        type: "regex",
        id: "preset/no-console-log",
        examples: {
          bad: [
            { file: "src/cart.ts", code: "console.log(\"cart\", cart);\n" },
          ],
          good: [
            { file: "src/cart.ts", code: "logger.debug(\"cart\", cart);\n" },
          ],
        },
        severity: "warning",
        pattern: "console\\.log\\s*\\(",
        files: "src/**/*.{ts,tsx}",
        exclude: [
          "**/*.test.{ts,tsx}",
          "**/__tests__/**",
          "**/debug/**",
        ],
        message:
          "Remove console.log before committing. Use a proper logger or remove the statement.",
        mustMatch: false,
      },

      // ── No inline styles in components (prefer StyleSheet/NativeWind) ─
      {
        type: "regex",
        id: "preset/no-inline-style-objects",
        examples: {
          bad: [
            { file: "src/Card.tsx", code: "export const Card = () => <View style={{ padding: 8 }} />;\n" },
          ],
          good: [
            { file: "src/Card.tsx", code: "export const Card = () => <View style={styles.card} />;\n" },
          ],
        },
        severity: "warning",
        pattern: "style=\\{\\{",
        files: "src/**/*.tsx",
        exclude: ["**/*.test.tsx", "**/__tests__/**"],
        message:
          "Avoid inline style objects. Use StyleSheet.create or NativeWind classes instead.",
        mustMatch: false,
      },
    ],
  },
  include: ["src/**/*", "app/**/*"],
  // node_modules, .git, /dist and /build are excluded by default; native projects live at the root
  exclude: [".expo", "/android", "/ios"],
  integrations: {
    respectEslintIgnore: true,
    useTypescriptPaths: true,
  },
};
