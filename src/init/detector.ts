/**
 * Tool detection logic for Chaperone init
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type * as TypeScript from "typescript";
import { fileExists, readJsonFile, findFirstExisting, joinPath } from "../utils/fs.ts";
import {
  ESLINT_FLAT_CONFIG_FILES,
  ESLINT_LEGACY_CONFIG_FILES,
  PRETTIER_CONFIG_FILES,
  TYPESCRIPT_CONFIG_FILES,
} from "../utils/tool-configs.ts";
import type {
  DetectionResult,
  TypeScriptDetection,
  TypeScriptSettings,
  ESLintDetection,
  PrettierDetection,
  PackageManagerDetection,
  PackageManagerName,
} from "./types.ts";

// Config file names are shared with the check runners so detection and checking agree
const TYPESCRIPT_CONFIGS = [...TYPESCRIPT_CONFIG_FILES];
const ESLINT_LEGACY_CONFIGS = [...ESLINT_LEGACY_CONFIG_FILES];
const ESLINT_FLAT_CONFIGS = [...ESLINT_FLAT_CONFIG_FILES];
const PRETTIER_CONFIGS = [...PRETTIER_CONFIG_FILES];

// Package manager lockfiles (in priority order)
const PACKAGE_MANAGER_LOCKFILES: Array<{ lockfile: string; name: PackageManagerName }> = [
  { lockfile: "bun.lockb", name: "bun" },
  { lockfile: "bun.lock", name: "bun" },
  { lockfile: "pnpm-lock.yaml", name: "pnpm" },
  { lockfile: "yarn.lock", name: "yarn" },
  { lockfile: "package-lock.json", name: "npm" },
];

interface TSConfig {
  compilerOptions?: {
    strict?: boolean;
    target?: string;
  };
}

interface PackageJson {
  eslintConfig?: Record<string, unknown>;
  prettier?: Record<string, unknown>;
}

/**
 * Read tsconfig.json as readJsonFile reads JSON (null when it is missing or cannot be parsed). Text
 * that is not strict JSON is read as tsc reads it, with comments and trailing commas.
 */
function readTsconfig(path: string): TSConfig | null {
  try {
    if (!fileExists(path)) {
      return null;
    }
    const text = readFileSync(path, "utf-8");
    try {
      // SAFETY: compatibility: kept as in 1.x, which read it with readJsonFile<TSConfig>; the input
      // is not validated here.
      return JSON.parse(text) as TSConfig;
    } catch {
      return parseAsTsc(path, text);
    }
  } catch {
    return null;
  }
}

/** tsconfig.json text read with tsc's own parser; null when tsc reports an error in it. */
function parseAsTsc(path: string, text: string): TSConfig | null {
  // Loaded only here: typescript is large, and strict JSON needs none of it.
  // Bun (the compiled binary) has `require` in ES modules, and its bundler only bundles a plain
  // `require("typescript")`; Node has no `require` here. Until the binaries stop (MAR-6005), both.
  const ts: typeof TypeScript =
    typeof require === "function" ? require("typescript") : createRequire(import.meta.url)("typescript");
  const { config, error } = ts.parseConfigFileTextToJson(path, text);
  if (error) return null;
  // SAFETY: compatibility: kept as in 1.x, which read the file as a TSConfig without checks; the
  // input is not validated here.
  return config as TSConfig;
}

/**
 * Detect TypeScript configuration
 */
export function detectTypeScript(cwd: string): TypeScriptDetection {
  const configPath = findFirstExisting(cwd, TYPESCRIPT_CONFIGS);

  if (!configPath) {
    return { detected: false };
  }

  const fullPath = joinPath(cwd, configPath);
  const tsconfig = readTsconfig(fullPath);

  const settings: TypeScriptSettings = {};

  if (tsconfig?.compilerOptions) {
    if (typeof tsconfig.compilerOptions.strict === "boolean") {
      settings.strict = tsconfig.compilerOptions.strict;
    }
    if (tsconfig.compilerOptions.target) {
      settings.target = tsconfig.compilerOptions.target;
    }
  }

  return {
    detected: true,
    configPath,
    settings: Object.keys(settings).length > 0 ? settings : undefined,
  };
}

/**
 * Detect ESLint configuration
 */
export function detectESLint(cwd: string): ESLintDetection {
  // Check flat config first (v9+)
  const flatConfig = findFirstExisting(cwd, ESLINT_FLAT_CONFIGS);
  if (flatConfig) {
    return {
      detected: true,
      configPath: flatConfig,
      configFormat: "flat",
    };
  }

  // Check legacy config
  const legacyConfig = findFirstExisting(cwd, ESLINT_LEGACY_CONFIGS);
  if (legacyConfig) {
    return {
      detected: true,
      configPath: legacyConfig,
      configFormat: "legacy",
    };
  }

  // Check package.json eslintConfig key
  const packageJsonPath = joinPath(cwd, "package.json");
  if (fileExists(packageJsonPath)) {
    const packageJson = readJsonFile<PackageJson>(packageJsonPath);
    if (packageJson?.eslintConfig) {
      return {
        detected: true,
        configPath: "package.json",
        configFormat: "legacy",
      };
    }
  }

  return { detected: false };
}

/**
 * Detect Prettier configuration
 */
export function detectPrettier(cwd: string): PrettierDetection {
  const configPath = findFirstExisting(cwd, PRETTIER_CONFIGS);

  if (configPath) {
    return {
      detected: true,
      configPath,
    };
  }

  // Check package.json prettier key
  const packageJsonPath = joinPath(cwd, "package.json");
  if (fileExists(packageJsonPath)) {
    const packageJson = readJsonFile<PackageJson>(packageJsonPath);
    if (packageJson?.prettier) {
      return {
        detected: true,
        configPath: "package.json",
      };
    }
  }

  return { detected: false };
}

/**
 * Detect package manager from lockfile
 */
export function detectPackageManager(cwd: string): PackageManagerDetection | null {
  for (const { lockfile, name } of PACKAGE_MANAGER_LOCKFILES) {
    const fullPath = joinPath(cwd, lockfile);
    if (fileExists(fullPath)) {
      return { name, lockfile };
    }
  }

  return null;
}

/**
 * Detect all project tools
 */
export function detectProjectTools(cwd: string): DetectionResult {
  return {
    typescript: detectTypeScript(cwd),
    eslint: detectESLint(cwd),
    prettier: detectPrettier(cwd),
    packageManager: detectPackageManager(cwd),
  };
}
