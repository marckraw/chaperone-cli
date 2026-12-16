import { existsSync, readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { CONFIG_FILENAME, displayPath, resolveConfigPath, type LauncherArgs } from "./argv.ts";
import { homeRelativePath, resolveMachineConfigPath } from "./paths.ts";
import { normalizeVersion, readPin, type PinState } from "./pin.ts";

export interface ProjectPin {
  configPath: string;
  configLabel: string;
  exists: boolean;
  pin: PinState;
}

/** Read the pin from the config the command uses. The config loader reports read and parse errors. */
export function readProjectPin(args: LauncherArgs, cwd: string): ProjectPin {
  const configPath = resolveConfigPath(args, cwd);
  const configLabel = args.config || args.cwd ? displayPath(configPath, cwd) : CONFIG_FILENAME;
  const exists = existsSync(configPath);
  let pin: PinState = { kind: "none" };
  if (exists) {
    try {
      pin = readPin(JSON.parse(readFileSync(configPath, "utf8")));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      pin = { kind: "invalid", message: `cannot read the config: ${message}` };
    }
  }
  return { configPath, configLabel, exists, pin };
}

const DEFAULT_ENV = "CHAPERONE_DEFAULT_VERSION";

/** Look for a legacy default only to explain why it no longer selects a version. */
export function retiredDefaultNote(version: string): string | null {
  const env = process.env;
  const fromEnv = normalizeVersion(env[DEFAULT_ENV] ?? "");
  const reason = "npm installations choose the Chaperone version.";
  if (fromEnv && fromEnv !== version) {
    return `${DEFAULT_ENV} specifies ${fromEnv} and is no longer read: ${reason}`;
  }

  const home = homedir();
  const platform = process.platform;
  const path = resolveMachineConfigPath({ env, home, platform });
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  if (typeof config !== "object" || config === null || !("defaultVersion" in config)) return null;
  const fromFile = typeof config.defaultVersion === "string" ? normalizeVersion(config.defaultVersion) : null;
  if (!fromFile || fromFile === version) return null;

  return `defaultVersion in ${homeRelativePath(path, home, platform)} specifies ${fromFile} and is no longer read: ${reason}`;
}

export function logLine(message: string): void {
  writeSync(2, message.split("\n").map((line) => `chaperone: ${line}\n`).join(""));
}
