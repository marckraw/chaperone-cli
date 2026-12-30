/**
 * layers: which part of the project may import which, and which folders are used only through
 * their entry file.
 *
 * Every import that resolves to a project file is checked: relative imports, directory imports
 * (index files), `.js` specifiers for `.ts` sources, and tsconfig `paths`/`baseUrl` aliases such as
 * `@/features/x`. Packages are ignored.
 */

import { basename, posix } from "node:path";
import type { FileIndex } from "../../utils/file-index.ts";
import { compileGlob, normalizeGlob } from "../../utils/glob.ts";
import type { CheckResult, Layer, LayersRule } from "../types.ts";
import type { RuleResult, RuleRunnerOptions } from "./types.ts";
import { createUnresolvedAliasTracker, getRuleContext } from "./utils/rule-context.ts";

export const DEFAULT_ENTRY = "index.ts";

/** Who can reach into a module: any file with imports, in a layer or not. */
const ALL_CODE = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";

interface Module {
  root: string;
  entry: string;
  layer: string;
}

/**
 * The folders a `modules` glob names: "src/features/*" gives ["src/features/auth", ...]. The module
 * of a file is its shortest parent folder that matches, so a glob with two stars keeps modules apart.
 */
function moduleRoots(modules: string, index: FileIndex, ignore: readonly string[]): string[] {
  const pattern = normalizeGlob(modules).replace(/\/+$/, "");
  const isModuleRoot = compileGlob(pattern);
  const roots = new Set<string>();
  for (const file of index.glob(`${pattern}/**`, ignore)) {
    const folders = file.split("/").slice(0, -1);
    const root = folders.map((_, position) => folders.slice(0, position + 1).join("/")).find((folder) => isModuleRoot(folder));
    if (root !== undefined) roots.add(root);
  }
  return [...roots].sort();
}

/** The globs for a layer's files: `files`, or else everything in its modules. */
export function layerFiles(layer: Layer): string {
  return layer.files ?? `${normalizeGlob(layer.modules ?? "").replace(/\/+$/, "")}/**`;
}

/** File name without its extension(s): "index.ts" → "index", "types.d.ts" → "types" */
function stem(path: string): string {
  return basename(path).replace(/(\.d)?\.[^.]+$/, "");
}

/** Whether a file is the module's entry, which may have any extension (index.ts, index.tsx, ...). */
function isEntry(file: string, module: Module): boolean {
  return posix.dirname(file) === module.root && stem(file) === stem(module.entry);
}

