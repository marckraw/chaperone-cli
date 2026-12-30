/**
 * Glob matching and file walking for Chaperone.
 *
 * All paths are POSIX paths relative to the project root (no leading "./").
 *
 * Match patterns (rule `files`, `allowedIn`, layer globs, ...) use the glob syntax Chaperone has
 * always had (Bun.Glob's, which src/utils/glob-conformance.test.ts pins down):
 * `*`, `**`, `?`, `[abc]` and nested `{a,b}` braces. A trailing `**` matches everything
 * below a directory, `**` segments match zero or more directories, `*` also matches
 * dotfiles, and characters such as `+`, `(` and `)` are literal. A pattern that is equal
 * to the path also matches, so literal paths like `src/app/[id]/page.tsx` work unescaped.
 *
 * Exclude patterns follow .gitignore conventions (see {@link compileExcludes}).
 */

import { readdirSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";

export type PathMatcher = (path: string) => boolean;

const GLOB_META = /[*?[\]{}!\\]/;
const matcherCache = new Map<string, PathMatcher>();

/**
 * Normalize a user-supplied pattern: trim and drop leading "./" segments.
 */
export function normalizeGlob(pattern: string): string {
  let normalized = pattern.trim();
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

/**
 * Whether a pattern contains glob syntax (as opposed to a literal path).
 */
export function hasGlobSyntax(pattern: string): boolean {
  return GLOB_META.test(pattern);
}

/**
 * Compile a glob pattern into a cached matcher function.
 */
export function compileGlob(pattern: string): PathMatcher {
  const normalized = normalizeGlob(pattern);
  const cached = matcherCache.get(normalized);
  if (cached) {
    return cached;
  }

  let matcher: PathMatcher;
  if (!hasGlobSyntax(normalized)) {
    matcher = (path) => path === normalized;
  } else {
    const regex = picomatch.makeRe(toPicomatchPattern(normalized), PICOMATCH_OPTIONS);
    const rawPrefix = staticPrefix(normalized);
    const prefix = rawPrefix.endsWith("/") ? rawPrefix.slice(0, -1) : rawPrefix;
    matcher =
      prefix !== ""
        ? (path) => path === normalized || (path.startsWith(prefix) && regex.test(path))
        : (path) => path === normalized || regex.test(path);
  }
  matcherCache.set(normalized, matcher);
  return matcher;
}

const PICOMATCH_OPTIONS: picomatch.PicomatchOptions = { dot: true, posix: true };

/**
 * A pattern in Chaperone's glob syntax, written for picomatch. Parentheses are literal in Chaperone
 * (Next.js route groups such as `src/app/(group)/**`), but picomatch reads them as a group, so they
 * are escaped outside `[...]`.
 */
export function toPicomatchPattern(pattern: string): string {
  let result = "";
  let inClass = false;
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]!;
    if (character === "\\") {
      result += character + (pattern[index + 1] ?? "");
      index++;
      continue;
    }
    if (inClass) {
      if (character === "]") inClass = false;
    } else if (character === "[") {
      inClass = true;
    } else if (character === "(" || character === ")") {
      result += "\\";
    }
    result += character;
  }
  return result;
}

/**
 * Match a single relative file path against a glob pattern.
 */
export function matchGlob(filePath: string, pattern: string): boolean {
  return compileGlob(pattern)(normalizeGlob(filePath));
}

/**
 * The literal directory prefix of a pattern: every leading segment without glob syntax.
 * Returns "" when the first segment already contains glob syntax.
 *
 * Examples: "src/**\/*.ts" → "src/", "apps/*\/src" → "apps/", "a/b.ts" → "a/b.ts".
 */
export function staticPrefix(pattern: string): string {
  const normalized = normalizeGlob(pattern);
  const segments = normalized.split("/");
  const literal: string[] = [];

  for (const segment of segments) {
    if (hasGlobSyntax(segment)) {
      return literal.length > 0 ? `${literal.join("/")}/` : "";
    }
    literal.push(segment);
  }

  return literal.join("/");
}

