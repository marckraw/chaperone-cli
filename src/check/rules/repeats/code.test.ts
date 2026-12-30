import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { assertMatchObject } from "../../../testing/assert.ts";
import { cleanupProjects, makeProject } from "../../../testing/fixtures.ts";
import { validateRule } from "../../config-schema.ts";
import type { RepeatedCodeRule } from "../../types.ts";
import { findRepeatedCode } from "./code.ts";
import { type Clone, type CloneOptions, findClones, joinTokens, readTokens } from "../utils/clones.ts";
import { lex } from "../utils/lexed.ts";
import { CHAPERONE_IGNORE, JSCPD_IGNORE } from "../utils/ignore-regions.ts";
import { createRuleContext } from "../utils/rule-context.ts";

afterEach(cleanupProjects);

const OPTIONS = { include: [], exclude: [] };

function rule(overrides: Partial<RepeatedCodeRule> = {}): RepeatedCodeRule {
  return { type: "no-repeats", of: "code", id: "copies", severity: "error", files: "src/**/*.{ts,tsx}", minTokens: 50, ...overrides };
}

/** A component of 145 tokens over 21 lines (after its name): a tab header */
const header = (name: string, extra = "") => `import { Button } from "./button";
${extra}
export function ${name}({ title, subtitle, href, onBack }: Props) {
  return (
    <header className="shrink-0 border-b bg-surface">
      <div className="flex h-14 items-center gap-1 px-1">
        {onBack ? (
          <Button variant="ghost" size="icon" aria-label="Back" onClick={onBack}>
            <ArrowLeft aria-hidden />
          </Button>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate font-semibold">{title}</h2>
          <p className="truncate text-xs">{subtitle}</p>
        </div>
        <a href={href} className="inline-flex items-center gap-1 px-2 text-sm">
          <ExternalLink aria-hidden className="size-4" />
          Open
        </a>
      </div>
    </header>
  );
}
`;

/** A function of 80 tokens over 7 lines (77 after its name) */
const stats = (name: string) => `export function ${name}(items: number[]) {
  const total = items.reduce((sum, item) => sum + item, 0);
  const average = total / items.length;
  const max = Math.max(...items);
  const min = Math.min(...items);
  return { total, average, max, min, spread: max - min };
}
`;

async function run(files: Record<string, string>, overrides: Partial<RepeatedCodeRule> = {}) {
  const cwd = makeProject(files);
  return findRepeatedCode(rule(overrides), { cwd, ...OPTIONS });
}

/** The clones in these files, with this many files in a part. */
function clonesIn(sources: readonly { path: string; content: string }[], options: CloneOptions, partSize = sources.length): Clone[] {
  const read = (path: string): string => sources.find((source) => source.path === path)?.content ?? "";
  const tokensOf = (paths: string[]) =>
    readTokens(paths.map((path) => ({ path, content: read(path), ...lex(read(path), path) })), [CHAPERONE_IGNORE, JSCPD_IGNORE]);
  const parts = [];
  for (let from = 0; from < sources.length; from += partSize) parts.push(tokensOf(sources.slice(from, from + partSize).map(({ path }) => path)));
  return findClones(joinTokens(parts), options, { read, tokens: (path) => tokensOf([path]) });
}

