/**
 * Whether a module is the script Node was started with: `import.meta.main` for every Node 24
 * (`import.meta.main` itself arrived in 24.2, and is undefined before it).
 */

import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** `moduleUrl` is the caller's `import.meta.url`. Node resolves symlinks for the main module, so does this. */
export function isMain(moduleUrl: string, entry: string | undefined = process.argv[1]): boolean {
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === moduleUrl;
  } catch {
    return false;
  }
}
