/**
 * Type definitions for Chaperone init command
 */

import type { PresetReference } from "../check/types.ts";

export interface TypeScriptSettings {
  strict?: boolean;
  target?: string;
}

export interface TypeScriptDetection {
  detected: boolean;
  configPath?: string;
  settings?: TypeScriptSettings;
}

export type ESLintConfigFormat = "legacy" | "flat";

export interface ESLintDetection {
  detected: boolean;
  configPath?: string;
  configFormat?: ESLintConfigFormat;
}

export interface PrettierDetection {
  detected: boolean;
  configPath?: string;
}

/** A tool found by its config file or, without one, by its package in package.json (`configPath` is then "package.json"). */
export interface ToolDetection {
  detected: boolean;
  configPath?: string;
}

export type PackageManagerName = "bun" | "pnpm" | "yarn" | "npm";

export interface PackageManagerDetection {
  name: PackageManagerName;
  lockfile: string;
}

export interface DetectionResult {
  typescript: TypeScriptDetection;
  eslint: ESLintDetection;
  typescriptEslint: ToolDetection;
  prettier: PrettierDetection;
  biome: ToolDetection;
  oxlint: ToolDetection;
  oxfmt: ToolDetection;
  packageManager: PackageManagerDetection | null;
}

export interface ProjectConfig {
  typescript: TypeScriptDetection;
  eslint: ESLintDetection;
  prettier: PrettierDetection;
  /** This one and the next three are written only when they were found */
  typescriptEslint?: ToolDetection;
  biome?: ToolDetection;
  oxlint?: ToolDetection;
  oxfmt?: ToolDetection;
  packageManager: PackageManagerDetection | null;
}

export interface ChaperoneConfig {
  /** The config format version */
  version: string;
  extends?: PresetReference[];
  project: ProjectConfig;
  rules: { custom?: { id: string; disabled: true }[] };
  include: string[];
  exclude: string[];
}

export interface InitOptions {
  yes?: boolean;
  force?: boolean;
  cwd?: string;
  dryRun?: boolean;
}
