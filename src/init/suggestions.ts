/**
 * Which presets fit a project, by looking at it: its package.json, its folders and its linter.
 *
 * Settings are filled in from how the project is today, so its first check passes where it can, and
 * the config shows what is allowed. Making those lists shorter is up to the project.
 */

import { posix } from "node:path";
import { z } from "zod";
import { builtInRules } from "../check/built-in-rules.ts";
import { isRuleError } from "../check/rule-error.ts";
import { runAllRules } from "../check/rules/index.ts";
import type { RuleContext } from "../check/rules/types.ts";
import { createRuleContext } from "../check/rules/utils/rule-context.ts";
import { DEFAULT_EXCLUDE, type CheckResult } from "../check/types.ts";
import { BIOME_CONFIG_FILES, ESLINT_FLAT_CONFIG_FILES, ESLINT_LEGACY_CONFIG_FILES, OXLINT_CONFIG_FILES } from "../utils/tool-configs.ts";

export interface Suggestion {
  /** "chaperone/cli" */
  preset: string;
  settings?: Record<string, string | string[]>;
  /** What in the project makes it fit */
  why: string;
  /** Rules to switch off: the project's linter has them */
  covered: { id: string; by: string }[];
  /** How many places its rules flag today */
  finds: number;
}

const dependencies = z.record(z.string(), z.unknown()).optional().catch(undefined);
const PackageSchema = z.looseObject({
  private: z.unknown().optional(),
  bin: z.union([z.string(), z.record(z.string(), z.string())]).optional().catch(undefined),
  main: z.string().optional().catch(undefined),
  module: z.string().optional().catch(undefined),
  exports: z.unknown().optional(),
  scripts: z.record(z.string(), z.unknown()).optional().catch(undefined),
  dependencies,
  devDependencies: dependencies,
  peerDependencies: dependencies,
});
type Package = z.infer<typeof PackageSchema>;

const EXTENSIONS = "{ts,mts,cts,js,mjs,cjs}";
const REACT_CODE = "**/*.{tsx,jsx}";

/** Rules a linter may have too, by the names the linters give them */
const LINTER_RULES: Record<string, string[]> = {
  "preset/single-react-component-per-file": ["no-multi-comp"],
  "preset/use-client-exports": ["only-export-components", "useComponentExportOnlyModules"],
  "preset/no-console-log": ["no-console", "noConsole"],
  "preset/no-inline-style-objects": ["no-inline-styles"],
  "preset/require-tsx-for-jsx": ["jsx-filename-extension"],
};

