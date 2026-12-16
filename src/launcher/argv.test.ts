import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assertMatchObject } from "../testing/assert.ts";
import { launcherCommand, resolveConfigPath, scanArgs } from "./argv.ts";

describe("scanArgs", () => {
  test("finds --cwd and --config in both spellings", () => {
    assert.deepStrictEqual(scanArgs(["check", "--cwd", "pkg", "-c", "ci.json"]), {
      command: "check",
      cwd: "pkg",
      config: "ci.json",
      jsonOutput: false,
    });
    assertMatchObject(scanArgs(["analyze", "--cwd=pkg", "--config=ci.json"]), { cwd: "pkg", config: "ci.json" });
  });

  test("knows when check prints JSON", () => {
    assert.strictEqual(scanArgs(["check", "--format", "json"]).jsonOutput, true);
    assert.strictEqual(scanArgs(["check", "-f", "json"]).jsonOutput, true);
    assert.strictEqual(scanArgs(["check", "--format=json"]).jsonOutput, true);
    assert.strictEqual(scanArgs(["check", "--format", "ai"]).jsonOutput, false);
    assert.strictEqual(scanArgs(["analyze", "--format", "json"]).jsonOutput, false);
  });

  test("does not take the command itself or other values for options", () => {
    assert.deepStrictEqual(scanArgs(["--cwd"]), { command: "--cwd", jsonOutput: false });
    assert.deepStrictEqual(scanArgs(["check", "--since", "main"]), { command: "check", jsonOutput: false });
  });

  test("reads each command's own options: -f is --force in init, not --format", () => {
    assert.deepStrictEqual(scanArgs(["init", "-f", "--cwd", "packages/a"]), { command: "init", cwd: "packages/a", jsonOutput: false });
    assert.deepStrictEqual(scanArgs(["init", "--force", "--cwd=packages/a"]), { command: "init", cwd: "packages/a", jsonOutput: false });
    assert.deepStrictEqual(scanArgs(["analyze", "--api-key", "test-key", "--cwd", "pkg"]), {
      command: "analyze",
      cwd: "pkg",
      jsonOutput: false,
    });
    assert.deepStrictEqual(scanArgs(["analyze", "-v", "--config", "ci.json"]), { command: "analyze", config: "ci.json", jsonOutput: false });
  });

  test("never takes a value that starts with -, as the commands' parser does", () => {
    assert.deepStrictEqual(scanArgs(["check", "--since", "--cwd", "pkg"]), { command: "check", cwd: "pkg", jsonOutput: false });
    assert.deepStrictEqual(scanArgs(["check", "--format", "--cwd", "pkg"]), { command: "check", cwd: "pkg", jsonOutput: false });
    assert.deepStrictEqual(scanArgs(["check", "-c", "--cwd", "pkg"]), { command: "check", cwd: "pkg", jsonOutput: false });
    assert.deepStrictEqual(scanArgs(["check", "--cwd", "-"]), { command: "check", cwd: "-", jsonOutput: false });
  });
});

describe("resolveConfigPath", () => {
  test("reads the config the way check does", () => {
    assert.strictEqual(resolveConfigPath(scanArgs(["check"]), "/repo"), "/repo/.chaperone.json");
    assert.strictEqual(resolveConfigPath(scanArgs(["check", "--cwd", "packages/a"]), "/repo"), "/repo/packages/a/.chaperone.json");
    assert.strictEqual(resolveConfigPath(scanArgs(["check", "--cwd", "packages/a", "-c", "ci.json"]), "/repo"), "/repo/packages/a/ci.json");
    assert.strictEqual(resolveConfigPath(scanArgs(["check", "--config", "/etc/c.json"]), "/repo"), "/etc/c.json");
  });
});

describe("launcherCommand", () => {
  test("the launcher answers version, pin and cache itself", () => {
    assert.deepStrictEqual(["version", "--version", "-v", "pin", "cache"].map(launcherCommand), [
      "version",
      "version",
      "version",
      "pin",
      "cache",
    ]);
    assert.deepStrictEqual(["check", "help", "--help", "init", "analyze", undefined].map(launcherCommand), [
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});
