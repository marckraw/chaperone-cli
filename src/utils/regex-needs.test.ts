import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { neededTexts } from "./regex-needs.ts";

function needs(cases: readonly (readonly [RegExp, string[][]])[]): void {
  for (const [regex, expected] of cases) assert.deepStrictEqual(neededTexts(regex), expected, String(regex));
}

describe("neededTexts", () => {
  test("text between things that can be anything", () => {
    needs([
      [/\bfetch\s*\(/, [["fetch"]]],
      [/^import .* from "lodash"$/m, [["import "], [' from "lodash"']]],
      [/console\.log/, [["console.log"]]],
    ]);
  });

  test("alternatives: one of them, and nothing when one of them is unknown", () => {
    needs([
      [/foo|bar/, [["foo", "bar"]]],
      [/(?:foo|bar)baz/, [["foobaz", "barbaz"]]],
      [/foo\w+|\w+bar/, [["foo", "bar"]]],
      [/foo|\w+/, []],
      [/foo|/, []],
      // Each has two lists: the longer text is the better one to look for
      [/ab\w+long|other\w+cd/, [["long", "other"]]],
    ]);
  });

  test("optional and repeated parts", () => {
    needs([
      [/https?:\/\//, [["http://", "https://"]]],
      [/ab(?:cd)*ef/, [["ab"], ["ef"]]],
      [/ab(?:cd){0,2}ef/, [["ab"], ["ef"]]],
      [/fo+bar/, [["fo"], ["bar"]]],
      [/<{3}/, [["<<<"]]],
      [/a{2,}b/, [["aa"]]],
      [/a{2,3}?b/, [["aa"]]],
      [/(?:foo\w*)+/, [["foo"]]],
      [/(?:foo){0}bar/, [["bar"]]],
      [/a{100}/, [["aaaaaaaa"]]],
      [/ab{,2}/, [["ab{,2}"]]],
    ]);
  });

  test("groups, with and without a name", () => {
    needs([
      [/(foo)(?:bar)(?<name>baz)/, [["foobarbaz"]]],
      [/(ab)\1cd/, [["ab"], ["cd"]]],
    ]);
  });

  test("lookaheads and lookbehinds take no text, and need what they ask for", () => {
    needs([
      [/foo(?=bar)/, [["bar"], ["foo"]]],
      [/(?<=foo)bar/, [["foo"], ["bar"]]],
      [/foo(?!bar)baz/, [["foobaz"]]],
      [/(?<!no)thing/, [["thing"]]],
      [/(?!(?=foo))bar/, [["bar"]]],
      [/(?=foo)?bar/, [["bar"]]],
    ]);
  });

  test("sets of a few characters are written out, others are anything", () => {
    needs([
      [/[Ff]oo/, [["Foo", "foo"]]],
      [/#[ab]{2}/, [["#aa", "#ab", "#ba", "#bb"]]],
      [/v[1-3]\.x/, [["v1.x", "v2.x", "v3.x"]]],
      [/[\]\-]x/, [["-x", "]x"]]],
      [/[^a]bc/, [["bc"]]],
      [/[^]bc/, [["bc"]]],
      [/[\w]bc/, [["bc"]]],
      [/[\s]bc/, [["bc"]]],
      [/[aś]bc/, [["bc"]]],
      [/[\u0061]bc/, [["bc"]]],
    ]);
  });

  test("escapes", () => {
    needs([
      [/a\.b\/c\$/, [["a.b/c$"]]],
      [/a\nb\tc/, [["a\nb\tc"]]],
      [/ab\x63de/, [["ab"], ["de"]]],
      [/ab\u0063de/, [["ab"], ["de"]]],
      [/ab\u{63}de/u, [["ab"], ["de"]]],
      [/ab\p{L}de/u, [["ab"], ["de"]]],
    ]);
  });

  test("beyond ASCII is anything, also half of a character that takes two places", () => {
    needs([
      [/abśde/, [["ab"], ["de"]]],
      [/ab😀?de/u, [["ab"], ["de"]]],
      [/ab😀?de/, [["ab"], ["de"]]],
    ]);
  });

  test("nothing is certain about a single character, other flags, and what it doesn't know", () => {
    needs([
      [/a/, []],
      [/\w+/, []],
      [/foo/i, []],
      [/foo/v, []],
      [/(?<n>foo)\k<n>/, []],
      [new RegExp("(?i:foo)bar"), []],
      [new RegExp("foo\\cAbar"), []],
      [new RegExp("foo\\p{L}bar"), []],
      [new RegExp(""), []],
    ]);
  });

  test("a part with very many texts isn't joined to what is around it", () => {
    const many = Array.from({ length: 200 }, (_, index) => `w${index}`);
    assert.deepStrictEqual(neededTexts(new RegExp(`foo(?:${many.join("|")})bar`)), [many, ["foo"], ["bar"]]);
  });
});

/** A text that a regex matches without one of the texts it needs would be a problem nobody sees. */
describe("neededTexts never asks for a text that a match can do without", () => {
  const ATOMS = ["a", "b", "ab", "ca", "\\.", "\\(", "\\n", " ", ".", "\\w", "\\s", "\\d", "[ab]", "[^a]", "[\\]a]", "[^]", "[]", "[a-c1]", "\\x61", "\\u0062", "ś", "😀", "\\/"];
  const EDGES = ["\\b", "\\B", "^", "$"];
  const OPENINGS = ["(", "(?:", "(?:", "(?=", "(?!", "(?<=", "(?<!"];
  const TIMES = ["*", "+", "?", "{2}", "{0,1}", "{1,}", "{0}", "{1}", "{2,3}", "*?", "+?", "??"];
  const LETTERS = ["a", "b", "c", "a", "b", "c", "1", ".", "(", "\n", " ", "ś", "😀", "/"];

  for (const seed of [1, 2, 3]) {
    test(`random regexes and texts, seed ${seed}`, () => {
      let state = seed;
      const random = (): number => {
        state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
        return (state >>> 8) / 0x800000;
      };
      const pick = (from: readonly string[]): string => from[Math.floor(random() * from.length)]!;
      const regexSource = (depth: number): string => {
        let source = "";
        for (let parts = 1 + Math.floor(random() * 4); parts > 0; parts--) {
          const kind = random();
          if (kind < 0.1) {
            source += pick(EDGES);
            continue;
          }
          const opening = depth > 0 && kind < 0.5 ? pick(OPENINGS) : null;
          source += opening ? `${opening}${regexSource(depth - 1)}${random() < 0.5 ? `|${regexSource(depth - 1)}` : ""})` : pick(ATOMS);
          if (!/[=!]$/.test(opening ?? "") && random() < 0.35) source += pick(TIMES);
        }
        return source;
      };

      let certain = 0;
      let matched = 0;
      for (let round = 0; round < 4000; round++) {
        const regex = new RegExp(regexSource(3), pick(["m", "", "u", "s"]));
        const lists = neededTexts(regex);
        if (lists.length === 0) continue;
        certain++;
        for (let tries = 0; tries < 25; tries++) {
          const text = Array.from({ length: Math.floor(random() * 14) }, () => pick(LETTERS)).join("");
          if (!regex.test(text)) continue;
          matched++;
          for (const list of lists) {
            assert.ok(list.some((one) => text.includes(one)), `${String(regex)} matches ${JSON.stringify(text)} without any of ${JSON.stringify(list)}`);
          }
        }
      }
      // Without these, the test would pass by never trying anything
      assert.ok(certain > 500, `${certain} regexes with a needed text`);
      assert.ok(matched > 500, `${matched} matches`);
    });
  }
});
