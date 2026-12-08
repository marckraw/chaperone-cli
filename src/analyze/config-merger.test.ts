import { describe, expect, test } from "bun:test";
import type { ChaperoneConfig, CustomRule } from "../check/types";
import { mergeRules } from "./config-merger";

const HAND: CustomRule = { type: "regex", id: "hand", severity: "error", files: "src/**", pattern: "x", message: "x" };
const OLD_AI: CustomRule = { ...HAND, id: "old-ai", source: "CLAUDE.md" };
const NEW_AI: CustomRule = { ...HAND, id: "new-ai", source: "CLAUDE.md" };

describe("mergeRules (deprecated)", () => {
  const config: ChaperoneConfig = {
    version: "1.0.0",
    rules: { typescript: { enabled: true }, custom: [HAND, OLD_AI] },
    include: ["src/**/*"],
  };

  test("adds new rules after the existing ones and skips ids in use, on a copy", () => {
    const before = structuredClone(config);
    const result = mergeRules(config, [NEW_AI, { ...HAND, message: "again" }]);
    expect(result.config).toEqual({
      version: "1.0.0",
      rules: { typescript: { enabled: true }, custom: [HAND, OLD_AI, NEW_AI] },
      include: ["src/**/*"],
    });
    expect(Object.keys(result.config)).toEqual(["version", "rules", "include"]);
    expect(result.config.rules?.custom?.[0]).not.toBe(HAND);
    expect(result.added).toEqual([NEW_AI]);
    expect(result.skipped).toEqual([{ ...HAND, message: "again" }]);
    expect(config).toEqual(before);
  });

  test("with force, drops the AI rules already there", () => {
    const result = mergeRules(config, [NEW_AI], true);
    expect(result.config.rules?.custom).toEqual([HAND, NEW_AI]);
    expect(result.config.rules?.typescript).toEqual({ enabled: true });
  });

  test("a config without rules gets them", () => {
    const result = mergeRules({ version: "1.0.0" }, [NEW_AI]);
    expect(result.config).toEqual({ version: "1.0.0", rules: { custom: [NEW_AI] } });
  });
});
