/**
 * Reading the machine default from the environment and the machine config file. HOME and
 * XDG_CONFIG_HOME are temporary directories passed in: the real ones are never read.
 */

import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../testing/assert.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import { machineConfigFile, readMachineDefault } from "./context.ts";

afterEach(cleanupProjects);

const SKIP_POSIX = process.platform === "win32";

/** A home directory whose ~/.config/chaperone/config.json sets `version`. */
function homeWithDefault(version: string): string {
  return makeProject({ ".config/chaperone/config.json": JSON.stringify({ defaultVersion: version }) });
}

describe("readMachineDefault", () => {
  test("reads ~/.config/chaperone/config.json, shown as ~/...", { skip: SKIP_POSIX }, () => {
    assert.deepStrictEqual(readMachineDefault({}, homeWithDefault("0.7.1")), {
      kind: "set",
      version: "0.7.1",
      origin: { kind: "file", label: "~/.config/chaperone/config.json" },
    });
  });

  test("CHAPERONE_DEFAULT_VERSION wins over the file; an empty one does not count", () => {
    const home = homeWithDefault("0.7.1");
    assert.deepStrictEqual(readMachineDefault({ CHAPERONE_DEFAULT_VERSION: "0.8.0" }, home), {
      kind: "set",
      version: "0.8.0",
      origin: { kind: "env" },
    });
    assertMatchObject(readMachineDefault({ CHAPERONE_DEFAULT_VERSION: "" }, home), { kind: "set", version: "0.7.1" });
    // An invalid variable is invalid, whatever the file says: it never falls back to the file
    assertMatchObject(readMachineDefault({ CHAPERONE_DEFAULT_VERSION: "latest" }, home), { kind: "invalid", origin: { kind: "env" } });
  });

  test("an absolute XDG_CONFIG_HOME holds the file instead", () => {
    const xdg = makeProject({ "chaperone/config.json": JSON.stringify({ defaultVersion: "0.8.0" }) });
    const home = homeWithDefault("0.7.1");
    assertMatchObject(readMachineDefault({ XDG_CONFIG_HOME: xdg }, home), { kind: "set", version: "0.8.0" });
    assert.strictEqual(machineConfigFile({ XDG_CONFIG_HOME: xdg }, home).path, join(xdg, "chaperone", "config.json"));
  });

  test("no file: no default", () => {
    assert.deepStrictEqual(readMachineDefault({}, makeProject()), { kind: "none" });
  });

  test("a file that cannot be read is invalid, never 'no default'", { skip: SKIP_POSIX }, () => {
    const home = makeProject();
    mkdirSync(join(home, ".config", "chaperone", "config.json"), { recursive: true });
    const result = readMachineDefault({}, home);
    assertMatchObject(result, { kind: "invalid", origin: { kind: "file", label: "~/.config/chaperone/config.json" } });
    assert.ok(String((result.kind === "invalid" && result.message)).startsWith("the file cannot be read ("));
  });
});