function readPackage(context: RuleContext): Package | null {
  try {
    const parsed = PackageSchema.safeParse(JSON.parse(context.index.read("package.json") ?? "null"));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function clean(path: string): string {
  return posix.normalize(path);
}

/** The first folder of a path, or null for a file at the root */
function topFolder(path: string): string | null {
  const [first, ...rest] = clean(path).split("/");
  return first === undefined || first === ".." || rest.length === 0 ? null : first;
}

/** Every path in `exports`, however deep its conditions go */
function pathsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(pathsIn) : [];
}

/** The file a command is built from: src/cli.ts for dist/cli.js, or the file itself when it isn't built. */
function sourceOf(bin: string, context: RuleContext): string | null {
  const path = clean(bin);
  const inside = path.split("/").slice(1).join("/").replace(/\.[^./]+$/, "");
  const built = inside === "" ? [] : context.index.glob(`{src/,}${inside}.${EXTENSIONS}`, []);
  return built.find((file) => file !== path) ?? (context.index.glob(path, []).length > 0 ? path : null);
}

function cli(pkg: Package, context: RuleContext): Omit<Suggestion, "covered" | "finds"> | null {
  const bins = typeof pkg.bin === "string" ? [pkg.bin] : Object.values(pkg.bin ?? {});
  const folders = new Set(bins.map(topFolder));
  const [dist] = folders;
  // The preset takes one folder that all commands are in
  if (dist === undefined || dist === null || folders.size > 1) return null;
  const entry = [...new Set(bins.flatMap((bin) => sourceOf(bin, context) ?? []))].sort();
  if (entry.length === 0) return null;

  const code = [...new Set(entry.map((file) => topFolder(file) ?? "."))].filter((folder) => folder !== "src");
  if (code.includes(".")) return null;
  const settings: Record<string, string | string[]> = { entry };
  if (code.length > 0) settings["files"] = `{${["src", ...code].join(",")}}/**/*.${EXTENSIONS}`;
  if (dist !== "dist") settings["dist"] = dist;
  return {
    preset: "chaperone/cli",
    settings,
    why: `package.json has a "bin", and ${entry.join(", ")} runs it`,
  };
}

function npmPackage(pkg: Package): Omit<Suggestion, "covered" | "finds"> | null {
  if (pkg.private === true) return null;
  const bins = typeof pkg.bin === "string" ? [pkg.bin] : Object.values(pkg.bin ?? {});
  const shipped = [...bins, pkg.main ?? [], pkg.module ?? [], pathsIn(pkg.exports).filter((path) => !path.endsWith("package.json"))].flat();
  const folders = new Set(shipped.map(topFolder));
  const [dist] = folders;
  if (dist === undefined || dist === null || dist === "src" || folders.size > 1) return null;
  return {
    preset: "chaperone/npm-package",
    ...(dist === "dist" ? {} : { settings: { dist } }),
    why: `package.json isn't private, and points at built files in ${dist}/`,
  };
}

function react(pkg: Package, context: RuleContext): Omit<Suggestion, "covered" | "finds">[] {
  const uses = (name: string): boolean => [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies].some((list) => list !== undefined && Object.hasOwn(list, name));
  const has = (glob: string): boolean => context.index.glob(glob, []).length > 0;
  const suggestions: Omit<Suggestion, "covered" | "finds">[] = [];

  const layers = ["shared", "entities", "features", "widgets"].filter((folder) => has(`src/${folder}/**`));
  const layered = layers.includes("features") && layers.length > 1;
  if (layered) {
    suggestions.push({
      preset: uses("react") ? "chaperone/react-layered" : "chaperone/layered-architecture",
      why: `src has the folders ${layers.join(", ")}`,
    });
  }
  if (uses("react") && has(REACT_CODE)) {
    suggestions.push({ preset: "chaperone/single-react-component-per-file", why: "the project uses React" });
  }
  if (uses("expo") || uses("react-native")) {
    suggestions.push({ preset: "chaperone/react-native-expo", why: `the project uses ${uses("expo") ? "Expo" : "React Native"}` });
  }
  if (uses("react") && context.index.glob(REACT_CODE, []).some((file) => /^\s*["']use client["']/.test(context.index.read(file) ?? ""))) {
    suggestions.push({ preset: "chaperone/react-server-components", why: 'some files start with "use client"' });
  }
  if (!layered && has("**/*.pure.ts")) suggestions.push({ preset: "chaperone/pure-functions", why: "there are *.pure.ts files" });
  if (!layered && has("**/*.presentational.tsx")) {
    suggestions.push({ preset: "chaperone/presentational-components", why: "there are *.presentational.tsx files" });
  }
  return suggestions;
}

/** The text of the linter configs at the root, by file name */
function linterConfigs(context: RuleContext): [file: string, text: string][] {
  return [...ESLINT_FLAT_CONFIG_FILES, ...ESLINT_LEGACY_CONFIG_FILES, ...OXLINT_CONFIG_FILES, ...BIOME_CONFIG_FILES].flatMap((file): [string, string][] => {
    const text = context.index.read(file);
    return text === null ? [] : [[file, text]];
  });
}

/** The linter config that switches one of these rules on by name, or undefined. */
function linterWith(names: readonly string[], configs: readonly [string, string][]): string | undefined {
  const on = new RegExp(`(?:^|[\\s"'/,{])(?:${names.join("|")})["']?\\s*:\\s*(?!\\s*\\[?\\s*["']?(?:off|allow|0)\\b)`, "m");
  return configs.find(([, text]) => on.test(text))?.[0];
}

/** Every preset that fits, with its settings, and what it finds in the project today. */
export async function suggestPresets(cwd: string): Promise<Suggestion[]> {
  const context = createRuleContext(cwd, DEFAULT_EXCLUDE, {});
  const pkg = readPackage(context);
  if (pkg === null) return [];
  const configs = linterConfigs(context);
  const find = async (preset: string, settings: Suggestion["settings"], without: readonly string[] = []): Promise<CheckResult[]> => {
    const custom = builtInRules(preset, settings).filter((rule) => !without.includes(rule.id));
    const { results } = await runAllRules({ version: "1.0.0", rules: { custom } }, { cwd, include: [], exclude: [...DEFAULT_EXCLUDE], context });
    return results.filter((result) => !isRuleError(result));
  };

  const suggestions: Suggestion[] = [];
  for (const fits of [cli(pkg, context), npmPackage(pkg), ...react(pkg, context)]) {
    if (fits === null) continue;
    const ids = builtInRules(fits.preset, fits.settings).map((rule) => rule.id);
    const covered = ids.flatMap((id) => {
      const by = linterWith(LINTER_RULES[id] ?? [], LINTER_RULES[id] ? configs : []);
      return by === undefined ? [] : [{ id, by }];
    });
    if (covered.length === ids.length) continue;
    const without = covered.map((one) => one.id);

    let settings = fits.settings;
    if (fits.preset === "chaperone/cli") {
      const found = await find(fits.preset, settings);
      const filesOf = (id: string): string[] => [...new Set(found.filter((one) => one.rule.endsWith(id)).map((one) => one.file))].sort();
      const today = { printsIn: filesOf("preset/prints-in-entry"), exitsIn: filesOf("preset/exits-in-entry"), readsEnvIn: filesOf("preset/env-where-listed") };
      settings = { ...settings, ...Object.fromEntries(Object.entries(today).filter(([, files]) => files.length > 0)) };
    }
    suggestions.push({ ...fits, ...(settings && { settings }), covered, finds: (await find(fits.preset, settings, without)).length });
  }
  return suggestions;
}
