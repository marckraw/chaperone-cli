import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

export interface LocalInstall {
  root: string;
  version: string;
  bin: string | null;
}

/** Find the nearest npm install, including an install hoisted above a workspace or linked into it. */
export function findLocalInstall(start: string): LocalInstall | null {
  let directory = start;
  while (true) {
    const root = join(directory, "node_modules", "chaperone-cli");
    const manifest = join(root, "package.json");
    let text: string | undefined;
    try {
      text = readFileSync(manifest, "utf8");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))) {
        throw error;
      }
    }
    if (text !== undefined) return readLocalInstall(realpathSync(root), text, manifest);

    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function readLocalInstall(root: string, text: string, manifest: string): LocalInstall {
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    throw new Error(`invalid JSON in ${manifest}`);
  }
  if (typeof pkg !== "object" || pkg === null || !("version" in pkg) || typeof pkg.version !== "string" || !pkg.version) {
    throw new Error(`missing version in ${manifest}`);
  }

  const bin = "bin" in pkg ? pkg.bin : null;
  const entry = typeof bin === "object" && bin !== null && "chaperone" in bin ? bin.chaperone : null;
  return { root, version: pkg.version, bin: typeof entry === "string" && entry ? join(root, entry) : null };
}
