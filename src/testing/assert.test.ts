import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assertMatchObject } from "./assert.ts";

class Point {
  x = 1;
  y = 2;
}

describe("assertMatchObject", () => {
  test("ignores properties the expected object does not name, at every depth", () => {
    assertMatchObject({ a: 1, b: { c: 2, d: 3 }, e: 4 }, { b: { c: 2 } });
    assertMatchObject([{ id: 1, extra: true }], [{ id: 1 }]);
    assertMatchObject(new Point(), { x: 1 });
  });

  test("fails on a different value, a missing property or a different array length", () => {
    assert.throws(() => assertMatchObject({ a: 1 }, { a: 2 }));
    assert.throws(() => assertMatchObject({ a: 1 }, { b: 1 }));
    assert.throws(() => assertMatchObject({ list: [1, 2, 3] }, { list: [1, 2] }));
    assert.throws(() => assertMatchObject({ list: [1] }, { list: [1, 2] }));
    assert.throws(() => assertMatchObject(null, { a: 1 }));
  });
});
