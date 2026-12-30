/**
 * A single walk of the project tree, shared by every rule in a run.
 *
 * The index holds every file that survives the global exclude patterns (excluded
 * directories are pruned, never read), answers glob queries from memory, and caches
 * file contents lazily so each file is read at most once per run.
 */

import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { existsCaseExact } from "./fs.ts";
import { compileExcludes, compileGlob, normalizeGlob, staticPrefix, walkFiles } from "./glob.ts";

export interface FileIndex {
  /** Absolute project root */
  readonly root: string;
  /** Whether these are the files on the disk, which another thread can read too */
  readonly onDisk: boolean;
  /** Every indexed file: relative POSIX paths, sorted */
  readonly files: readonly string[];
  /** Whether the file is in the index */
  has(path: string): boolean;
  /**
   * Whether the file exists, also when the excludes keep it out of the index. `exactCase` finds
   * only a path with this very case, on filesystems that ignore case too.
   */
  exists(path: string, options?: { exactCase?: boolean }): boolean;
  /** Whether the directory contains at least one indexed file */
  hasDirectory(path: string): boolean;
  /** Direct child directories of `directory` ("" for the root) that contain indexed files */
  childDirectories(directory: string): string[];
  /** Indexed files matching `pattern`, minus files matching `exclude` (exclude semantics) */
  glob(pattern: string, exclude?: readonly string[]): string[];
  /** Read a file relative to the root (cached). Returns null when it cannot be read. */
  read(path: string): string | null;
  /**
   * Reads these files at the same time, for `read` to have them. One by one, each waits for the disk
   * and for a virus scanner. Paths are as the index lists them.
   */
  readAhead(paths: readonly string[]): Promise<void>;
  /** Directories the walk could not read and files that could not be read, so far */
  unreadable(): string[];
  /** Files that another index of this project could not read */
  addUnreadable(paths: readonly string[]): void;
}

export interface FileIndexOptions {
  exclude?: readonly string[];
  /** Pre-computed file list; skips the walk */
  files?: readonly string[];
  /** Another index of this project, to read files through: each is read once for both */
  through?: FileIndex;
  /** The whole project, by path: nothing is read from the disk */
  contents?: Readonly<Record<string, string>>;
}

/** How many files are read at the same time. */
const READS_AT_ONCE = 16;

export function createFileIndex(root: string, options: FileIndexOptions = {}): FileIndex {
  const unreadable = new Set<string>();
  const contents = options.contents && new Map(Object.entries(options.contents).map(([path, text]) => [normalizeGlob(path), text]));
  const listed = contents ? [...contents.keys()] : options.files;
  const files = listed
    ? [...listed].sort()
    : walkFiles(root, {
        exclude: options.exclude ?? [],
        onUnreadable: (path) => unreadable.add(path === "" ? "." : `${path}/`),
      });
  const fileSet = new Set(files);
  const contentCache = new Map<string, string | null>(contents);
  const globCache = new Map<string, string[]>();
  const excludeCache = new Map<string, ReturnType<typeof compileExcludes>>();
  let directories: Map<string, Set<string>> | null = null;

  const keep = (path: string, content: string | null): string | null => {
    // An indexed file that cannot be read is a gap in the check, not a pass
    if (content === null && fileSet.has(path)) unreadable.add(path);
    contentCache.set(path, content);
    return content;
  };

  const getDirectories = (): Map<string, Set<string>> => {
    if (directories) {
      return directories;
    }
    directories = new Map([["", new Set<string>()]]);
    for (const file of files) {
      const segments = file.split("/");
      let parent = "";
      for (let index = 0; index < segments.length - 1; index++) {
        const directory = parent ? `${parent}/${segments[index]}` : segments[index]!;
        if (!directories.has(directory)) {
          directories.set(directory, new Set());
        }
        directories.get(parent)!.add(directory);
        parent = directory;
      }
    }
    return directories;
  };

  const candidatesFor = (pattern: string): readonly string[] => {
    const prefix = staticPrefix(pattern);
    if (prefix === "") {
      return files;
    }
    // Files are sorted, so everything sharing the literal prefix is one contiguous range.
    const start = lowerBound(files, prefix);
    let end = start;
    while (end < files.length && files[end]!.startsWith(prefix)) {
      end++;
    }
    return files.slice(start, end);
  };

  return {
    root,
    onDisk: !contents,
    files,
    unreadable: () => [...unreadable].sort(),
    addUnreadable: (paths) => paths.forEach((path) => unreadable.add(path)),
    has: (path) => fileSet.has(normalizeGlob(path)),
    exists: (path, { exactCase = false } = {}) => {
      if (fileSet.has(normalizeGlob(path))) return true;
      if (contents) return false;
      return exactCase ? existsCaseExact(root, path) : existsSync(join(root, path));
    },
    hasDirectory: (path) => getDirectories().has(normalizeGlob(path).replace(/\/$/, "")),
    childDirectories: (directory) => {
      const children = getDirectories().get(normalizeGlob(directory).replace(/\/$/, ""));
      return children ? [...children].sort() : [];
    },
    glob(pattern, exclude = []) {
      const normalized = normalizeGlob(pattern);
      const excludeKey = exclude.join("\u0001");
      const key = `${normalized}\u0000${excludeKey}`;
      const cached = globCache.get(key);
      if (cached) {
        return cached;
      }

      const baseKey = `${normalized}\u0000`;
      let baseMatches = globCache.get(baseKey);
      if (!baseMatches) {
        const matcher = compileGlob(normalized);
        baseMatches = candidatesFor(normalized).filter((file) => matcher(file));
        globCache.set(baseKey, baseMatches);
      }

      let matches = baseMatches;
      if (exclude.length > 0) {
        let excludeMatcher = excludeCache.get(excludeKey);
        if (!excludeMatcher) {
          excludeMatcher = compileExcludes(exclude);
          excludeCache.set(excludeKey, excludeMatcher);
        }
        matches = baseMatches.filter((file) => !excludeMatcher.excludes(file));
        globCache.set(key, matches);
      }

      return matches;
    },
    read(path) {
      const normalized = normalizeGlob(path);
      if (options.through) return options.through.read(normalized);
      if (contentCache.has(normalized)) {
        return contentCache.get(normalized) ?? null;
      }
      if (contents) return null;
      let content: string | null;
      try {
        content = readFileSync(join(root, normalized), "utf-8");
      } catch {
        content = null;
      }
      return keep(normalized, content);
    },
    async readAhead(paths) {
      if (contents) return;
      if (options.through) return options.through.readAhead(paths);
      const missing = paths.filter((path) => !contentCache.has(path));
      if (missing.length === 0) return;
      const left = missing.values();
      const readOneAfterAnother = async (): Promise<void> => {
        for (const path of left) keep(path, await readFile(join(root, path), "utf-8").catch(() => null));
      };
      await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, missing.length) }, readOneAfterAnother));
    },
  };
}

function lowerBound(sorted: readonly string[], value: string): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sorted[middle]! < value) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}
