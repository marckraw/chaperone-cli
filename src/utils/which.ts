/**
 * Finding a command on the PATH, as a shell does (and as `Bun.which` did before Chaperone ran on
 * Node).
 */

import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";

export interface WhichOptions {
  /** The PATH to search (default: this process's) */
  path?: string;
  /** Where a name with a slash is resolved from (default: this process's working directory) */
  cwd?: string;
  /** The platform's rules (default: this process's) */
  platform?: NodeJS.Platform;
  /** Windows: the extensions that make a file runnable (default: PATHEXT, else .COM;.EXE;.BAT;.CMD) */
  pathExt?: string;
}

/**
 * The absolute path of the file `name` runs, or null when there is none. A name with a slash
 * (`./bin/tool`, `/bin/sh`) is checked as it is, resolved from `cwd`; a bare name is looked up on
 * every directory of the PATH in order. Only a runnable file counts: a directory, or outside Windows
 * a file without the execute bit, does not. On Windows the PATHEXT extensions are tried too.
 */
export function which(name: string, options: WhichOptions = {}): string | null {
  if (name === "") return null;
  const platform = options.platform ?? process.platform;
  const cwd = options.cwd ?? process.cwd();
  const windows = platform === "win32";
  const extensions = windows ? ["", ...windowsExtensions(options.pathExt ?? process.env["PATHEXT"])] : [""];

  if (name.includes("/") || (windows && name.includes("\\"))) {
    const base = isAbsolute(name) ? name : resolve(cwd, name);
    return firstRunnable(extensions.map((extension) => base + extension), windows);
  }

  const path = options.path ?? process.env["PATH"] ?? (windows ? process.env["Path"] : undefined) ?? "";
  for (const directory of path.split(windows ? ";" : delimiter)) {
    if (directory === "") continue;
    const found = firstRunnable(extensions.map((extension) => join(directory, name + extension)), windows);
    if (found) return found;
  }
  return null;
}

function windowsExtensions(pathExt: string | undefined): string[] {
  return (pathExt || ".COM;.EXE;.BAT;.CMD").split(";").filter((extension) => extension !== "");
}

function firstRunnable(candidates: readonly string[], windows: boolean): string | null {
  for (const candidate of candidates) {
    try {
      if (!statSync(candidate).isFile()) continue;
      if (!windows) accessSync(candidate, constants.X_OK);
      return resolve(candidate);
    } catch {
      // Missing, or not runnable: try the next one.
    }
  }
  return null;
}
