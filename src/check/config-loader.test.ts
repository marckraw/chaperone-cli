import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { VALID_RULES } from "../testing/rule-fixtures.ts";
import { ConfigError, getEffectivePatterns, loadConfigWithDiagnostics } from "./config-loader.ts";

afterEach(cleanupProjects);

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function loadError(cwd: string, configPath?: string): ConfigError {
  try {
    loadConfigWithDiagnostics(cwd, configPath);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("expected a ConfigError");
}

function ruleIds(cwd: string): string[] {
  return (loadConfigWithDiagnostics(cwd).config.rules?.custom ?? []).map((rule) => rule.id);
}

describe("loadConfigWithDiagnostics", () => {
  test("falls back to defaults with a warning when there is no config", () => {
    const cwd = makeProject();
    const loaded = loadConfigWithDiagnostics(cwd);
    assert.strictEqual(loaded.configPath, null);
    assert.deepStrictEqual(loaded.config.rules?.custom, []);
    assert.ok(loaded.diagnostics[0]!.message.includes("no .chaperone.json found"));
  });

  test("fails when an explicit config path does not exist", () => {
    const cwd = makeProject();
    assert.ok(loadError(cwd, "missing.json").message.includes("config file not found"));
  });

  test("fails on invalid JSON", () => {
    const cwd = makeProject({ ".chaperone.json": "{ nope" });
    assert.ok(loadError(cwd).diagnostics[0]!.message.includes("invalid JSON"));
  });

  test("collects every error instead of stopping at the first", () => {
    const cwd = makeProject({
      ".chaperone.json": json({
        rules: {
          custom: [
            { ...VALID_RULES["only-in"], id: "a", severity: "eror" },
            { ...VALID_RULES["only-in"], id: "b", type: "relationship" },
            { ...VALID_RULES["only-in"], id: "c", files: undefined },
          ],
        },
      }),
    });
    const error = loadError(cwd);
    const errors = error.diagnostics.filter((diagnostic) => diagnostic.level === "error");
    assert.deepStrictEqual(errors.map((diagnostic) => diagnostic.ruleId), ["a", "b", "c"]);
    assert.ok(error.message.includes("3 errors"));
  });

  test("removes disabled rules even without extends", () => {
    const cwd = makeProject({
      ".chaperone.json": json({
        rules: { custom: [VALID_RULES["only-in"], { ...VALID_RULES["package-fields"], disabled: true }] },
      }),
    });
    const loaded = loadConfigWithDiagnostics(cwd);
    assert.deepStrictEqual(loaded.config.rules?.custom?.map((rule) => rule.id), ["no-console"]);
    assert.deepStrictEqual(loaded.disabledRules, [{ id: "pkg", source: ".chaperone.json" }]);
  });

  test("a disabled stub switches off a preset rule", () => {
    const cwd = makeProject({
      ".chaperone.json": json({
        extends: ["chaperone/pure-functions"],
        rules: { custom: [{ id: "preset/pure-no-api-imports", disabled: true }] },
      }),
    });
    const loaded = loadConfigWithDiagnostics(cwd);
    assert.ok(!loaded.config.rules?.custom?.map((rule) => rule.id).includes("preset/pure-no-api-imports"));
    assert.ok(loaded.config.rules?.custom?.map((rule) => rule.id).includes("preset/pure-files-need-tests"));
    assert.deepStrictEqual(loaded.diagnostics, []);
  });

  test("warns when a disabled stub matches no inherited rule", () => {
    const cwd = makeProject({
      ".chaperone.json": json({
        extends: ["chaperone/pure-functions"],
        rules: { custom: [{ id: "preset/pure-no-api-import", disabled: true }] },
      }),
    });
    const [warning] = loadConfigWithDiagnostics(cwd).diagnostics;
    assert.ok(warning!.message.includes("nothing was switched off"));
  });

  test("user rules override preset rules with the same id", () => {
    const cwd = makeProject({
      ".chaperone.json": json({
        extends: ["chaperone/pure-functions"],
        rules: {
          custom: [{ ...VALID_RULES["only-in"], id: "preset/pure-no-api-imports", severity: "warning" }],
        },
      }),
    });
    const rule = loadConfigWithDiagnostics(cwd).config.rules?.custom?.find(
      (entry) => entry.id === "preset/pure-no-api-imports"
    );
    assert.strictEqual(rule?.severity, "warning");
  });

  test("explains that a partial override replaces the whole inherited rule", () => {
    const cwd = makeProject({
      ".chaperone.json": json({
        extends: ["chaperone/pure-functions"],
        rules: { custom: [{ id: "preset/pure-no-api-imports", severity: "warning" }] },
      }),
    });
    const messages = loadError(cwd).diagnostics.map((diagnostic) => diagnostic.message);
    assert.strictEqual(messages.some((message) => message.includes("Overrides replace the whole rule")), true);
  });

  test("validates rules coming from local presets and names the preset file", () => {
    const cwd = makeProject({
      ".chaperone.json": json({ extends: ["./presets/team.json"] }),
      "presets/team.json": json({
        rules: { custom: [{ id: "old", type: "relationship", severity: "error" }] },
      }),
    });
    const [error] = loadError(cwd).diagnostics;
    assert.strictEqual(error!.source, "presets/team.json");
    assert.strictEqual(error!.ruleId, "old");
  });

  test("resolves nested extends relative to the preset that declares them", () => {
    const cwd = makeProject({
      ".chaperone.json": json({ extends: ["./presets/a.json"] }),
      "presets/a.json": json({ extends: ["./b.json"], rules: { custom: [{ ...VALID_RULES["only-in"], id: "from-a" }] } }),
      "presets/b.json": json({ rules: { custom: [{ ...VALID_RULES["only-in"], id: "from-b" }] } }),
    });
    assert.deepStrictEqual(ruleIds(cwd), ["from-b", "from-a"]);
  });

  test("detects circular extends", () => {
    const cwd = makeProject({
      ".chaperone.json": json({ extends: ["./a.json"] }),
      "a.json": json({ extends: ["./b.json"] }),
      "b.json": json({ extends: ["./a.json"] }),
    });
    assert.ok(loadError(cwd).message.includes("circular preset dependency"));
  });

  test("rejects unknown built-in presets and lists the available ones", () => {
    const cwd = makeProject({ ".chaperone.json": json({ extends: ["chaperone/nope"] }) });
    const message = loadError(cwd).message;
    assert.ok(message.includes('unknown built-in preset "chaperone/nope"'));
    assert.ok(message.includes("chaperone/react-layered"));
  });

  test("accepts extends as a single string", () => {
    const cwd = makeProject({ ".chaperone.json": json({ extends: "chaperone/package-essentials" }) });
    assert.deepStrictEqual(ruleIds(cwd), ["preset/required-scripts"]);
  });

  test("accumulates excludes from presets and the user config", () => {
    const cwd = makeProject({
      ".chaperone.json": json({ extends: ["./base.json"], exclude: ["generated"] }),
      "base.json": json({ exclude: ["vendor"] }),
    });
    const { config } = loadConfigWithDiagnostics(cwd);
    assert.deepStrictEqual(config.exclude, ["vendor", "generated"]);
    assert.deepStrictEqual(getEffectivePatterns(config).exclude, [
      "node_modules",
      ".git",
      "/dist",
      "/build",
      "vendor",
      "generated",
    ]);
  });

  test("reports unknown top-level fields as warnings", () => {
    const cwd = makeProject({ ".chaperone.json": json({ excludes: ["dist"] }) });
    const [warning] = loadConfigWithDiagnostics(cwd).diagnostics;
    assert.strictEqual(warning!.level, "warning");
    assert.ok(warning!.message.includes('did you mean "exclude"'));
  });
});

describe("loadConfigWithDiagnostics: shared presets", () => {
  test("a preset reached through two extends paths is applied once, keeping overrides", () => {
    const shared = { rules: { custom: [{ ...VALID_RULES["only-in"], id: "shared-rule", severity: "warning" }] } };
    const cwd = makeProject({
      ".chaperone.json": JSON.stringify({ extends: ["./b.json", "./c.json"] }),
      "b.json": JSON.stringify({
        extends: ["./d.json"],
        rules: { custom: [{ ...VALID_RULES["only-in"], id: "shared-rule", severity: "error" }] },
      }),
      "c.json": JSON.stringify({ extends: ["./d.json"] }),
      "d.json": JSON.stringify(shared),
    });
    const rule = loadConfigWithDiagnostics(cwd).config.rules?.custom?.find((entry) => entry.id === "shared-rule");
    assert.strictEqual(rule?.severity, "error");
  });
});

describe("loadConfigWithDiagnostics: chaperoneVersion", () => {
  test("a pin in the project's config loads without diagnostics", () => {
    const cwd = makeProject({ ".chaperone.json": json({ chaperoneVersion: "0.10.0", version: "1.0.0" }) });
    assert.deepStrictEqual(loadConfigWithDiagnostics(cwd).diagnostics, []);
  });

  test("a legacy pin in a preset is an error with npm migration advice", () => {
    const cwd = makeProject({
      ".chaperone.json": json({ version: "1.0.0", extends: ["./team.json"] }),
      "team.json": json({ chaperoneVersion: "0.10.0" }),
    });
    const error = loadError(cwd);
    assert.deepStrictEqual(error.diagnostics, [
      {
        level: "error",
        source: "team.json",
        path: "chaperoneVersion",
        message: '"chaperoneVersion" is a legacy field. Remove it from the preset and set the version of the chaperone-cli devDependency (package.json or your workspace catalog).',
      },
    ]);
  });
});