describe("findRepeatedCode", () => {
  test("reports a pasted component, renamed, with both places and their line ranges", async () => {
    const result = await run(
      { "src/issues.tsx": header("IssuesHeader"), "src/errors.tsx": header("ErrorsHeader") },
      { minTokens: 100 }
    );

    assert.strictEqual(result.results.length, 1);
    const [copy] = result.results;
    // Files are read in path order: errors.tsx comes first, so issues.tsx holds the copy
    assertMatchObject(copy, { file: "src/issues.tsx", line: 3, rule: "no-repeats/copies", severity: "error" });
    assert.strictEqual(copy!.message, "Lines 3-23 repeat src/errors.tsx:3-23, 145 tokens");
    assert.deepStrictEqual(copy!.context?.locations, ["src/errors.tsx:3-23", "src/issues.tsx:3-23"]);
    assert.strictEqual(result.filesChecked, 2);
  });

  test("a custom message comes first, with the copy in parentheses", async () => {
    const result = await run({ "src/a.ts": stats("a"), "src/b.ts": stats("b") }, { message: "Copied code: share it" });
    assert.strictEqual(result.results[0]!.message, "Copied code: share it (lines 1-7 repeat src/a.ts:1-7, 77 tokens)");
  });

  test("blocks under minTokens or minLines are not copies", async () => {
    const files = { "src/a.ts": stats("a"), "src/b.ts": stats("b") };
    assert.deepStrictEqual((await run(files, { minTokens: 100 })).results, []);
    assert.strictEqual((await run(files, { minTokens: 50 })).results.length, 1);
    assert.deepStrictEqual((await run(files, { minTokens: 50, minLines: 8 })).results, []);
  });

  test("renamed identifiers and changed literals break a copy where they change", async () => {
    const renamed = stats("b").replace(/items/g, "values");
    const relabeled = stats("c").replace("spread", "range");
    assert.deepStrictEqual((await run({ "src/a.ts": stats("a"), "src/b.ts": renamed })).results, []);
    assert.deepStrictEqual((await run({ "src/a.ts": stats("a"), "src/c.ts": relabeled }, { minTokens: 40 })).results[0]!.context?.locations, ["src/a.ts:1-6", "src/c.ts:1-6"]);
  });

  test("whitespace, line breaks, comments and JSX indentation do not hide a copy", async () => {
    const reformatted = header("ErrorsHeader")
      .replace(/^ {6}/gm, "          ")
      .replace("{onBack ? (", "{/* back on phones */ onBack ? (")
      .replace('variant="ghost" size="icon"', 'variant="ghost"\n            size="icon"');
    const result = await run({ "src/issues.tsx": header("IssuesHeader"), "src/errors.tsx": reformatted }, { minTokens: 100 });
    assert.strictEqual(result.results.length, 1);
    assert.strictEqual(result.results[0]!.context?.actualValue, "145 tokens over 21 lines");
  });

  test("a block in three files is reported twice, each copy against the first", async () => {
    const result = await run({ "src/a.ts": stats("a"), "src/b.ts": stats("b"), "src/c.ts": stats("c") });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.locations), [
      ["src/a.ts:1-7", "src/b.ts:1-7"],
      ["src/a.ts:1-7", "src/c.ts:1-7"],
    ]);
  });

  test("copies inside one file count, and never overlap themselves", async () => {
    const result = await run({ "src/a.ts": `${stats("a")}\n${stats("a2")}` });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.locations), [["src/a.ts:1-7", "src/a.ts:9-15"]]);
    const repetitive = `export const zeros = [${Array.from({ length: 400 }, () => "0").join(",\n")}];\n`;
    // A long repeating run is a few reports that never overlap, not one per offset
    assert.deepStrictEqual((await run({ "src/z.ts": repetitive })).results.map((entry) => entry.context?.locations), [
      ["src/z.ts:1-200", "src/z.ts:201-400"],
      ["src/z.ts:1-100", "src/z.ts:101-200"],
      ["src/z.ts:1-50", "src/z.ts:51-100"],
      ["src/z.ts:1-25", "src/z.ts:26-50"],
    ]);
  });

  test("code between ignore-start and ignore-end comments is left out, jscpd's markers included", async () => {
    const wrap = (start: string, end: string, body: string) => `// ${start}: kept on purpose\n${body}// ${end}\n`;
    const chaperone = wrap("chaperone-ignore-start", "chaperone-ignore-end", stats("b"));
    const jscpd = wrap("jscpd:ignore-start", "jscpd:ignore-end", stats("c"));
    assert.deepStrictEqual((await run({ "src/a.ts": stats("a"), "src/b.ts": chaperone, "src/c.ts": jscpd })).results, []);
    // A marker in a string is not a comment
    const fake = `const marker = "chaperone-ignore-start";\n${stats("d")}`;
    assert.strictEqual((await run({ "src/a.ts": stats("a"), "src/d.ts": fake })).results.length, 1);
  });

  test("an ignored region splits the code around it, so no copy runs across it", () => {
    const half = stats("a").split("\n");
    const split = [...half.slice(0, 3), "// chaperone-ignore-start", "const unrelated = 1;", "// chaperone-ignore-end", ...half.slice(3)].join("\n");
    const clones = clonesIn(
      [
        { path: "a.ts", content: stats("a") },
        { path: "b.ts", content: split },
      ],
      { minTokens: 20, minLines: 1 }
    );
    assert.deepStrictEqual(clones.map((clone) => [clone.first.startLine, clone.first.endLine, clone.second.startLine, clone.second.endLine]), [
      [1, 3, 1, 3],
      [4, 7, 7, 10],
    ]);
  });

  test("two copies with an ignored region in the same place are not one copy", () => {
    const lines = stats("a").split("\n");
    const split = [...lines.slice(0, 3), "// chaperone-ignore-start", "const unrelated = 1;", "// chaperone-ignore-end", ...lines.slice(3)].join("\n");
    const sources = ["a.ts", "b.ts"].map((path) => ({ path, content: split }));
    for (const partSize of [1, 2]) {
      assert.deepStrictEqual(clonesIn(sources, { minTokens: 20, minLines: 1 }, partSize).map((clone) => clone.second.startLine), [1, 7]);
    }
  });

  test("finds what a plain search finds, in random code", () => {
    let seed = 7;
    const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
    let found = 0;
    for (let round = 0; round < 300; round++) {
      const window = 2 + random(5);
      const files = Array.from({ length: 1 + random(4) }, () => Array.from({ length: random(40) }, () => "abc"[random(3)]!));
      const sources = files.map((tokens, index) => ({ path: `${index}.ts`, content: tokens.join("\n") }));
      const clones = clonesIn(sources, { minTokens: window, minLines: 1 }, 1 + random(4));

      // The same by comparing texts: where was this window first, and for how long do the two agree?
      const expected: string[] = [];
      const first = new Map<string, [file: number, at: number]>();
      for (const [file, tokens] of files.entries()) {
        let at = 0;
        while (at + window <= tokens.length) {
          const text = tokens.slice(at, at + window).join(" ");
          const seen = first.get(text);
          if (!seen) first.set(text, [file, at]);
          if (!seen || (seen[0] === file && seen[1] + window > at)) {
            at++;
            continue;
          }
          const [other, from] = seen;
          let length = window;
          while (at + length < tokens.length && files[other]![from + length] === tokens[at + length] && !(other === file && from + length >= at)) length++;
          expected.push(`${other}.ts:${from + 1} ${file}.ts:${at + 1} ${length}`);
          at += length;
        }
      }
      assert.deepStrictEqual(clones.map((clone) => `${clone.first.file}:${clone.first.startLine} ${clone.second.file}:${clone.second.startLine} ${clone.tokens}`), expected);
      found += expected.length;
    }
    assert.ok(found > 1000);
  });

  test("the result is the same in one part and in many", () => {
    const sources = [
      { path: "a.ts", content: stats("a") },
      { path: "b.ts", content: stats("b") },
      { path: "c.ts", content: `${stats("c")}\n${stats("d")}` },
    ];
    const options = { minTokens: 30, minLines: 1 };
    const first = clonesIn(sources, options);
    assert.strictEqual(first.length, 3);
    assert.deepStrictEqual(clonesIn(sources, options, 1), first);
    assert.deepStrictEqual(clonesIn(sources, options, 2), first);
  });
});

