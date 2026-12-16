import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
    if (hasInstallEntry(root)) return readLocalInstall(root);

    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function hasInstallEntry(root: string): boolean {
  try {
    lstatSync(root);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return false;
    throw error;
  }
}

function readLocalInstall(root: string): LocalInstall {
  const manifest = join(root, "package.json");
  let text: string;
  try {
    text = readFileSync(manifest, "utf8");
  } catch (error) {
    throw new Error(`cannot read ${manifest}: ${error instanceof Error ? error.message : String(error)}`);
  }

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
  return { root: realpathSync(root), version: pkg.version, bin: typeof entry === "string" && entry ? entry : null };
}

/** Resolve the bin before spawning, including links inside the package. */
export function resolveLocalBin({ root, bin }: LocalInstall): string {
  if (!bin) throw new Error(`missing bin.chaperone in ${join(root, "package.json")}`);

  const entry = resolve(root, bin);
  let file: string;
  try {
    file = realpathSync(entry);
  } catch (error) {
    throw new Error(`cannot resolve bin.chaperone at ${entry}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const fromRoot = relative(root, file);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error(`bin.chaperone at ${entry} resolves outside the package root ${root}`);
  }
  if (!statSync(file).isFile()) throw new Error(`bin.chaperone at ${entry} is not a file`);
  return file;
}
