/** Notes all that a rule asks of the project, to tell later whether its answer would still be the same. */

import { hash } from "node:crypto";
import type { FileIndex } from "../../utils/file-index.ts";
import type { RuleContext, RuleResult } from "../rules/types.ts";
import type { ImportEntry } from "../rules/utils/import-extractor.ts";
import type { Memory } from "./memory.ts";

export interface Asked {
  /** Files it read */
  read: string[];
  /** Globs it asked for, and a hash of the files they gave */
  globs: [pattern: string, exclude: readonly string[], files: string][];
  /** Paths it asked for, and whether they were there */
  exists: [path: string, exactCase: boolean, isThere: boolean][];
}

/** What a rule said, and what it had asked for that. */
export interface Answer {
  result: RuleResult;
  asked: Asked;
}

function filesHash(index: FileIndex, pattern: string, exclude: readonly string[]): string {
  return hash("sha1", index.glob(pattern, exclude).join("\n"));
}

/** The same context, and what a rule has asked of it so far: null when it can't be asked again. */
export function watched(context: RuleContext): { context: RuleContext; asked: () => Asked | null } {
  const { index } = context;
  const read = new Set<string>();
  const globs = new Map<string, [pattern: string, exclude: readonly string[]]>();
  const exists = new Map<string, [path: string, exactCase: boolean, isThere: boolean]>();
  let canAskAgain = true;
  const cannot = <Args extends unknown[], Answer>(ask: (...args: Args) => Answer) => (...args: Args): Answer => {
    canAskAgain = false;
    return ask(...args);
  };

  return {
    asked: () =>
      canAskAgain
        ? { read: [...read], globs: [...globs.values()].map(([pattern, exclude]) => [pattern, exclude, filesHash(index, pattern, exclude)]), exists: [...exists.values()] }
        : null,
    context: {
      ...context,
      index: {
        ...index,
        get files() {
          canAskAgain = false;
          return index.files;
        },
        has: cannot(index.has),
        hasDirectory: cannot(index.hasDirectory),
        childDirectories: cannot(index.childDirectories),
        glob(pattern, exclude = []) {
          globs.set(JSON.stringify([pattern, exclude]), [pattern, exclude]);
          return index.glob(pattern, exclude);
        },
        exists(path, { exactCase = false } = {}) {
          const isThere = index.exists(path, { exactCase });
          exists.set(`${exactCase} ${path}`, [path, exactCase, isThere]);
          return isThere;
        },
        read(path) {
          read.add(path);
          return index.read(path);
        },
      },
      comments(file) {
        read.add(file);
        return context.comments(file);
      },
      imports: cannot(context.imports),
      readImports: cannot(context.readImports),
      lexed: cannot(context.lexed),
      resolveImport: cannot(context.resolveImport),
      withFiles: cannot(context.withFiles),
    },
  };
}

/** Whether a rule that asked this would get the same answers now. `isSame` says so for a file's content. */
export function sameAnswers(asked: Asked, index: FileIndex, isSame: (file: string) => boolean): boolean {
  return (
    asked.read.every(isSame) &&
    asked.exists.every(([path, exactCase, isThere]) => index.exists(path, { exactCase }) === isThere) &&
    asked.globs.every(([pattern, exclude, files]) => filesHash(index, pattern, exclude) === files)
  );
}

/** What a rule asks that compares all its files with each other. */
export function askedOfAll(index: FileIndex, pattern: string, exclude: readonly string[]): Asked {
  return { read: index.glob(pattern, exclude), globs: [[pattern, exclude, filesHash(index, pattern, exclude)]], exists: [] };
}

/** The same context, which knows the imports of files that are the same. All that it is asked for go in `asked`. */
export function withKnownImports(context: RuleContext, memory: Memory, asked: Map<string, ImportEntry[]>): RuleContext {
  const known = (file: string): ImportEntry[] | null => asked.get(file) ?? memory.imports(file);
  return {
    ...context,
    imports(file) {
      const entries = known(file) ?? context.imports(file);
      asked.set(file, entries);
      return entries;
    },
    readImports: (files) => context.readImports(files.filter((file) => known(file) === null)),
  };
}
