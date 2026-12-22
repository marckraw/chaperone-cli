import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, describe, mock, test } from "node:test";
import { cleanupProjects, makeProject } from "../../testing/fixtures.ts";
import { exactPaths, expandBraces, fileNamePart } from "../../utils/glob.ts";
import type { FilesRule } from "../types.ts";
import { runFilesRule } from "./files.ts";

afterEach(cleanupProjects);

const OPTIONS = { include: [], exclude: [] };

async function run(rule: Partial<FilesRule>, files: Record<string, string>, options: { changedFiles?: ReadonlySet<string> } = {}) {
  return await runFilesRule({ type: "files", id: "r", severity: "error", ...rule }, { cwd: makeProject(files), ...OPTIONS, ...options });
}

async function flagged(rule: Partial<FilesRule>, files: Record<string, string>): Promise<string[]> {
  return (await run(rule, files)).results.map((result) => `${result.file}: ${result.message}`);
}

describe("needs", () => {
  test("* is what * in files matched, from the file's own folder", async () => {
    const result = await run(
      { files: "src/**/*.pure.ts", needs: "*.pure.test.ts" },
      { "src/a.pure.ts": "", "src/a.pure.test.ts": "", "src/deep/b.pure.ts": "" }
    );
    assert.deepEqual(result.results.map((one) => [one.file, one.message, one.suggestion]), [
      ["src/deep/b.pure.ts", "Needs src/deep/b.pure.test.ts, which isn't there", "Create src/deep/b.pure.test.ts"],
    ]);
    assert.equal(result.filesChecked, 2);
  });

  test("takes several, and paths without a *", async () => {
    const files = { "skills/a/SKILL.md": "", "skills/a/README.md": "", "skills/b/SKILL.md": "", "shared/x.md": "" };
    assert.deepEqual(await flagged({ files: "skills/*/SKILL.md", needs: ["README.md", "../../shared/x.md"] }, files), [
      "skills/b/SKILL.md: Needs skills/b/README.md, which isn't there",
    ]);
  });

  test("a regex for what * can't say, with captures in another case; a file it doesn't match is skipped", async () => {
    const needs = {
      from: "^src/components/(?:.+/)?((?<base>[a-z0-9]+(?:-[a-z0-9]+)*))\\.sb\\.ts$",
      to: "src/components/$1/$<base>.sb.ts",
      transform: { "1": "pascal" },
    } as const;
    const files = { "src/components/FanStack/fan-stack.sb.ts": "", "src/components/Cards/fan-card.sb.ts": "", "src/components/FanCard.sb.ts": "" };
    assert.deepEqual(await flagged({ files: "src/components/**/*.sb.ts", needs }, files), [
      "src/components/Cards/fan-card.sb.ts: Needs src/components/FanCard/fan-card.sb.ts, which isn't there",
    ]);
  });

  test("says so when the regex matches no file at all", async () => {
    const { results, notices } = await run({ files: "src/*.ts", needs: { from: "\\.nope$", to: ".x" } }, { "src/a.ts": "" });
    assert.deepEqual(results, []);
    assert.match(notices?.[0] ?? "", /no file matches "needs\.from"/);
  });

  test("the case counts, even where the filesystem ignores it", async () => {
    const cwd = makeProject({ "src/Fancard/fan-card.sb.ts": "" });
    const rule: FilesRule = { type: "files", id: "r", severity: "error", files: "src/*/*.sb.ts", needs: "../FanCard/*.sb.ts" };
    // macOS by default: existsSync finds Fancard/ for FanCard/
    const realExistsSync = fs.existsSync;
    const caseInsensitive = mock.method(
      fs,
      "existsSync",
      (path: fs.PathLike) => realExistsSync(String(path)) || realExistsSync(String(path).replace("FanCard", "Fancard"))
    );
    syncBuiltinESMExports();
    try {
      assert.equal(fs.existsSync(join(cwd, "src/FanCard/fan-card.sb.ts")), true);
      assert.equal((await runFilesRule(rule, { cwd, ...OPTIONS })).results.length, 1);
    } finally {
      caseInsensitive.mock.restore();
      syncBuiltinESMExports();
    }
  });
});