/** Every pattern a pattern with `{a,b}` stands for, nested ones too: "x.{ts,tsx}" is "x.ts" and "x.tsx". */
export function expandBraces(pattern: string): string[] {
  let depth = 0;
  let open = -1;
  let commas: number[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "\\") {
      index++;
    } else if (character === "{") {
      if (depth++ === 0) {
        open = index;
        commas = [];
      }
    } else if (character === "," && depth === 1) {
      commas.push(index);
    } else if (character === "}" && depth > 0 && --depth === 0 && commas.length > 0) {
      const edges = [open, ...commas, index];
      return edges.slice(1).flatMap((end, position) => {
        const option = pattern.slice((edges[position] ?? 0) + 1, end);
        return expandBraces(pattern.slice(0, open) + option + pattern.slice(index + 1));
      });
    }
  }
  return [pattern];
}

/**
 * The files a pattern names one by one, as in "package.json" or "tsconfig.{base,node}.json". None
 * when it has any other glob syntax: then it's a search, and finding nothing is fine.
 */
export function exactPaths(pattern: string): string[] {
  const paths = expandBraces(normalizeGlob(pattern));
  return paths.some(hasGlobSyntax) ? [] : paths;
}

/**
 * What `*` stands for in a file's name: "cart" in src/cart.pure.ts, for the pattern
 * "src/**\/*.pure.ts". Null when the last part of the pattern doesn't have exactly one `*`.
 */
export function fileNamePart(pattern: string): ((path: string) => string) | null {
  const parts = expandBraces(normalizeGlob(pattern)).map((one) => (one.split("/").at(-1) ?? "").split("*"));
  if (parts.some((part) => part.length !== 2 || part.some(hasGlobSyntax))) return null;
  return (path) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const names = parts
      .filter(([before = "", after = ""]) => name.length >= before.length + after.length && name.startsWith(before) && name.endsWith(after))
      .map(([before = "", after = ""]) => name.slice(before.length, name.length - after.length));
    // With "*.{ts,test.ts}", the option that says most about the name
    return names.reduce((shortest, one) => (one.length < shortest.length ? one : shortest), name);
  };
}

/**
 * Report syntax problems in a glob pattern (unbalanced braces or brackets, empty pattern).
 * Returns null when the pattern looks valid.
 */
export function checkGlobSyntax(pattern: string): string | null {
  if (normalizeGlob(pattern) === "") {
    return "pattern is empty";
  }

  let braces = 0;
  let inClass = false;

  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "\\") {
      index++;
      continue;
    }
    if (inClass) {
      if (character === "]") {
        inClass = false;
      }
      continue;
    }
    if (character === "[") {
      inClass = true;
    } else if (character === "{") {
      braces++;
    } else if (character === "}") {
      braces--;
      if (braces < 0) {
        return "has an unmatched '}'";
      }
    }
  }

  if (inClass) {
    return "has an unclosed '['";
  }
  if (braces !== 0) {
    return "has an unclosed '{'";
  }
  return null;
}

export interface CompiledExcludePattern {
  source: string;
  negated: boolean;
  /** Anchored patterns match root-relative paths; unanchored ones match a single path segment. */
  anchored: boolean;
  /** Literal prefix without trailing slash for anchored patterns, used to skip non-matching paths cheaply. */
  prefix: string;
  match: PathMatcher;
  /** For anchored patterns ending in "/**": matches the directory itself so it can be pruned. */
  matchDirectory: PathMatcher | null;
}

export interface ExcludeMatcher {
  readonly patterns: readonly string[];
  /** True when the path, or any of its ancestor directories, is excluded. */
  excludes(path: string): boolean;
}

/**
 * Compile exclude patterns with .gitignore semantics:
 *
 * - A pattern without a slash (e.g. `dist`, `*.log`) matches a file or directory name at any depth.
 * - A pattern with a slash (e.g. `src/generated`, `apps/*\/out`) is anchored to the project root.
 *   A leading `/` anchors a slash-less pattern (`/dist` only matches the top-level `dist`).
 * - An excluded directory excludes everything below it; a trailing `/` or `/**` is optional.
 * - For each file or directory the last matching pattern wins, so `!pattern` re-includes what an
 *   earlier pattern excluded. As in .gitignore, nothing below an excluded directory can be
 *   re-included: re-include the directory itself (`!src/build`) instead.
 */
