import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createTextFinder } from "./text-finder.ts";

function found(texts: string[], content: string): string[] {
  return createTextFinder(texts)(content).map((place) => texts[place]!).sort();
}

describe("createTextFinder", () => {
  test("finds the texts that are there, each once", () => {
    assert.deepStrictEqual(found(["fetch", "axios", "import"], "import a;\nimport b;\nfetch(a)"), ["fetch", "import"]);
    assert.deepStrictEqual(found(["fetch"], ""), []);
    assert.deepStrictEqual(found([], "anything"), []);
  });

  test("a text inside another, and at the end of another", () => {
    assert.deepStrictEqual(found(["he", "she", "hers", "his"], "ushers"), ["he", "hers", "she"]);
    assert.deepStrictEqual(found(["abcd", "bc"], "abcx"), ["bc"]);
    assert.deepStrictEqual(found(["abcd", "bc", "c"], "abcd"), ["abcd", "bc", "c"]);
  });

  test("goes on from what it has already seen", () => {
    assert.deepStrictEqual(found(["aab"], "aaab"), ["aab"]);
    assert.deepStrictEqual(found(["ababc"], "abababc"), ["ababc"]);
    assert.deepStrictEqual(found(["abcab", "cabd"], "abcabd"), ["abcab", "cabd"]);
  });

  test("a character that is in no text starts over", () => {
    assert.deepStrictEqual(found(["ab"], "a-b"), []);
    assert.deepStrictEqual(found(["ab"], "aśb"), []);
    assert.deepStrictEqual(found(["ść", "😀!"], "gość 😀!"), ["ść", "😀!"].sort());
  });

  test("says the same as looking for every text on its own", () => {
    // Every text of up to four of these letters, in a content that has some of them
    const letters = ["a", "b", "c"];
    let texts = [""];
    const all: string[] = [];
    for (let length = 1; length <= 4; length++) {
      texts = texts.flatMap((text) => letters.map((letter) => text + letter));
      all.push(...texts);
    }
    const find = createTextFinder(all);
    for (const content of ["", "abc", "aabbcc", "abcabcaab", "cbacba-cab", "aaaaa", "bacabbacca"]) {
      assert.deepStrictEqual(
        find(content).map((place) => all[place]!).sort(),
        all.filter((text) => content.includes(text)).sort(),
        content
      );
    }
  });
});
