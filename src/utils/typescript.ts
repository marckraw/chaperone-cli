/**
 * The TypeScript compiler API, from the checked project. TypeScript is an optional peer dependency
 * of chaperone-cli: the project's own copy is used, and only a few things need it (the
 * `reserved-names` and `registered-in-map` rules, and `init` reading a tsconfig.json that is not
 * strict JSON).
 */

import { createRequire } from "node:module";
import { join } from "node:path";
import type * as TypeScript from "typescript";

export type TypeScriptApi = typeof TypeScript;

/** The peer range in package.json; keep the two in step. */
export const SUPPORTED_TYPESCRIPT_RANGE = "^5.0.0 || ^6.0.0";
/**
 * The majors whose compiler API Chaperone's calls exist in: 5.0 added the `bundler` module
 * resolution it reads code with, and TypeScript 7 (the native port) has no such JavaScript API.
 */
const SUPPORTED_MAJORS = [5, 6];
const NEEDED = "Chaperone reads code with its compiler API and needs TypeScript 5 or 6 in the project (npm i -D typescript@6)";

/** Why a loaded `typescript` module cannot serve Chaperone's compiler-API reads; null when it can. */
export function typeScriptProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("version" in value) || typeof value.version !== "string") {
    return "a typescript package without a version";
  }
  const major = Number(/^(\d+)\./.exec(value.version)?.[1]);
  if (Number.isNaN(major)) return `TypeScript "${value.version}", a version Chaperone cannot read`;
  if (!SUPPORTED_MAJORS.includes(major)) {
    return major >= 7
      ? `TypeScript ${value.version}, which has no JavaScript compiler API`
      : `TypeScript ${value.version}, which is older than 5.0`;
  }
  if (!("createProgram" in value) || typeof value.createProgram !== "function") {
    return `TypeScript ${value.version}, whose compiler API is missing`;
  }
  return null;
}

function isUsable(value: unknown): value is TypeScriptApi {
  return typeScriptProblem(value) === null;
}

/** TypeScript cannot be loaded: not installed, or not a version Chaperone can use. */
export class TypeScriptUnavailableError extends Error {}

function isModuleNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND";
}

/**
 * The first usable `typescript` that resolves from one of `locations` (files or file URLs, as
 * createRequire takes them), in order. Throws a TypeScriptUnavailableError naming what was found
 * when none is usable.
 */
export function loadTypeScript(locations: readonly string[]): TypeScriptApi {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const location of locations) {
    const require = createRequire(location);
    let path: string;
    try {
      path = require.resolve("typescript");
    } catch (error) {
      if (isModuleNotFound(error)) continue;
      throw error;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    const value: unknown = require(path);
    if (isUsable(value)) return value;
    found.push(`${typeScriptProblem(value)} (${path})`);
  }
  throw new TypeScriptUnavailableError(
    found.length === 0 ? `TypeScript is not installed; ${NEEDED}` : `found ${found.join(" and ")}; ${NEEDED}`
  );
}

/**
 * TypeScript as the project at `cwd` resolves it, else as Chaperone's own install resolves its peer
 * (a global Chaperone run in a project uses the project's TypeScript).
 */
export function projectTypeScript(cwd: string): TypeScriptApi {
  return loadTypeScript([join(cwd, "package.json"), import.meta.url]);
}