describe("repeated code allow list", () => {
  const files = { "src/a.ts": stats("a"), "src/b.ts": stats("b"), "src/c.ts": stats("c") };

  test("an allowed pair is not reported, in either order and by glob", async () => {
    const result = await run(files, {
      allow: [
        { files: ["src/b.ts", "src/a.ts"], reason: "Two readers that merge next" },
        { files: ["src/a.ts", "src/{c,d}.ts"], reason: "Generated" },
      ],
    });
    assert.deepStrictEqual(result.results, []);
  });

  test("an allow entry that matches no copy is reported", async () => {
    const result = await run(files, {
      allow: [
        { files: ["src/a.ts", "src/b.ts"], reason: "used" },
        { files: ["src/b.ts", "src/c.ts"], reason: "b and c are never paired: c is reported against a" },
      ],
    });
    assert.deepStrictEqual(result.results.map((entry) => [entry.file, entry.message]), [
      ["src/c.ts", "Lines 1-7 repeat src/a.ts:1-7, 77 tokens"],
      [".chaperone.json", "allow entry for src/b.ts and src/c.ts no longer matches a copy. Remove it from the allow list."],
    ]);
  });
});

describe("repeated code with --since", () => {
  test("reports a copy only when one of its files changed, but compares every file", async () => {
    const cwd = makeProject({ "src/a.ts": stats("a"), "src/b.ts": stats("b"), "src/c.tsx": header("C"), "src/d.tsx": header("D") });
    const context = createRuleContext(cwd, [], { changedFiles: new Set(["src/b.ts"]) });
    const result = await findRepeatedCode(rule(), { cwd, ...OPTIONS, context });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.locations), [["src/a.ts:1-7", "src/b.ts:1-7"]]);
  });
});

