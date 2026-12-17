/** Where the running chaperone-cli was installed, read from the path of its package. Pure. */

/** A package-manager cache (npx and the dlx commands) or a global install. */
export type InstallOrigin = "npx" | "pnpm dlx" | "yarn dlx" | "global";

/**
 * Where the package at `packageRoot` (a real path, links resolved) comes from, judged by the folders
 * above its first `node_modules`:
 * - npx: npm's cache, `<npm cache>/_npx/<hash>/node_modules/...`;
 * - pnpm dlx: pnpm's cache, `<pnpm cache>/dlx/<hash>/<stamp>/node_modules/...`, or, before pnpm 9,
 *   `<tmp>/dlx-<pid>/node_modules/...`;
 * - yarn dlx: `<tmp>/xfs-<id>/dlx-<pid>/node_modules/...` (the node-modules linker);
 * - global: npm's prefix, `<prefix>/lib/node_modules` (`<prefix>\node_modules` on Windows, the prefix
 *   being `...\npm` or `...\nodejs`), nvm-windows' `nvm\v<version>\node_modules`, and the `global`
 *   folders of pnpm (`global/<n>/node_modules`), yarn 1 and bun (`global/node_modules`).
 *
 * Null for anything else: a source checkout, or another project's node_modules.
 */
export function installOrigin(packageRoot: string): InstallOrigin | null {
  const segments = packageRoot.split(/[\\/]+/);
  const first = segments.indexOf("node_modules");
  if (first <= 0) return null;
  const above = segments.slice(0, first);

  if (above.includes("_npx")) return "npx";
  if (above.includes("dlx")) return "pnpm dlx";
  const temp = above.findIndex((segment) => /^dlx-\d+$/.test(segment));
  if (temp !== -1) return above[temp - 1]?.startsWith("xfs-") ? "yarn dlx" : "pnpm dlx";

  const parent = above.at(-1)?.toLowerCase();
  const grandparent = above.at(-2)?.toLowerCase();
  if (parent === "lib" || parent === "npm" || parent === "nodejs" || parent === "global") return "global";
  if (parent && /^v?\d+$/.test(parent) && grandparent === "global") return "global";
  if (parent && /^v\d+\.\d+\.\d+$/.test(parent) && grandparent === "nvm") return "global";
  return null;
}
