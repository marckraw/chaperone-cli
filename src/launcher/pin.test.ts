import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkPinValue, isMisspelledPinKey, normalizeVersion, readPin } from "./pin.ts";

describe("normalizeVersion", () => {
  test("accepts exact versions, with or without a leading v", () => {
    assert.strictEqual(normalizeVersion("0.10.0"), "0.10.0");
    assert.strictEqual(normalizeVersion("v0.10.0"), "0.10.0");
    assert.strictEqual(normalizeVersion("1.2.3-rc.1"), "1.2.3-rc.1");
    assert.strictEqual(normalizeVersion("v10.20.30"), "10.20.30");
  });

  test("rejects ranges, partial versions, build metadata and leading zeros", () => {
    for (const input of ["0.10", "^0.10.0", "~0.10.0", ">=0.10.0", "0.10.x", "latest", "", " 0.10.0", "0.10.0+abc", "01.2.3", "V0.10.0", "0.10.0.1"]) {
      assert.strictEqual(normalizeVersion(input), null);
    }
  });
});

describe("checkPinValue", () => {
  test("returns the bare version", () => {
    assert.deepStrictEqual(checkPinValue("0.9.0"), { ok: true, version: "0.9.0" });
    assert.deepStrictEqual(checkPinValue("v0.9.0"), { ok: true, version: "0.9.0" });
  });

  test("a range is an error with the version it probably meant", () => {
    const check = checkPinValue("^0.9.0");
    assert.strictEqual(check.ok, false);
    assert.strictEqual(!check.ok && check.message, '"chaperoneVersion" must be an exact version, such as "0.10.0", not a range (got "^0.9.0") (did you mean "0.9.0"?)');
    const wildcard = checkPinValue("0.9.x");
    assert.ok(!wildcard.ok && wildcard.message.includes("not a range"));
  });

  test("suggests the closest exact version", () => {
    const suggestion = (input: string) => {
      const check = checkPinValue(input);
      return check.ok ? null : /did you mean "([^"]+)"/.exec(check.message)?.[1] ?? null;
    };
    assert.strictEqual(suggestion("0.9"), "0.9.0");
    assert.strictEqual(suggestion(" 0.9.0 "), "0.9.0");
    assert.strictEqual(suggestion("V0.9.0"), "0.9.0");
    assert.strictEqual(suggestion("0.9.0+build.5"), "0.9.0");
    assert.strictEqual(suggestion("01.2.3"), "1.2.3");
    assert.strictEqual(suggestion(">=0.8"), "0.8.0");
    assert.strictEqual(suggestion("chaperone v0.9.0"), "0.9.0");
    assert.strictEqual(suggestion("nope"), null);
  });

  test('"latest" and empty values point at the chaperone-cli devDependency', () => {
    for (const input of ["latest", "", "*"]) {
      const check = checkPinValue(input);
      assert.ok(!check.ok && check.message.includes("set the version of the chaperone-cli devDependency (package.json or your workspace catalog)"));
    }
  });

  test("a number or other non-string is an error", () => {
    const check = checkPinValue(0.1);
    assert.strictEqual(!check.ok && check.message, '"chaperoneVersion" must be a string with an exact version, such as "0.10.0" (got number)');
    assert.strictEqual(checkPinValue(null).ok, false);
    assert.strictEqual(checkPinValue(["0.9.0"]).ok, false);
  });
});

describe("isMisspelledPinKey", () => {
  test("catches near misses of chaperoneVersion", () => {
    for (const key of ["chaperone_version", "chaperone-version", "ChaperoneVersion", "chaperoneversion", "chaperoneVerison", "chaperoneVersions", "chaperonVersion"]) {
      assert.strictEqual(isMisspelledPinKey(key), true);
    }
  });

  test("leaves the real field and unrelated fields alone", () => {
    for (const key of ["chaperoneVersion", "version", "chaperone", "extends", "rules", "$schema", "description"]) {
      assert.strictEqual(isMisspelledPinKey(key), false);
    }
  });
});

describe("readPin", () => {
  test("no field, no pin", () => {
    assert.deepStrictEqual(readPin({ version: "1.0.0" }), { kind: "none" });
    assert.deepStrictEqual(readPin(null), { kind: "none" });
    assert.deepStrictEqual(readPin([]), { kind: "none" });
  });

  test("a valid field pins its normalized version", () => {
    assert.deepStrictEqual(readPin({ chaperoneVersion: "v0.8.0" }), { kind: "pinned", version: "0.8.0" });
  });

  test("an invalid value or a misspelled key is invalid, never 'no pin'", () => {
    assert.strictEqual(readPin({ chaperoneVersion: "latest" }).kind, "invalid");
    const misspelled = readPin({ chaperone_version: "0.8.0" });
    assert.deepStrictEqual(misspelled, {
      kind: "invalid",
      message: 'unknown field "chaperone_version" (did you mean "chaperoneVersion"?): a misspelled version pin pins nothing',
    });
  });

  test("the real field wins over a misspelled one", () => {
    assert.deepStrictEqual(readPin({ chaperoneVersion: "0.8.0", chaperone_version: "0.7.0" }), { kind: "pinned", version: "0.8.0" });
  });
});