describe("repeated code performance", () => {
  test("2,000 files of 30 lines are compared in well under a few seconds", () => {
    const sources: Array<{ path: string; content: string }> = [];
    for (let index = 0; index < 2000; index++) {
      const lines = [`import { helper${index % 13} } from "./helpers";`, ""];
      for (let part = 0; part < 6; part++) {
        lines.push(
          `export function part${index}_${part}(input: number): number {`,
          `  const scaled = input * ${index * 7 + part} + helper${(index + part) % 13}(${part});`,
          `  return scaled > ${index} ? scaled - ${part} : scaled + ${index % 17};`,
          "}",
          ""
        );
      }
      sources.push({ path: `src/f${String(index).padStart(4, "0")}.ts`, content: lines.join("\n") });
    }
    // Two real copies hidden in the crowd
    sources.push({ path: "src/x-copy-a.ts", content: stats("copyA") }, { path: "src/x-copy-b.ts", content: stats("copyB") });
    sources.push({ path: "src/y-copy-c.tsx", content: header("CopyC") }, { path: "src/y-copy-d.tsx", content: header("CopyD") });

    const started = performance.now();
    const clones = clonesIn(sources, { minTokens: 50, minLines: 5 });
    const elapsed = performance.now() - started;

    assert.deepStrictEqual(clones.map((clone) => clone.second.file), ["src/x-copy-b.ts", "src/y-copy-d.tsx"]);
    assert.ok(elapsed < 3000);
  });
});

describe("repeated code validation", () => {
  const base = { type: "no-repeats", of: "code", id: "d", severity: "error", files: "src/**" };
  const diagnostics = (extra: Record<string, unknown>) => validateRule({ ...base, ...extra }, "c", []).diagnostics;

  test("a valid rule has no diagnostics", () => {
    assert.deepStrictEqual(diagnostics({ minTokens: 100, minLines: 5, allow: [{ files: ["a.ts", "b.ts"], reason: "why" }] }), []);
  });

  test("an allow entry names exactly two files and a reason", () => {
    assert.strictEqual(diagnostics({ allow: [{ files: ["a.ts"], reason: "x" }] })[0]!.message, '"allow[0].files" must name exactly two files');
    assert.strictEqual(diagnostics({ allow: [{ files: ["a.ts", "b.ts"] }] })[0]!.message, 'missing required field "allow[0].reason"');
    assert.ok(diagnostics({ allow: [{ files: ["a.ts", "src/{b"], reason: "x" }] })[0]!.message.includes('"allow[0].files[1]" is not a valid glob'));
  });

  test("unknown fields are warnings with a suggestion, bad limits are errors", () => {
    const [warning] = diagnostics({ minToken: 50 });
    assertMatchObject(warning, { level: "warning" });
    assert.ok(warning!.message.includes('did you mean "minTokens"?'));
    assert.strictEqual(diagnostics({ minLines: 0 })[0]!.message, '"minLines" must be at least 1');
  });
});
