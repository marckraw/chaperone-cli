import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createPatternFilter } from "./pattern-filter.ts";

const FILES: Record<string, string> = {
  "a.ts": 'import x from "lodash";\nfetch(x);\n',
  "b.ts": 'import x from "./x.ts";\n',
  "c.ts": "",
};
const read = (file: string): string | null => FILES[file] ?? null;

describe("createPatternFilter", () => {
  test("a regex can match only in a file with a text of each of its lists", () => {
    const regexes = [/\bfetch\s*\(/g, /^import .*"lodash"/gm, /axios|fetch/g];
    const filter = createPatternFilter(regexes)(read);
    const where = (regex: RegExp): string[] => Object.keys(FILES).filter(filter(regex));
    assert.deepStrictEqual(regexes.map(where), [["a.ts"], ["a.ts"], ["a.ts"]]);
  });

  test("a regex without a needed text can match anywhere, and so can one it wasn't told of", () => {
    const filter = createPatternFilter([/\w+/g, /fetch/g])(read);
    assert.deepStrictEqual(Object.keys(FILES).filter(filter(/\w+/g)), Object.keys(FILES));
    assert.deepStrictEqual(Object.keys(FILES).filter(filter(/axios/g)), Object.keys(FILES));
    // The same source with other flags is another regex
    assert.deepStrictEqual(Object.keys(FILES).filter(filter(/fetch/gi)), Object.keys(FILES));
  });

  test("reads a file once for all regexes, and only when one is asked about", () => {
    const asked: string[] = [];
    const regexes = [/fetch/g, /axios/g];
    const filter = createPatternFilter(regexes)((file) => {
      asked.push(file);
      return read(file);
    });
    const [first, second] = regexes.map(filter);
    assert.deepStrictEqual(asked, []);
    assert.deepStrictEqual([first!("a.ts"), second!("a.ts"), first!("a.ts")], [true, false, true]);
    assert.deepStrictEqual(asked, ["a.ts"]);
  });

  test("the files of one use don't mix with those of another", () => {
    const filterFor = createPatternFilter([/fetch/g]);
    assert.strictEqual(filterFor(read)(/fetch/g)("a.ts"), true);
    assert.strictEqual(filterFor(() => "axios()")(/fetch/g)("a.ts"), false);
  });

  test("a file that can't be read has no match", () => {
    assert.strictEqual(createPatternFilter([/fetch/g])(() => null)(/fetch/g)("gone.ts"), false);
  });

  test("switches to the shared scan across many patterns without re-reading the file", () => {
    const read: string[] = [];
    const regexes = [
      /fetch/g,
      /axios/g,
      /lodash/g,
      /import/g,
      /(?:aa|bb|cc|dd|ee|ff)/g,
    ];
    const filter = createPatternFilter(regexes)((file) => {
      read.push(file);
      return FILES[file] ?? null;
    });
    const checks = regexes.map(filter);
    assert.deepStrictEqual(
      checks.map((check) => check("a.ts")),
      [true, false, true, true, false]
    );
    assert.deepStrictEqual(read, ["a.ts"]);
  });
});
