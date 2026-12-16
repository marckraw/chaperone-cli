import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assertMatchObject } from "../testing/assert.ts";
import {
  checkPinValue,
  defaultFromConfigText,
  defaultFromEnv,
  formatPinHint,
  isMisspelledDefaultKey,
  isMisspelledPinKey,
  normalizeVersion,
  readPin,
  shouldShowPinHint,
  type PinState,
} from "./pin.ts";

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
    assert.ok(String((!checkPinValue("0.9.x").ok && (checkPinValue("0.9.x") as { message: string }).message)).includes("not a range"));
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

  test('"latest" and empty values point at chaperone pin', () => {
    for (const input of ["latest", "", "*"]) {
      const check = checkPinValue(input);
      assert.ok(String((!check.ok && check.message)).includes('run "chaperone pin"'));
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

describe("the hint to pin", () => {
  const none: PinState = { kind: "none" };
  const base = { pin: none, hasConfig: true, format: "text", quiet: false, stderrIsTTY: true };

  test("shows after a text report on a terminal when the config pins nothing", () => {
    assert.strictEqual(shouldShowPinHint(base), true);
  });

  test("stays quiet for machine output, --quiet, pipes, pinned configs and missing configs", () => {
    assert.strictEqual(shouldShowPinHint({ ...base, format: "json" }), false);
    assert.strictEqual(shouldShowPinHint({ ...base, format: "ai" }), false);
    assert.strictEqual(shouldShowPinHint({ ...base, quiet: true }), false);
    assert.strictEqual(shouldShowPinHint({ ...base, stderrIsTTY: false }), false);
    assert.strictEqual(shouldShowPinHint({ ...base, hasConfig: false }), false);
    assert.strictEqual(shouldShowPinHint({ ...base, pin: { kind: "pinned", version: "0.9.0" } }), false);
    assert.strictEqual(shouldShowPinHint({ ...base, pin: { kind: "invalid", message: "x" } }), false);
  });

  test("is one line naming the command and the field", () => {
    const hint = formatPinHint("0.10.0", ".chaperone.json");
    assert.strictEqual(hint, 'Tip: pin Chaperone for this repository with "chaperone pin" (writes "chaperoneVersion": "0.10.0" to .chaperone.json).');
    assert.ok(!hint.includes("\n"));
  });

  test("names the machine default when it chose the version, and the version to pin", () => {
    const file = formatPinHint("0.10.1", ".chaperone.json", { origin: { kind: "file", label: "~/.config/chaperone/config.json" } });
    assert.strictEqual(file, 'Tip: this repository runs the machine default (Chaperone 0.10.1, in ~/.config/chaperone/config.json); pin it with "chaperone pin 0.10.1" (writes "chaperoneVersion": "0.10.1" to .chaperone.json).');
    const env = formatPinHint("0.10.1", ".chaperone.json", { origin: { kind: "env" } });
    assert.ok(env.includes("(Chaperone 0.10.1, from CHAPERONE_DEFAULT_VERSION)"));
    assert.ok(!env.includes("\n"));
  });
});

describe("defaultFromEnv: CHAPERONE_DEFAULT_VERSION", () => {
  test("unset or empty: the config file decides", () => {
    assert.strictEqual(defaultFromEnv(undefined), null);
    assert.strictEqual(defaultFromEnv(""), null);
  });

  test("an exact version, with or without a leading v", () => {
    assert.deepStrictEqual(defaultFromEnv("0.7.1"), { kind: "set", version: "0.7.1", origin: { kind: "env" } });
    assert.deepStrictEqual(defaultFromEnv("v0.7.1"), { kind: "set", version: "0.7.1", origin: { kind: "env" } });
  });

  test("anything else is invalid, by the pin's own parser, naming the variable", () => {
    assert.deepStrictEqual(defaultFromEnv("latest"), {
      kind: "invalid",
      message: 'CHAPERONE_DEFAULT_VERSION must be an exact version, such as "0.10.0" (got "latest")',
      origin: { kind: "env" },
    });
    const range = defaultFromEnv("^0.7");
    assert.strictEqual(range?.kind === "invalid" && range.message, 'CHAPERONE_DEFAULT_VERSION must be an exact version, such as "0.10.0", not a range (got "^0.7") (did you mean "0.7.0"?)');
    assert.strictEqual(defaultFromEnv(" ")?.kind, "invalid");
  });
});

describe("defaultFromConfigText: the machine config file", () => {
  const label = "~/.config/chaperone/config.json";
  const origin = { kind: "file", label } as const;
  const read = (config: unknown) => defaultFromConfigText(JSON.stringify(config), label);
  const message = (config: unknown) => {
    const result = read(config);
    return result.kind === "invalid" ? result.message : null;
  };

  test("no file, or no field: no default", () => {
    assert.deepStrictEqual(defaultFromConfigText(null, label), { kind: "none" });
    assert.deepStrictEqual(read({}), { kind: "none" });
    assert.deepStrictEqual(read({ someOtherSetting: true }), { kind: "none" });
  });

  test("reads defaultVersion, keeping other fields out of it", () => {
    assert.deepStrictEqual(read({ defaultVersion: "v0.7.1", someOtherSetting: true }), { kind: "set", version: "0.7.1", origin });
  });

  test("an invalid value is invalid, with the pin parser's message for the field", () => {
    assert.strictEqual(message({ defaultVersion: "latest" }), '"defaultVersion" must be an exact version, such as "0.10.0" (got "latest")');
    assert.ok(message({ defaultVersion: "~0.7.1" })!.includes('not a range (got "~0.7.1") (did you mean "0.7.1"?)'));
    assert.strictEqual(message({ defaultVersion: 0.7 }), '"defaultVersion" must be a string with an exact version, such as "0.10.0" (got number)');
    assert.ok(message({ defaultVersion: null })!.includes("(got null)"));
  });

  test("a misspelled field, or the project's pin field, sets nothing and is invalid", () => {
    assert.strictEqual(message({ default_version: "0.7.1" }), 'unknown field "default_version" (did you mean "defaultVersion"?): a misspelled machine default sets nothing');
    assert.strictEqual(message({ chaperoneVersion: "0.7.1" }), 'unknown field "chaperoneVersion" (did you mean "defaultVersion"?): "chaperoneVersion" pins a repository, in its own .chaperone.json');
    // The real field wins over a misspelled one
    assert.deepStrictEqual(read({ defaultVersion: "0.7.1", default_version: "0.6.0" }), { kind: "set", version: "0.7.1", origin });
  });

  test("a file that is not a JSON object is invalid, never 'no default'", () => {
    const broken = defaultFromConfigText("{ nope", label);
    assertMatchObject(broken, { kind: "invalid", origin });
    assert.ok(String((broken.kind === "invalid" && broken.message)).startsWith("the file is not valid JSON ("));
    assert.strictEqual(defaultFromConfigText("", label).kind, "invalid");
    assert.strictEqual(message(["0.7.1"]), 'the file must hold a JSON object, such as { "defaultVersion": "0.10.0" }');
    assert.ok(message("0.7.1")!.includes("must hold a JSON object"));
  });
});

describe("isMisspelledDefaultKey", () => {
  test("catches near misses of defaultVersion, and the project's pin field", () => {
    for (const key of ["default_version", "default-version", "DefaultVersion", "defaultversion", "defaultVerison", "defaultVersions", "chaperoneVersion", "chaperone_version"]) {
      assert.strictEqual(isMisspelledDefaultKey(key), true);
    }
  });

  test("leaves the real field and unrelated fields alone", () => {
    for (const key of ["defaultVersion", "version", "default", "defaults", "cacheDir", "$schema", "releasesUrl"]) {
      assert.strictEqual(isMisspelledDefaultKey(key), false);
    }
  });
});