describe("has", () => {
  test("every pattern, one result for each that is missing", async () => {
    const files = { "a.yml": "run: npm test\n", "b.yml": "" };
    assert.deepEqual(await flagged({ files: "*.yml", has: ["npm test", "npm run check"] }, files), [
      "a.yml: Must have /npm run check/",
      "b.yml: Must have /npm test/",
      "b.yml: Must have /npm run check/",
    ]);
  });

  test("{{name}} is the file's own name, taken literally", async () => {
    const files = { "user.v1.rule.ts": 'id: "user.v1"', "order.rule.ts": 'id: "other"', "a+b.rule.ts": 'id: "aab"' };
    assert.deepEqual(await flagged({ files: "*.rule.ts", has: 'id: "{{name}}"' }, files), [
      'a+b.rule.ts: Must have /id: "a\\+b"/',
      'order.rule.ts: Must have /id: "order"/',
    ]);
  });

  test("comments don't count in code, unless in says so", async () => {
    const files = { "a.ts": "// export const a\n", "b.ts": "// export const b\nexport const b = 1;\n" };
    assert.deepEqual(await flagged({ files: "*.ts", has: "export const" }, files), ["a.ts: Must have /export const/"]);
    assert.deepEqual(await flagged({ files: "*.ts", has: "export const", in: "file" }, files), []);
  });

  test("^ is a line's start, and flags change that", async () => {
    const files = { "a.ts": "\nimport 'x';\n" };
    assert.deepEqual(await flagged({ files: "a.ts", has: "^import" }, files), []);
    assert.equal((await flagged({ files: "a.ts", has: "^import", flags: "" }, files)).length, 1);
  });
});

test("maxLines counts lines, not line breaks", async () => {
  const files = { "three.ts": "a\nb\nc\n", "four.ts": "a\nb\nc\nd\n" };
  assert.deepEqual(await flagged({ files: "*.ts", maxLines: 3 }, files), ["four.ts: File exceeds maximum of 3 lines (has 4)"]);
});

describe("gone", () => {
  const files = { "src/hooks/a.ts": "", "src/lib/b.ts": "", "src/model/c.ts": "" };

  test("says what to do instead, per place", async () => {
    assert.deepEqual(await flagged({ gone: { "src/hooks/**": "Put it in src/model/", "src/{lib,util}/**": "" } }, files), [
      'src/hooks/a.ts: Nothing belongs in "src/hooks/**" any more. Put it in src/model/',
      'src/lib/b.ts: Nothing belongs in "src/{lib,util}/**" any more',
    ]);
  });

  test("the rule's message comes first, and exclude leaves files out", async () => {
    const rule = { gone: { "src/*/**": "Put it in src/model/" }, exclude: ["src/{model,lib}/**"], message: "Old folder" };
    assert.deepEqual(await flagged(rule, files), ["src/hooks/a.ts: Old folder. Put it in src/model/"]);
  });
});

describe("an exact file must exist", () => {
  test("each one that files names", async () => {
    assert.deepEqual(await flagged({ files: "{LICENSE,README}.md", has: "x" }, { "README.md": "x" }), ["LICENSE.md: This file must exist"]);
    assert.deepEqual(await flagged({ files: "src/*.md", has: "x" }, { "README.md": "x" }), []);
  });

  test("also when only changed files are checked, as it can't be one of them", async () => {
    const { results, filesChecked } = await run({ files: "LICENSE" }, { "a.ts": "" }, { changedFiles: new Set(["a.ts"]) });
    assert.deepEqual(results.map((one) => one.file), ["LICENSE"]);
    assert.equal(filesChecked, 1);
  });
});

describe("the parts of a glob", () => {
  test("expandBraces", () => {
    assert.deepEqual(expandBraces("a.{ts,tsx}"), ["a.ts", "a.tsx"]);
    assert.deepEqual(expandBraces("{a,b{1,2}}/{c,d}"), ["a/c", "a/d", "b1/c", "b1/d", "b2/c", "b2/d"]);
    assert.deepEqual(expandBraces("a{b}c"), ["a{b}c"]);
    assert.deepEqual(expandBraces("a{b"), ["a{b"]);
  });

  test("exactPaths", () => {
    assert.deepEqual(exactPaths("./tsconfig.{base,node}.json"), ["tsconfig.base.json", "tsconfig.node.json"]);
    assert.deepEqual(exactPaths("src/*.ts"), []);
  });

  test("fileNamePart", () => {
    const name = fileNamePart("src/**/*.{ts,pure.ts}");
    assert.equal(name?.("src/a/cart.pure.ts"), "cart");
    assert.equal(name?.("src/cart.ts"), "cart");
    assert.equal(fileNamePart("src/**/index.ts"), null);
    assert.equal(fileNamePart("src/**"), null);
  });
});
