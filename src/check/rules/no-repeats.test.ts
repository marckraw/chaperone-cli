import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { validateRule } from "../config-schema.ts";

describe("no-repeats validation", () => {
  const messages = (rule: object) =>
    validateRule({ type: "no-repeats", id: "r", severity: "error", files: "src/**", ...rule }, "c", []).diagnostics.map(
      ({ level, message }) => `${level}: ${message}`
    );

  test("each kind takes its own options", () => {
    assert.deepEqual(messages({ of: "code", minTokens: 50, minLines: 3 }), []);
    assert.deepEqual(messages({ of: "strings", minTokens: 4, max: 1 }), []);
    assert.deepEqual(messages({ of: "names", key: "^\\d+" }), []);
  });

  test("an option of another kind is an error, not ignored", () => {
    assert.deepEqual(messages({ of: "code", max: 3 }), ['error: "max" is only for "of": "strings"']);
    assert.deepEqual(messages({ of: "names", key: "a", minTokens: 3 }), ['error: "minTokens" is only for "of": "code" or "strings"']);
  });

  test("says what of can be", () => {
    assert.match(messages({})[0] ?? "", /missing required field "of"/);
    assert.match(messages({ of: "string" })[0] ?? "", /"code", "strings", "names"/);
    assert.match(messages({ of: "names" })[0] ?? "", /missing required field "key"/);
  });
});
