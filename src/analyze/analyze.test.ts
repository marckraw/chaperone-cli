import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError } from "../check/config-loader.ts";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { analyze } from "./index.ts";
import { mergeRulesIntoRawConfig } from "./config-merger.ts";
import { customRuleSchema } from "./schemas.ts";
import type { ExtractionResponse } from "./types.ts";

afterEach(cleanupProjects);

const NEW_RULE = {
  type: "regex",
  id: "no-console-log",
  severity: "error",
  files: "src/**/*.ts",
  pattern: "console\\.log\\(",
  message: "No console.log",
  source: "CLAUDE.md",
  originalText: "Do not use console.log",
};

function extractor(rules: unknown[]) {
  return async (): Promise<ExtractionResponse> => ({ rules, summary: "test", skipped: [] });
}

const readConfig = (cwd: string) => readFileSync(join(cwd, ".chaperone.json"), "utf-8");

describe("analyze", () => {
  test("patches only the user's own file: extends is kept and presets are not inlined", async () => {
    const original = {
      version: "1.0.0",
      extends: ["chaperone/pure-functions"],
      exclude: ["generated"],
      rules: { custom: [{ id: "mine", type: "package-fields", severity: "warning", requiredFields: ["name"] }] },
    };
    const cwd = makeProject({
      ".chaperone.json": JSON.stringify(original, null, 2),
      "CLAUDE.md": "Do not use console.log.\n",
    });

    const result = await analyze({ cwd, extract: extractor([NEW_RULE]) });

    assert.strictEqual(result.written, true);
    const written = JSON.parse(readConfig(cwd));
    assert.deepStrictEqual(written.extends, ["chaperone/pure-functions"]);
    assert.deepStrictEqual(written.exclude, ["generated"]);
    assert.deepStrictEqual(written.rules.custom.map((rule: { id: string }) => rule.id), ["mine", "no-console-log"]);
  });

  test("writes nothing when the existing config does not load", async () => {
    const broken = JSON.stringify({ rules: { custom: [{ id: "old", type: "relationship", severity: "error" }] } });
    const cwd = makeProject({ ".chaperone.json": broken, "CLAUDE.md": "Do not use console.log.\n" });

    await assert.rejects(analyze({ cwd, extract: extractor([NEW_RULE]) }), ConfigError);
    assert.strictEqual(readConfig(cwd), broken);
  });

  test("writes nothing when the config is not valid JSON", async () => {
    const cwd = makeProject({ ".chaperone.json": "{ nope", "CLAUDE.md": "x\n" });
    await assert.rejects(analyze({ cwd, extract: extractor([NEW_RULE]) }), ConfigError);
    assert.strictEqual(readConfig(cwd), "{ nope");
  });

  test("rejects extracted rules that fail the config schema", async () => {
    const cwd = makeProject({ ".chaperone.json": JSON.stringify({ version: "1.0.0" }), "CLAUDE.md": "x\n" });
    const invalid = { ...NEW_RULE, id: "broken", files: undefined };

    const result = await analyze({ cwd, extract: extractor([invalid]) });

    assert.strictEqual(result.written, false);
    assert.deepStrictEqual(result.addedRules, []);
    assert.ok(result.skippedInstructions[0]!.reason.includes('missing required field "files"'));
    assert.deepStrictEqual(JSON.parse(readConfig(cwd)), { version: "1.0.0" });
  });

  test("does not reuse ids of preset rules", async () => {
    const cwd = makeProject({
      ".chaperone.json": JSON.stringify({ extends: ["chaperone/pure-functions"] }),
      "CLAUDE.md": "x\n",
    });
    const result = await analyze({
      cwd,
      extract: extractor([{ ...NEW_RULE, id: "preset/pure-no-api-imports" }]),
    });
    assert.deepStrictEqual(result.addedRules, []);
    assert.ok(result.skippedRules[0]!.reason.includes("used by an extended preset"));
  });

  test("--dry-run writes nothing", async () => {
    const cwd = makeProject({ ".chaperone.json": JSON.stringify({ version: "1.0.0" }), "CLAUDE.md": "x\n" });
    const result = await analyze({ cwd, dryRun: true, extract: extractor([NEW_RULE]) });
    assert.strictEqual(result.addedRules.length, 1);
    assert.strictEqual(result.written, false);
    assert.deepStrictEqual(JSON.parse(readConfig(cwd)), { version: "1.0.0" });
  });

  test("creates a minimal config when none exists", async () => {
    const cwd = makeProject({ "CLAUDE.md": "x\n" });
    await analyze({ cwd, extract: extractor([NEW_RULE]) });
    assert.strictEqual(existsSync(join(cwd, ".chaperone.json")), true);
    assert.deepStrictEqual(JSON.parse(readConfig(cwd)), { version: "1.0.0", rules: { custom: [NEW_RULE] } });
  });
});

describe("mergeRulesIntoRawConfig", () => {
  test("force replaces AI-generated rules and keeps hand-written ones", () => {
    const raw = {
      extends: ["chaperone/pure-functions"],
      rules: {
        custom: [
          { id: "manual", type: "command", severity: "error", command: "true" },
          { id: "old-ai", type: "regex", severity: "error", files: "a", pattern: "b", message: "c", source: "CLAUDE.md" },
        ],
      },
    };
    const { config, added } = mergeRulesIntoRawConfig(raw, [NEW_RULE as never], { force: true });
    assert.strictEqual(added.length, 1);
    assert.deepStrictEqual((config["rules"] as { custom: Array<{ id: string }> }).custom.map((rule) => rule.id), [
      "manual",
      "no-console-log",
    ]);
    assert.deepStrictEqual(config["extends"], ["chaperone/pure-functions"]);
  });
});

describe("analyze schema", () => {
  test("is restricted to the rule types analyze supports", () => {
    assert.strictEqual(customRuleSchema.safeParse(NEW_RULE).success, true);
    assert.strictEqual(customRuleSchema.safeParse({ type: "import-boundary", id: "x", severity: "error", layers: {} }).success, false);
  });
});
