import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assertMatchObject } from "../testing/assert.ts";
import { setDefaultInConfigText, setPinInConfigText } from "./config-text.ts";

describe("setDefaultInConfigText (the machine config file)", () => {
  test("creates the file's content when there is none", () => {
    assert.deepStrictEqual(setDefaultInConfigText(null, "0.7.1"), {
      text: '{\n  "defaultVersion": "0.7.1"\n}\n',
      previous: undefined,
      replacedKey: null,
      removed: [],
      unchanged: false,
    });
  });

  test("keeps every other field, in the file's own indentation", () => {
    const text = '{\n    "someOtherSetting": { "keep": [1, 2] },\n    "defaultVersion": "0.6.0"\n}\n';
    const edit = setDefaultInConfigText(text, "0.7.1");
    assert.strictEqual(edit.text, '{\n    "someOtherSetting": {\n        "keep": [\n            1,\n            2\n        ]\n    },\n    "defaultVersion": "0.7.1"\n}\n');
    assert.strictEqual(edit.previous, "0.6.0");
    assert.deepStrictEqual(JSON.parse(setDefaultInConfigText('{"a":1}', "0.7.1").text), { defaultVersion: "0.7.1", a: 1 });
  });

  test("replaces a misspelled field when the real one is missing", () => {
    const edit = setDefaultInConfigText('{ "a": 1, "default_version": "0.6.0" }', "0.7.1");
    assert.deepStrictEqual(JSON.parse(edit.text), { a: 1, defaultVersion: "0.7.1" });
    assert.deepStrictEqual(Object.keys(JSON.parse(edit.text)), ["a", "defaultVersion"]);
    assert.strictEqual(edit.replacedKey, "default_version");
  });

  test("leaves the file alone when it already says this", () => {
    const text = '{"defaultVersion":"0.7.1"}';
    assertMatchObject(setDefaultInConfigText(text, "0.7.1"), { text, unchanged: true });
  });

  test("clearing removes the field and its misspellings, and keeps the rest", () => {
    const edit = setDefaultInConfigText('{\n  "defaultVersion": "0.7.1",\n  "default_version": "0.6.0",\n  "a": 1\n}\n', null);
    assert.strictEqual(edit.text, '{\n  "a": 1\n}\n');
    assert.deepStrictEqual(edit.removed, ["defaultVersion", "default_version"]);
    assert.strictEqual(edit.previous, "0.7.1");

    const nothing = setDefaultInConfigText('{ "a": 1 }', null);
    assertMatchObject(nothing, { text: '{ "a": 1 }', removed: [], unchanged: true });
  });

  test("keeps a __proto__ key as data", () => {
    const edit = setDefaultInConfigText('{ "__proto__": { "x": 1 } }', "0.7.1");
    assert.ok(edit.text.includes('"__proto__"'));
  });

  test("throws on invalid JSON or a file that is not an object", () => {
    assert.throws(() => setDefaultInConfigText("{ nope", "0.7.1"), SyntaxError);
    assert.throws(() => setDefaultInConfigText("[]", null), { message: /not a JSON object/ });
  });
});

describe("setPinInConfigText", () => {
  test("adds the pin as the first key, in the file's own indentation", () => {
    const text = '{\n    "version": "1.0.0",\n    "rules": { "custom": [] }\n}\n';
    assert.strictEqual(setPinInConfigText(text, "0.10.0").text, '{\n    "chaperoneVersion": "0.10.0",\n    "version": "1.0.0",\n    "rules": { "custom": [] }\n}\n');
  });

  test("goes after $schema", () => {
    const text = '{\n  "$schema": "./schema.json",\n  "version": "1.0.0"\n}\n';
    assert.strictEqual(setPinInConfigText(text, "0.10.0").text, '{\n  "$schema": "./schema.json",\n  "chaperoneVersion": "0.10.0",\n  "version": "1.0.0"\n}\n');
    assert.strictEqual(setPinInConfigText('{ "$schema": "x" }', "0.10.0").text, '{ "$schema": "x", "chaperoneVersion": "0.10.0" }');
  });

  test("replaces an existing pin in place, keeping everything else byte for byte", () => {
    const text = '{\n  "version": "1.0.0",\n  "chaperoneVersion":"0.8.0" ,\n  "exclude": ["a"]\n}';
    const edit = setPinInConfigText(text, "0.10.0");
    assert.strictEqual(edit.text, '{\n  "version": "1.0.0",\n  "chaperoneVersion": "0.10.0" ,\n  "exclude": ["a"]\n}');
    assert.strictEqual(edit.previous, "0.8.0");
    assert.strictEqual(edit.replacedKey, null);
  });

  test("replaces a pin of the wrong type", () => {
    assert.strictEqual(setPinInConfigText('{"chaperoneVersion": 0.9, "version": "1.0.0"}', "0.9.0").text, '{"chaperoneVersion": "0.9.0", "version": "1.0.0"}');
  });

  test("fixes a misspelled pin key", () => {
    const edit = setPinInConfigText('{\n  "chaperone_version": "0.8.0",\n  "version": "1.0.0"\n}\n', "0.10.0");
    assert.strictEqual(edit.text, '{\n  "chaperoneVersion": "0.10.0",\n  "version": "1.0.0"\n}\n');
    assert.strictEqual(edit.replacedKey, "chaperone_version");
  });

  test("leaves nested keys and strings that look like the pin alone", () => {
    const text = JSON.stringify(
      { version: "1.0.0", project: { chaperoneVersion: "x" }, rules: { custom: [{ message: '"chaperoneVersion": "1.0.0"' }] } },
      null,
      2
    );
    const edited = JSON.parse(setPinInConfigText(text, "0.10.0").text);
    assert.strictEqual(edited.chaperoneVersion, "0.10.0");
    assert.deepStrictEqual(edited.project, { chaperoneVersion: "x" });
    assert.strictEqual(edited.rules.custom[0].message, '"chaperoneVersion": "1.0.0"');
  });

  test("handles an empty object and minified JSON", () => {
    assert.deepStrictEqual(JSON.parse(setPinInConfigText("{}", "0.10.0").text), { chaperoneVersion: "0.10.0" });
    assert.strictEqual(setPinInConfigText('{"version":"1.0.0"}', "0.10.0").text, '{"chaperoneVersion": "0.10.0","version":"1.0.0"}');
  });

  test("returns the same text when the pin is already there", () => {
    const text = '{\n  "chaperoneVersion": "0.10.0"\n}\n';
    assert.strictEqual(setPinInConfigText(text, "0.10.0").text, text);
  });

  test("throws on invalid JSON or a config that is not an object", () => {
    assert.throws(() => setPinInConfigText("{ nope", "0.10.0"));
    assert.throws(() => setPinInConfigText("[]", "0.10.0"), { message: /not a JSON object/ });
  });
});
