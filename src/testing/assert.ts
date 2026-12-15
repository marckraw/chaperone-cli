/**
 * Assertions node:assert does not have.
 */

import assert from "node:assert/strict";

/**
 * `actual` has every property `expected` names, with equal values, at every depth; other properties
 * are ignored. Arrays must have the same length, element by element (as Jest's `toMatchObject`;
 * node's `partialDeepStrictEqual` would let `[1, 2, 3]` match `[1, 2]`). A failure shows the diff
 * between `expected` and the part of `actual` it describes.
 */
export function assertMatchObject(actual: unknown, expected: unknown): void {
  assert.deepStrictEqual(project(actual, expected), expected);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** The part of `actual` that `expected` describes, shaped like `expected` where they agree. */
// oxlint-disable-next-line quality/no-unknown-returns -- it mirrors any value a test asserts on, whose type the assertion is there to check
function project(actual: unknown, expected: unknown): unknown {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    return actual.map((item: unknown, index) => (index < expected.length ? project(item, expected[index]) : item));
  }
  if (isPlainObject(expected) && typeof actual === "object" && actual !== null && !Array.isArray(actual)) {
    const projected: Record<string, unknown> = {};
    for (const key of Object.keys(expected)) {
      if (key in actual) projected[key] = project(Reflect.get(actual, key), expected[key]);
    }
    return projected;
  }
  return actual;
}