export function compileExcludes(patterns: readonly string[]): ExcludeMatcher & {
  /** Internal: used by the walker */
  readonly compiled: readonly CompiledExcludePattern[];
} {
  const compiled: CompiledExcludePattern[] = [];

  for (const raw of patterns) {
    let pattern = raw.trim();
    if (pattern === "" || pattern.startsWith("#")) {
      continue;
    }

    let negated = false;
    if (pattern.startsWith("!")) {
      negated = true;
      pattern = pattern.slice(1);
    }

    let anchored = false;
    if (pattern.startsWith("/")) {
      anchored = true;
      pattern = pattern.replace(/^\/+/, "");
    }
    if (pattern.startsWith("./")) {
      anchored = true;
      pattern = normalizeGlob(pattern);
    }
    pattern = pattern.replace(/\/+$/, "");
    if (pattern === "") {
      continue;
    }
    if (pattern.includes("/")) {
      anchored = true;
    }

    let matchDirectory: PathMatcher | null = null;
    if (anchored && pattern.endsWith("/**")) {
      const directoryPattern = pattern.slice(0, -3);
      matchDirectory = directoryPattern === "" ? null : compileGlob(directoryPattern);
    }

    const rawPrefix = anchored ? staticPrefix(pattern) : "";
    const prefix = rawPrefix.endsWith("/") ? rawPrefix.slice(0, -1) : rawPrefix;
    compiled.push({ source: raw, negated, anchored, prefix, match: compileGlob(pattern), matchDirectory });
  }

  const hasNegated = compiled.some((pattern) => pattern.negated);
  const dirExcludedCache = new Map<string, boolean>();
  const isDirExcluded = (dirPath: string): boolean => {
    const cached = dirExcludedCache.get(dirPath);
    if (cached !== undefined) return cached;
    const slash = dirPath.lastIndexOf("/");
    let result = false;
    if (slash !== -1 && isDirExcluded(dirPath.slice(0, slash))) {
      result = true;
    } else {
      const name = slash === -1 ? dirPath : dirPath.slice(slash + 1);
      result = isExcludedEntry(compiled, dirPath, name, true, hasNegated);
    }
    dirExcludedCache.set(dirPath, result);
    return result;
  };

  const excludes = (path: string): boolean => {
    if (compiled.length === 0) return false;
    const normalized =
      path.startsWith("./") || path.charCodeAt(0) <= 32 || path.charCodeAt(path.length - 1) <= 32
        ? normalizeGlob(path)
        : path;
    if (normalized === "") {
      return false;
    }
    const slash = normalized.lastIndexOf("/");
    if (slash !== -1 && isDirExcluded(normalized.slice(0, slash))) {
      return true;
    }
    const name = slash === -1 ? normalized : normalized.slice(slash + 1);
    return isExcludedEntry(compiled, normalized, name, false, hasNegated);
  };

  return { patterns: [...patterns], compiled, excludes };
}

function patternMatchesEntry(
  pattern: CompiledExcludePattern,
  relativePath: string,
  name: string,
  isDirectory: boolean
): boolean {
  if (!pattern.anchored) {
    return pattern.match(name);
  }
  if (pattern.prefix !== "" && !relativePath.startsWith(pattern.prefix)) {
    return false;
  }
  if (pattern.match(relativePath)) {
    return true;
  }
  return isDirectory && pattern.matchDirectory !== null && pattern.matchDirectory(relativePath);
}

/**
 * Whether one entry is excluded by the patterns that match it (the last match wins).
 * Ancestors are checked separately: an excluded directory excludes everything below it.
 */
function isExcludedEntry(
  patterns: readonly CompiledExcludePattern[],
  relativePath: string,
  name: string,
  isDirectory: boolean,
  hasNegated = true
): boolean {
  if (!hasNegated) {
    for (let index = 0; index < patterns.length; index++) {
      if (patternMatchesEntry(patterns[index]!, relativePath, name, isDirectory)) return true;
    }
    return false;
  }
  let excluded = false;
  for (let index = 0; index < patterns.length; index++) {
    const pattern = patterns[index]!;
    if (patternMatchesEntry(pattern, relativePath, name, isDirectory)) {
      excluded = !pattern.negated;
    }
  }
  return excluded;
}

