/** Resolve the legacy machine config location for the retirement notice. Pure. */
import { posix, win32 } from "node:path";

export interface ConfigLocationInput {
  env: Readonly<Record<string, string | undefined>>;
  platform: string;
  home: string;
}

/**
 * The legacy machine config file, which held `"defaultVersion"`:
 * 1. `$XDG_CONFIG_HOME/chaperone/config.json`, when XDG_CONFIG_HOME is an absolute path (any
 *    platform);
 * 2. Windows: `%APPDATA%\chaperone\config.json`;
 * 3. macOS and Linux: `~/.config/chaperone/config.json`.
 */
export function resolveMachineConfigPath({ env, platform, home }: ConfigLocationInput): string {
  const path = platform === "win32" ? win32 : posix;
  const xdg = env["XDG_CONFIG_HOME"];
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, "chaperone", "config.json");

  if (platform === "win32") {
    const appData = env["APPDATA"] || path.join(home, "AppData", "Roaming");
    return path.join(appData, "chaperone", "config.json");
  }
  return path.join(home, ".config", "chaperone", "config.json");
}

/** A path for messages: `~/.config/...` for a path inside the home directory (outside Windows). */
export function homeRelativePath(path: string, home: string, platform: string): string {
  if (platform === "win32" || home === "" || home === "/") return path;
  const prefix = home.endsWith("/") ? home : `${home}/`;
  return path.startsWith(prefix) ? `~/${path.slice(prefix.length)}` : path;
}
