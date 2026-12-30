import { createFileIndex, type FileIndex } from "../../../utils/file-index.ts";
import { jsxEnabledFor, tokenize, type Comment } from "../../../utils/js-lexer.ts";
import { createModuleResolver } from "../../../utils/module-resolver.ts";
import type { RuleContext, RuleRunnerOptions } from "../types.ts";
import { hasReadableComments } from "./code-matches.ts";
import { extractImports, extractImportsFromTokens, type ImportEntry } from "./import-extractor.ts";
import { type Lexed, lex } from "./lexed.ts";
import type { PatternFilter } from "./pattern-filter.ts";

export interface RuleContextOptions {
  /** Resolve tsconfig `paths`/`baseUrl` aliases (config: integrations.useTypescriptPaths, default true) */
  useTsconfigPaths?: boolean;
  /** Limit file-scoped rules to these files (`--since`) */
  changedFiles?: ReadonlySet<string>;
  /** The files of the project, when they are known already: it isn't walked again */
  files?: readonly string[];
  /** The whole project, by path, instead of what is on disk */
  contents?: Readonly<Record<string, string>>;
  /** Another index of this project, to read files through */
  through?: FileIndex;
  /** Made for the regexes that rules will run on whole files, so that one pass over a file can rule most out */
  filterFor?: (read: (file: string) => string | null) => PatternFilter;
}

/**
 * Create the shared per-run rule context: a single pruned walk of `cwd`, a content
 * cache, an import cache, a comment cache and a module resolver.
 */
export function createRuleContext(
  cwd: string,
  exclude: readonly string[],
  options: RuleContextOptions = {}
): RuleContext {
  const index = createFileIndex(cwd, { exclude, files: options.files, through: options.through, contents: options.contents });
  const resolver = createModuleResolver({
    root: cwd,
    fileExists: (path) => index.has(path),
    useTsconfigPaths: options.useTsconfigPaths ?? true,
  });
  const importCache = new Map<string, ImportEntry[]>();
  const commentCache = new Map<string, readonly Comment[]>();
  const lexedCache = new Map<string, Lexed>();

  return {
    cwd,
    index,
    changedFiles: options.changedFiles,
    imports(file: string): ImportEntry[] {
      const cached = importCache.get(file);
      if (cached) return cached;
      const content = index.read(file);
      if (content === null) {
        importCache.set(file, []);
        return [];
      }
      if (!content.includes("import") && !content.includes("export") && !content.includes("require")) {
        importCache.set(file, []);
        return [];
      }
      const comments = hasReadableComments(file) && !commentCache.has(file) ? [] : undefined;
      const entries = extractImports(content, { filePath: file, comments });
      importCache.set(file, entries);
      if (comments) commentCache.set(file, comments);
      return entries;
    },
    readImports: (files) => index.readAhead(files.filter((file) => !importCache.has(file))),
    comments(file: string): readonly Comment[] {
      const cached = commentCache.get(file);
      if (cached) return cached;
      const content = index.read(file);
      if (content === null || !hasReadableComments(file) || (!content.includes("//") && !content.includes("/*"))) {
        commentCache.set(file, []);
        return [];
      }
      const comments: Comment[] = [];
      const tokens = tokenize(content, { jsx: jsxEnabledFor(file), comments });
      commentCache.set(file, comments);
      if (!importCache.has(file)) {
        importCache.set(
          file,
          !content.includes("import") && !content.includes("export") && !content.includes("require")
            ? []
            : extractImportsFromTokens(tokens, content)
        );
      }
      return comments;
    },
    lexed(file: string): Lexed {
      const cached = lexedCache.get(file);
      if (cached) return cached;
      const lexed = lex(index.read(file) ?? "", file);
      lexedCache.set(file, lexed);
      return lexed;
    },
    couldMatch: options.filterFor?.((file) => index.read(file)) ?? (() => () => true),
    resolveImport: (specifier, fromFile) => resolver.resolve(specifier, fromFile),
    inScope: (files) => {
      const changed = options.changedFiles;
      return changed ? files.filter((file) => changed.has(file)) : [...files];
    },
    withFiles: (contents) => createRuleContext(cwd, [], { useTsconfigPaths: options.useTsconfigPaths, contents }),
  };
}

/** Specifiers that look like project aliases rather than packages: "@/x", "~/x", "#x" */
const ALIAS_LIKE = /^(?:@\/|~|#)/;

/**
 * Collects alias-like specifiers that did not resolve, so import rules can say that
 * they could not follow them instead of silently ignoring them.
 */
export function createUnresolvedAliasTracker() {
  const unresolved = new Set<string>();
  return {
    record(specifier: string): void {
      if (ALIAS_LIKE.test(specifier)) unresolved.add(specifier);
    },
    notice(): string | null {
      if (unresolved.size === 0) return null;
      const examples = [...unresolved].slice(0, 3).map((specifier) => `"${specifier}"`).join(", ");
      return (
        `${unresolved.size} alias-like import specifier(s) did not resolve to project files (e.g. ${examples}), ` +
        "so they were not checked; declare the alias in tsconfig.json compilerOptions.paths"
      );
    },
  };
}

/**
 * The context passed in by the orchestrator, or a fresh one for standalone calls.
 */
export function getRuleContext(options: RuleRunnerOptions): RuleContext {
  return options.context ?? createRuleContext(options.cwd, options.exclude);
}
