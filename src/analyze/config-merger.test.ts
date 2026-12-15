import { describe, expect, test } from "bun:test";
import type { ChaperoneConfig, CustomRule } from "../check/types.ts";
import { mergeRules } from "./config-merger.ts";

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

  test("reads the config once", () => {
    const FOO: CustomRule = { ...HAND, id: "foo" };
    let reads = 0;
    const changing = {
      version: "1.0.0",
      // Each read returns one more rule
      get rules() {
        reads++;
        return { custom: Array.from({ length: reads }, () => FOO) };
      },
    };
    const result = mergeRules(changing, []);
    expect(result.config.rules?.custom?.map((rule) => rule.id)).toEqual(["foo"]);
  });

  test.each([
    ["an object", '{ "a": 1 }'],
    ["a string", '"ab"'],
  ])("treats rules.custom that is %s as empty", (_, custom) => {
    const result = mergeRules(JSON.parse(`{ "version": "1.0.0", "rules": { "custom": ${custom} } }`), [NEW_AI]);
    expect(result.config).toEqual({ version: "1.0.0", rules: { custom: [NEW_AI] } });
    expect(result.added).toEqual([NEW_AI]);
  });

  test("a config that refers to itself refers to the returned copy", () => {
    const selfReferring: ChaperoneConfig & { self?: unknown } = { version: "1.0.0", rules: { custom: [HAND] } };
    selfReferring.self = selfReferring;
    const result: { config: ChaperoneConfig & { self?: unknown } } = mergeRules(selfReferring, [NEW_AI]);
    expect(result.config.self).toBe(result.config);
    expect(result.config).not.toBe(selfReferring);
  });
});
