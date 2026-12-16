import assert from "node:assert/strict";
import { describe, test } from "node:test";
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
    assert.deepStrictEqual(result.config, {
      version: "1.0.0",
      rules: { typescript: { enabled: true }, custom: [HAND, OLD_AI, NEW_AI] },
      include: ["src/**/*"],
    });
    assert.deepStrictEqual(Object.keys(result.config), ["version", "rules", "include"]);
    assert.notStrictEqual(result.config.rules?.custom?.[0], HAND);
    assert.deepStrictEqual(result.added, [NEW_AI]);
    assert.deepStrictEqual(result.skipped, [{ ...HAND, message: "again" }]);
    assert.deepStrictEqual(config, before);
  });

  test("with force, drops the AI rules already there", () => {
    const result = mergeRules(config, [NEW_AI], true);
    assert.deepStrictEqual(result.config.rules?.custom, [HAND, NEW_AI]);
    assert.deepStrictEqual(result.config.rules?.typescript, { enabled: true });
  });

  test("a config without rules gets them", () => {
    const result = mergeRules({ version: "1.0.0" }, [NEW_AI]);
    assert.deepStrictEqual(result.config, { version: "1.0.0", rules: { custom: [NEW_AI] } });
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
    assert.deepStrictEqual(result.config.rules?.custom?.map((rule) => rule.id), ["foo"]);
  });

  for (const [_, custom] of [
    ["an object", '{ "a": 1 }'],
    ["a string", '"ab"'],
  ]) {
    test(`treats rules.custom that is ${_} as empty`, () => {
      const result = mergeRules(JSON.parse(`{ "version": "1.0.0", "rules": { "custom": ${custom} } }`), [NEW_AI]);
      assert.deepStrictEqual(result.config, { version: "1.0.0", rules: { custom: [NEW_AI] } });
      assert.deepStrictEqual(result.added, [NEW_AI]);
    });
  }

  test("a config that refers to itself refers to the returned copy", () => {
    const selfReferring: ChaperoneConfig & { self?: unknown } = { version: "1.0.0", rules: { custom: [HAND] } };
    selfReferring.self = selfReferring;
    const result: { config: ChaperoneConfig & { self?: unknown } } = mergeRules(selfReferring, [NEW_AI]);
    assert.strictEqual(result.config.self, result.config);
    assert.notStrictEqual(result.config, selfReferring);
  });
});
