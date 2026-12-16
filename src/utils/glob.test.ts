import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { chmodSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "../testing/fixtures.ts";
import {
  checkGlobSyntax,
  compileExcludes,
  globSync,
  matchGlob,
  scanFiles,
  staticPrefix,
  walkFiles,
} from "./glob.ts";

afterEach(cleanupProjects);

describe("matchGlob", () => {
  test("a trailing ** matches everything below", () => {
    assert.strictEqual(matchGlob("src/a.ts", "src/**"), true);
    assert.strictEqual(matchGlob("src/a/b/c.ts", "src/**"), true);
    assert.strictEqual(matchGlob("lib/a.ts", "src/**"), false);
  });

  test("**/ matches zero or more directories", () => {
    assert.strictEqual(matchGlob("a.test.ts", "**/*.test.ts"), true);
    assert.strictEqual(matchGlob("src/deep/a.test.ts", "**/*.test.ts"), true);
    assert.strictEqual(matchGlob("src/a.ts", "**/*.test.ts"), false);
  });

  test("single * does not cross directories", () => {
    assert.strictEqual(matchGlob("src/check/rules/regex.ts", "src/check/rules/*.ts"), true);
    assert.strictEqual(matchGlob("src/check/rules/utils/x.ts", "src/check/rules/*.ts"), false);
  });

  test("supports braces, including nested braces", () => {
    assert.strictEqual(matchGlob("src/a.tsx", "src/**/*.{ts,tsx}"), true);
    assert.strictEqual(matchGlob("src/a/b.ts", "src/**/*.{ts,tsx}"), true);
    assert.strictEqual(matchGlob("src/a.js", "src/**/*.{ts,tsx}"), false);
    assert.strictEqual(matchGlob("src/c/x.ts", "src/{a,{b,c}}/*.ts"), true);
  });

  test("matches dotfiles with *", () => {
    assert.strictEqual(matchGlob(".github/workflows/ci.yml", "**/*.yml"), true);
    assert.strictEqual(matchGlob(".chaperone.json", "*.json"), true);
  });

  test("treats +, ( and ) as literal characters", () => {
    assert.strictEqual(matchGlob("src/routes/+page.svelte", "src/routes/+page.svelte"), true);
    assert.strictEqual(matchGlob("src/routes/+page.svelte", "src/**/*.svelte"), true);
    assert.strictEqual(matchGlob("src/app/(marketing)/a/page.tsx", "src/app/(marketing)/**/*.tsx"), true);
  });

  test("literal paths with brackets match unescaped, and escaped brackets work too", () => {
    assert.strictEqual(matchGlob("src/app/[id]/page.tsx", "src/app/[id]/page.tsx"), true);
    assert.strictEqual(matchGlob("src/app/[id]/page.tsx", "src/app/\\[id\\]/page.tsx"), true);
    assert.strictEqual(matchGlob("src/app/[id]/page.tsx", "src/app/**/page.tsx"), true);
  });

  test("ignores a leading ./", () => {
    assert.strictEqual(matchGlob("./src/a.ts", "./src/*.ts"), true);
  });
});

describe("staticPrefix", () => {
  test("returns the literal leading directories", () => {
    assert.strictEqual(staticPrefix("src/**/*.ts"), "src/");
    assert.strictEqual(staticPrefix("apps/*/src/**"), "apps/");
    assert.strictEqual(staticPrefix("**/*.ts"), "");
    assert.strictEqual(staticPrefix("{src,lib}/*.ts"), "");
    assert.strictEqual(staticPrefix("package.json"), "package.json");
  });
});

describe("checkGlobSyntax", () => {
  test("accepts valid patterns", () => {
    assert.strictEqual(checkGlobSyntax("src/**/*.{ts,tsx}"), null);
    assert.strictEqual(checkGlobSyntax("src/app/\\[id\\]/page.tsx"), null);
  });

  test("reports unbalanced braces and brackets", () => {
    assert.ok(checkGlobSyntax("src/*.{ts,tsx")!.includes("{"));
    assert.ok(checkGlobSyntax("src/*.ts}")!.includes("}"));
    assert.ok(checkGlobSyntax("src/[abc")!.includes("["));
    assert.strictEqual(checkGlobSyntax("  "), "pattern is empty");
  });
});

describe("compileExcludes", () => {
  test("a plain name matches that path segment at any depth, not a prefix", () => {
    const matcher = compileExcludes(["dist"]);
    assert.strictEqual(matcher.excludes("dist/index.js"), true);
    assert.strictEqual(matcher.excludes("packages/x/dist/index.js"), true);
    assert.strictEqual(matcher.excludes("distribution/index.js"), false);
    assert.strictEqual(matcher.excludes("src/dist.ts"), false);
  });

  test("a leading slash anchors a name to the project root", () => {
    const matcher = compileExcludes(["/build"]);
    assert.strictEqual(matcher.excludes("build/out.js"), true);
    assert.strictEqual(matcher.excludes("src/build/tool.ts"), false);
  });

  test("patterns with a slash are anchored and exclude everything below", () => {
    const matcher = compileExcludes(["src/generated"]);
    assert.strictEqual(matcher.excludes("src/generated/a.ts"), true);
    assert.strictEqual(matcher.excludes("src/generated"), true);
    assert.strictEqual(matcher.excludes("lib/src/generated/a.ts"), false);
    assert.strictEqual(matcher.excludes("src/generated-extra/a.ts"), false);
  });

  test("**/ patterns exclude at any depth, including the root", () => {
    const matcher = compileExcludes(["**/*.md", "**/__tests__/**"]);
    assert.strictEqual(matcher.excludes("AGENTS.md"), true);
    assert.strictEqual(matcher.excludes("docs/guide/intro.md"), true);
    assert.strictEqual(matcher.excludes("src/__tests__/a.ts"), true);
    assert.strictEqual(matcher.excludes("src/a.ts"), false);
  });

  test("braces work in excludes", () => {
    const matcher = compileExcludes(["**/*.test.{ts,tsx}"]);
    assert.strictEqual(matcher.excludes("src/a.test.tsx"), true);
    assert.strictEqual(matcher.excludes("src/a.test.ts"), true);
    assert.strictEqual(matcher.excludes("src/a.tsx"), false);
  });

  test("slash-less globs match names at any depth", () => {
    const matcher = compileExcludes(["*.d.ts"]);
    assert.strictEqual(matcher.excludes("types.d.ts"), true);
    assert.strictEqual(matcher.excludes("src/deep/types.d.ts"), true);
  });

  test("the last matching pattern wins and ! re-includes", () => {
    const matcher = compileExcludes(["build", "!src/build"]);
    assert.strictEqual(matcher.excludes("build/a.js"), true);
    assert.strictEqual(matcher.excludes("src/build/a.ts"), false);
    assert.strictEqual(matcher.excludes("lib/build/a.ts"), true);
  });
});

describe("walkFiles", () => {
  test("prunes excluded directories at any depth without reading them", () => {
    const root = makeProject({
      "src/a.ts": "",
      "node_modules/pkg/index.js": "",
      "packages/x/node_modules/pkg/index.js": "",
      "packages/x/src/b.ts": "",
      ".git/HEAD": "",
    });

    const visited: string[] = [];
    const files = walkFiles(root, {
      exclude: ["node_modules", ".git"],
      readDirectory: (path) => {
        visited.push(path);
        return readdirSync(path, { withFileTypes: true });
      },
    });

    assert.deepStrictEqual(files, ["packages/x/src/b.ts", "src/a.ts"]);
    assert.strictEqual(visited.some((path) => path.includes("node_modules")), false);
    assert.strictEqual(visited.some((path) => path.includes(".git")), false);
  });

  test("handles paths containing +, (, ), [ and ]", () => {
    const root = makeProject({
      "src/routes/+page.svelte": "",
      "src/app/(marketing)/[slug]/page.tsx": "",
    });

    assert.deepStrictEqual(walkFiles(root), ["src/app/(marketing)/[slug]/page.tsx", "src/routes/+page.svelte"]);
  });

  test("includes symlinked files but does not follow symlinked directories", () => {
    const root = makeProject({
      "AGENTS.md": "# agents",
      "CLAUDE.md": { symlink: "AGENTS.md" },
      "real/a.ts": "",
      "linked": { symlink: "real" },
    });

    assert.deepStrictEqual(walkFiles(root), ["AGENTS.md", "CLAUDE.md", "real/a.ts"]);
  });

  test("walks only below the base directory", () => {
    const root = makeProject({ "a/x.ts": "", "b/y.ts": "" });
    assert.deepStrictEqual(walkFiles(root, { base: "b" }), ["b/y.ts"]);
  });

  test("a negated exclude lets the walker enter an otherwise excluded directory", () => {
    const root = makeProject({ "build/a.js": "", "src/build/b.ts": "" });
    assert.deepStrictEqual(walkFiles(root, { exclude: ["build", "!src/build"] }), ["src/build/b.ts"]);
  });
});

describe("globSync", () => {
  test("matches files below the pattern's literal base", () => {
    const root = makeProject({
      ".cursor/rules/a.mdc": "",
      ".cursor/rules/b.txt": "",
      "other/c.mdc": "",
    });

    assert.deepStrictEqual(globSync(".cursor/rules/*.mdc", { cwd: root }), [".cursor/rules/a.mdc"]);
  });

  test("honours ignore patterns", () => {
    const root = makeProject({ "src/a.ts": "", "src/gen/b.ts": "" });
    assert.deepStrictEqual(globSync("src/**/*.ts", { cwd: root, ignore: ["src/gen"] }), ["src/a.ts"]);
  });
});

describe("excludes follow .gitignore: nothing below an excluded directory comes back", () => {
  test("an unanchored negation does not re-open node_modules", () => {
    const root = makeProject({
      "src/a.generated.ts": "",
      "node_modules/pkg/b.generated.ts": "",
    });
    const visited: string[] = [];
    const files = walkFiles(root, {
      exclude: ["node_modules", "*.generated.ts", "!src/*.generated.ts"],
      readDirectory: (path) => {
        visited.push(path);
        return readdirSync(path, { withFileTypes: true });
      },
    });
    assert.deepStrictEqual(files, ["src/a.generated.ts"]);
    assert.strictEqual(visited.some((path) => path.includes("node_modules")), false);
    assert.strictEqual(compileExcludes(["node_modules", "!*.generated.ts"]).excludes("node_modules/pkg/b.generated.ts"), true);
  });

  test("reports directories that cannot be read", () => {
    const root = makeProject({ "open/a.ts": "", "locked/b.ts": "" });
    chmodSync(join(root, "locked"), 0o000);
    try {
      const unreadable: string[] = [];
      const files = walkFiles(root, { onUnreadable: (path) => unreadable.push(path) });
      assert.deepStrictEqual(files, ["open/a.ts"]);
      if (process.getuid?.() !== 0) {
        assert.deepStrictEqual(unreadable, ["locked"]);
      }
    } finally {
      chmodSync(join(root, "locked"), 0o755);
    }
  });
});

describe("scanFiles lists files as Bun.Glob#scanSync did (package exports targets)", () => {
  const files = {
    "dist/a.d.ts": "",
    "dist/(group)/b.d.ts": "",
    "dist/sub/c.d.ts": "",
    "dist/.d.d.ts": "",
    "dist/.hidden/e.d.ts": "",
    "other/f.d.ts": "",
  };

  test("keeps the pattern's leading ./ and lists only matching files", () => {
    const root = makeProject(files);
    assert.deepStrictEqual(scanFiles("./dist/*.d.ts", root), ["./dist/a.d.ts"]);
    assert.deepStrictEqual(scanFiles("dist/*.d.ts", root), ["dist/a.d.ts"]);
    assert.deepStrictEqual(scanFiles("./dist/**/*.d.ts", root), ["./dist/(group)/b.d.ts", "./dist/a.d.ts", "./dist/sub/c.d.ts"]);
  });

  test("skips dotfiles and dot directories, even where the pattern names them", () => {
    const root = makeProject(files);
    assert.deepStrictEqual(scanFiles("./dist/*", root), ["./dist/a.d.ts"]);
    assert.deepStrictEqual(scanFiles("./dist/.hidden/*", root), []);
  });
});