export interface WalkOptions {
  /** Exclude patterns (see {@link compileExcludes}) */
  exclude?: readonly string[];
  /** Relative directory to start from (default: the root) */
  base?: string;
  /** Directory reader, injectable for tests */
  readDirectory?: (absolutePath: string) => Dirent[];
  /** Called for every directory that exists but cannot be read (e.g. permission denied) */
  onUnreadable?: (relativePath: string, error: unknown) => void;
}

const defaultReadDirectory = (absolutePath: string): Dirent[] =>
  readdirSync(absolutePath, { withFileTypes: true });

/**
 * Walk `root` once and return every file path (relative, POSIX, sorted),
 * pruning excluded directories so they are never read.
 *
 * Symlinked files are included; symlinked directories are not followed.
 */
export function walkFiles(root: string, options: WalkOptions = {}): string[] {
  const { exclude = [], base = "", readDirectory = defaultReadDirectory, onUnreadable } = options;
  const matcher = compileExcludes(exclude);
  const { compiled } = matcher;
  const hasNegated = compiled.some((pattern) => pattern.negated);
  const files: string[] = [];

  if (base && matcher.excludes(base)) {
    return [];
  }

  const stack: Array<{ absolute: string; relative: string }> = [
    { absolute: base ? join(root, base) : root, relative: base },
  ];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = readDirectory(frame.absolute);
    } catch (error) {
      // A missing base directory simply has no files; anything else is reported
      // SAFETY: compatibility: kept as in 1.x; the input is not validated here. `code` is read from
      // whatever readDirectory threw; `?.` covers null and undefined, and a value without `code`
      // gives undefined, which is reported as unreadable.
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT" || frame.relative !== base) {
        onUnreadable?.(frame.relative, error);
      }
      continue;
    }

    for (const entry of entries) {
      const name = entry.name;
      const relativePath = frame.relative ? `${frame.relative}/${name}` : name;
      let isDirectory = entry.isDirectory();
      let isFile = entry.isFile();

      if (entry.isSymbolicLink()) {
        try {
          isFile = statSync(join(frame.absolute, name)).isFile();
        } catch {
          isFile = false;
        }
        isDirectory = false;
      }

      if (!isDirectory && !isFile) {
        continue;
      }
      if (isExcludedEntry(compiled, relativePath, name, isDirectory, hasNegated)) {
        continue;
      }

      if (isDirectory) {
        stack.push({ absolute: join(frame.absolute, name), relative: relativePath });
      } else {
        files.push(relativePath);
      }
    }
  }

  return files.sort();
}

export interface GlobOptions {
  cwd?: string;
  ignore?: string[];
  absolute?: boolean;
}

/**
 * Find files matching a glob pattern under `cwd`, honouring `ignore` (exclude semantics).
 * Walks only the pattern's literal base directory.
 */
export function globSync(pattern: string, options: GlobOptions = {}): string[] {
  const { cwd = process.cwd(), ignore = [], absolute = false } = options;
  const normalized = normalizeGlob(pattern);
  const prefix = staticPrefix(normalized);
  const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/")) : "";
  const matcher = compileGlob(normalized);

  const matches = walkFiles(cwd, { exclude: ignore, base }).filter((file) => matcher(file));
  return absolute ? matches.map((file) => join(cwd, file)) : matches;
}

/**
 * Get all files in a directory recursively, honouring exclude patterns.
 */
export function getAllFiles(dir: string, ignore: string[] = []): string[] {
  return walkFiles(dir, { exclude: ignore });
}

/**
 * The files under `cwd` that match `pattern`, as `Bun.Glob#scanSync({ cwd, onlyFiles: true })`
 * listed them: nothing in or below a dotfile or dot directory (even where the pattern names it),
 * symlinked directories not followed, and a leading "./" in the pattern kept on every path.
 */
export function scanFiles(pattern: string, cwd: string): string[] {
  const normalized = normalizeGlob(pattern);
  const prefix = staticPrefix(normalized);
  const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/")) : "";
  const matches = compileGlob(normalized);
  const lead = pattern.trim().startsWith("./") ? "./" : "";
  return walkFiles(cwd, { base })
    .filter((file) => matches(file) && !file.split("/").some((segment) => segment.startsWith(".")))
    .map((file) => lead + file);
}