export async function runLayersRule(rule: LayersRule, options: RuleRunnerOptions): Promise<RuleResult> {
  const context = getRuleContext(options);
  const { index } = context;
  const exclude = rule.exclude ?? [];
  const layers = Object.entries(rule.layers);
  const results: CheckResult[] = [];
  const notices: string[] = [];

  // When globs overlap, the layer listed last wins
  const layerOf = new Map<string, string>();
  const empty: string[] = [];
  const filled: string[] = [];
  const modules: Module[] = [];
  for (const [name, layer] of layers) {
    if (layer.modules !== undefined) {
      const roots = moduleRoots(layer.modules, index, exclude);
      if (roots.length === 0) notices.push(`"modules" of layer "${name}" (${layer.modules}) matched no folders`);
      modules.push(...roots.map((root) => ({ root, entry: layer.entry ?? DEFAULT_ENTRY, layer: name })));
    }
    const files = index.glob(layerFiles(layer), exclude);
    (files.length === 0 ? empty : filled).push(name);
    for (const file of files) layerOf.set(file, name);
  }

  // Said once: a layer that is only its modules has its own notice above
  const unexplained = empty.filter((name) => rule.layers[name]?.files !== undefined);
  if (unexplained.length > 0 && filled.length > 0) {
    notices.push(`layers with no matching files: ${unexplained.map((name) => `${name} (${rule.layers[name]?.files})`).join(", ")}`);
  }
  const assigned = new Set(layerOf.values());
  const shadowed = filled.filter((name) => !assigned.has(name));
  if (shadowed.length > 0) {
    notices.push(`layers whose files all match a later layer (the layer listed last wins): ${shadowed.join(", ")}`);
  }

  // The most specific module a file is in (longest matching ancestor directory)
  const moduleByRoot = new Map<string, Module>();
  for (const mod of modules) {
    if (!moduleByRoot.has(mod.root)) moduleByRoot.set(mod.root, mod);
  }
  const moduleByDir = new Map<string, Module | null>();
  const moduleOfDir = (dir: string): Module | null => {
    const cached = moduleByDir.get(dir);
    if (cached !== undefined) return cached;
    const direct = moduleByRoot.get(dir);
    if (direct !== undefined) {
      moduleByDir.set(dir, direct);
      return direct;
    }
    const slash = dir.lastIndexOf("/");
    const parent = slash === -1 ? null : moduleOfDir(dir.slice(0, slash));
    moduleByDir.set(dir, parent);
    return parent;
  };
  const moduleOf = (file: string): Module | undefined => {
    if (moduleByRoot.size === 0) return undefined;
    const slash = file.lastIndexOf("/");
    return slash === -1 ? undefined : (moduleOfDir(file.slice(0, slash)) ?? undefined);
  };

  const limits = layers.some(([name, layer]) => layer.mayUse !== undefined && assigned.has(name));
  if (!limits && modules.length === 0) return { ruleId: rule.id, results, filesChecked: 0, notices };

  const hasModules = layers.some(([, layer]) => layer.modules !== undefined);
  const importers = rule.files === undefined && !hasModules ? [...layerOf.keys()] : index.glob(rule.files ?? ALL_CODE, exclude);

  const unresolvedAliases = createUnresolvedAliasTracker();
  const inScope = context.inScope(importers);
  await context.readImports(inScope);
  for (const file of inScope) {
    const from = layerOf.get(file);
    const mayUse = from === undefined ? undefined : rule.layers[from]?.mayUse;
    const ownModule = moduleOf(file);

    for (const entry of context.imports(file)) {
      if (rule.includeTypeImports === false && entry.isTypeImport) continue;
      if (rule.includeDynamicImports === false && entry.isDynamic) continue;

      const target = context.resolveImport(entry.source, file);
      if (!target) {
        unresolvedAliases.record(entry.source);
        continue;
      }
      const report = (message: string, suggestion: string, expectedValue: string, actualValue: string): void => {
        results.push({
          file,
          line: entry.line,
          rule: `layers/${rule.id}`,
          message: rule.message || message,
          severity: rule.severity,
          source: "custom",
          suggestion,
          context: { matchedText: entry.source, expectedValue, actualValue },
        });
      };

      const to = layerOf.get(target);
      const allowed = (mayUse ?? []).join(", ");
      if (mayUse !== undefined && to !== undefined && to !== from && !mayUse.includes(to)) {
        report(
          `Layer "${from}" may not use layer "${to}". It may use: ${allowed || "none"}`,
          `Move what "${from}" needs from ${target} into ${allowed ? `a layer it may use (${allowed})` : `"${from}" itself`}, or have the caller pass it in`,
          `Import from: ${allowed || "self only"}`,
          `Imports ${target} (layer "${to}")`
        );
        continue; // One mistake: where in that layer it points doesn't matter
      }

      const module = moduleOf(target);
      if (module === undefined || module === ownModule) continue;
      // `mayUse` lists all a module may use, so its neighbours only when the layer names itself
      if (mayUse !== undefined && from !== undefined && module.layer === from && ownModule?.layer === from && !mayUse.includes(from)) {
        report(
          `"${ownModule.root}" may not use "${module.root}": modules of layer "${from}" stay apart`,
          allowed
            ? `Move what both need into a layer "${from}" may use (${allowed}), or have the caller pass it in`
            : "Have the code that uses both modules pass it in",
          `Import from: ${allowed || "self only"}`,
          `Imports ${target}`
        );
        continue;
      }
      if (!isEntry(target, module)) {
        report(
          `Import "${module.root}" through its ${module.entry}, not a file inside it`,
          `Import it from ${module.root}/${module.entry}. If it isn't exported there, export it first`,
          `Import via ${module.root}/${module.entry}`,
          `Imports ${target}`
        );
      }
    }
  }

  const aliasNotice = unresolvedAliases.notice();
  if (aliasNotice) notices.push(aliasNotice);

  return { ruleId: rule.id, results, filesChecked: importers.length, notices };
}

export function isLayersRule(rule: unknown): rule is LayersRule {
  return typeof rule === "object" && rule !== null && "type" in rule && rule.type === "layers";
}
