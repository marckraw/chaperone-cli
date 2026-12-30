import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { countLines, createLineIndex, nonEmptyMatches, truncate } from "./text.ts";

describe("countLines", () => {
  test("does not count the trailing newline as a line", () => {
    assert.strictEqual(countLines("a\nb\nc\n"), 3);
    assert.strictEqual(countLines("a\nb\nc"), 3);
    assert.strictEqual(countLines(""), 0);
    assert.strictEqual(countLines("\n"), 1);
    assert.strictEqual(countLines("a\r\nb\r\n"), 2);
  });
});

describe("createLineIndex", () => {
  test("maps offsets to lines and columns", () => {
    const content = "ab\ncd\n\nef";
    const index = createLineIndex(content);
    assert.strictEqual(index.lineAt(0), 1);
    assert.strictEqual(index.lineAt(3), 2);
    assert.strictEqual(index.columnAt(4), 2);
    assert.strictEqual(index.lineAt(content.indexOf("e")), 4);
    assert.strictEqual(index.line(2), "cd");
    assert.strictEqual(index.line(3), "");
  });

  test("answers any question first", () => {
    const content = "ab\ncd\n\nef";
    assert.strictEqual(createLineIndex(content).lineCount, 4);
    assert.strictEqual(createLineIndex(content).columnAt(4), 2);
    assert.strictEqual(createLineIndex(content).line(4), "ef");
  });

  test("reads the text once, and only when asked", (t) => {
    const read = t.mock.method(String.prototype, "indexOf");
    const index = createLineIndex("ab\ncd\n");
    const before = read.mock.callCount();
    index.lineAt(4);
    const first = read.mock.callCount();
    index.line(2);
    index.columnAt(1);
    const after = read.mock.callCount();
    read.mock.restore();
    assert.strictEqual(before, 0);
    assert.ok(first > 0);
    assert.strictEqual(after, first);
  });
});

describe("nonEmptyMatches", () => {
  test("skips zero-length matches without looping forever", () => {
    const matches = [...nonEmptyMatches("a TODO b TODO", /TODO|/g)].map((match) => match.index);
    assert.deepStrictEqual(matches, [2, 9]);
  });

  test("handles unicode surrogate pairs with the u flag", () => {
    assert.deepStrictEqual([...nonEmptyMatches("😀x😀", /x|(?:)/gu)].map((match) => match[0]), ["x"]);
  });

  test("requires a global regex", () => {
    assert.throws(() => [...nonEmptyMatches("a", /a/)], { message: /global/ });
  });
});

describe("truncate", () => {
  test("shortens long text", () => {
    assert.strictEqual(truncate("abcdef", 4), "abc…");
    assert.strictEqual(truncate("abc", 4), "abc");
  });
});
