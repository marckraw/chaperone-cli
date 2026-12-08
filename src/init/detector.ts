/**
 * Tool detection logic for Chaperone init
 */

import { fileExists, readJsonFile, readJsoncFile, findFirstExisting, joinPath } from "../utils/fs";
import { isRecord } from "../utils/record";
import {
  ESLINT_FLAT_CONFIG_FILES,
  ESLINT_LEGACY_CONFIG_FILES,
  PRETTIER_CONFIG_FILES,
  TYPESCRIPT_CONFIG_FILES,
} from "../utils/tool-configs";
import type {
  DetectionResult,
  TypeScriptDetection,
  TypeScriptSettings,
  ESLintDetection,
  PrettierDetection,
  PackageManagerDetection,
  PackageManagerName,
} from "./types";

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

/**
 * Detect TypeScript configuration
 */
export function detectTypeScript(cwd: string): TypeScriptDetection {
  const configPath = findFirstExisting(cwd, TYPESCRIPT_CONFIGS);

  if (!configPath) {
    return { detected: false };
  }

  const fullPath = joinPath(cwd, configPath);
  // tsconfig.json allows comments and trailing commas
  const tsconfig = readJsoncFile(fullPath);
  const compilerOptions = isRecord(tsconfig) ? tsconfig["compilerOptions"] : undefined;

  const settings: TypeScriptSettings = {};

  if (isRecord(compilerOptions)) {
    const { strict, target } = compilerOptions;
    if (typeof strict === "boolean") {
      settings.strict = strict;
    }
    if (typeof target === "string" && target !== "") {
      settings.target = target;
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
    const packageJson = readJsonFile(packageJsonPath);
    if (isRecord(packageJson) && packageJson["eslintConfig"]) {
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
    const packageJson = readJsonFile(packageJsonPath);
    if (isRecord(packageJson) && packageJson["prettier"]) {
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
