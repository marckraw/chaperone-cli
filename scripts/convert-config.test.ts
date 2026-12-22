import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { validateRule } from "../src/check/config-schema.ts";
import { convertConfigFile, convertRule } from "./convert-config.ts";

const base = { id: "r", severity: "error", files: "src/**/*.ts", message: "No" };

/** The rules after, which must all be valid. */
function converted(rule: Record<string, unknown>): { rules: Record<string, unknown>[]; notes: string[] } {
  const result = convertRule({ ...base, ...rule });
  for (const one of result.rules) {
    assert.deepEqual(validateRule(one, "c", []).diagnostics.filter((each) => each.level === "error"), [], JSON.stringify(one));
  }
  return result;
}

describe("convertRule", () => {
  test("regex", () => {
    const { rules, notes } = converted({ type: "regex", pattern: "a", mustMatch: false, exclude: ["x"], flags: "i", reportOnce: true });
    assert.deepEqual(rules, [{ ...base, type: "only-in", code: "a", exclude: ["x"], flags: "i", reportOnce: true }]);
    assert.deepEqual(notes, []);
  });

  test("a regex that must match", () => {
    const { rules } = converted({ type: "regex", mustMatch: true, pattern: "^a", flags: "i", in: "file", reportOnce: true });
    assert.deepEqual(rules, [{ ...base, type: "files", has: "^a", flags: "i", in: "file" }]);
  });

  test("file-pairing: the same name with another ending is *, and the rest stays a regex", () => {
    const needs = (files: string, pair: object, rest = {}) => converted({ type: "file-pairing", files, pair, ...rest });
    const simple = { ...base, type: "files", files: "src/**/*.pure.ts", needs: "*.pure.test.ts" };
    assert.deepEqual(needs("src/**/*.pure.ts", { from: "\\.pure\\.ts$", to: ".pure.test.ts" }), { rules: [simple], notes: [] });
    assert.deepEqual(needs("src/**/*.pure.ts", { from: "^(.*)\\.pure\\.ts$", to: "$1.pure.test.ts" }, { mustExist: true }).rules, [simple]);

    const folder = { from: "^(skills/[^/]+)/.+$", to: "$1/SKILL.md" };
    assert.deepEqual(needs("skills/**", folder, { requireTransformMatch: false }), { rules: [{ ...base, type: "files", files: "skills/**", needs: folder }], notes: [] });
    // The ending is not all that * leaves out here, so * would be another name
    assert.deepEqual(needs("src/**/*.ts", { from: "\\.pure\\.ts$", to: ".test.ts" }).rules[0]?.["needs"], { from: "\\.pure\\.ts$", to: ".test.ts" });
    assert.equal(needs("src/**/*.ts", { from: "\\.pure\\.ts$", to: ".test.ts" }).notes.length, 1);
  });

  test("retired-path", () => {
    const paths = [{ pattern: "src/hooks/**", reason: "Old", migratedTo: "src/model/" }, { pattern: "src/lib/**" }];
    const { rules } = converted({ type: "retired-path", files: undefined, paths });
    assert.deepEqual(rules[0]?.["gone"], { "src/hooks/**": "Old. Put it in src/model/", "src/lib/**": "" });
  });

  test("forbidden-import: one rule for each message and allowedIn", () => {
    const { rules, notes } = converted({
      type: "forbidden-import",
      includeTypeImports: true,
      restrictions: [
        { source: "^(drizzle-orm|postgres)(/|$)", allowedIn: ["src/db/**"], message: "Use db" },
        { source: "^@acme/", allowedIn: ["src/db/**"], message: "Use db" },
        { source: "^zod(/|$)" },
      ],
      checkPatterns: [{ pattern: "^a", in: "file" }],
    });
    assert.deepEqual(rules, [
      { ...base, type: "only-in", import: ["drizzle-orm", "postgres", "/^@acme//"], allowedIn: ["src/db/**"], includeTypeImports: true, message: "Use db" },
      { ...base, id: "r-2", type: "only-in", import: "zod", includeTypeImports: true },
      { ...base, id: "r-3", type: "only-in", code: "^a", in: "file", flags: "" },
    ]);
    assert.equal(notes.length, 2);
  });

  test("file-contract: what it forbids becomes a rule of its own", () => {
    const { rules, notes } = converted({
      type: "file-contract",
      requiredPatterns: ["a"],
      forbiddenPatterns: ["b", "c"],
      assertions: { mustNotImport: ["react-dom"], maxLines: 9 },
    });
    assert.deepEqual(rules, [
      { ...base, type: "files", has: "a", maxLines: 9 },
      { ...base, id: "r-forbids", type: "only-in", code: ["b", "c"], import: "react-dom", includeTypeImports: true },
    ]);
    assert.equal(notes.length, 1);
    assert.deepEqual(converted({ type: "file-contract", forbiddenPatterns: ["b"] }).rules, [{ ...base, type: "only-in", code: "b" }]);
  });

  test("file-contract: what it requires", () => {
    const has = (rule: object) => converted({ type: "file-contract", files: "src/**/*.validation.ts", ...rule }).rules[0]?.["has"];
    assert.deepEqual(has({ requiredPatterns: ["a"], requiredAnyPatterns: ["b", "c"] }), ["a", "(?:b|c)"]);
    assert.equal(has({ assertions: { mustExportDefault: true, mustBeModule: false } }), "\\bexport\\s+default\\b");
    const captureFromPath = { pattern: "([^/]+)\\.validation\\.ts$", group: 1 };
    assert.equal(has({ captureFromPath, templatedRequiredPatterns: ["id: {{capture}}"] }), "id: {{name}}");
    assert.equal(converted({ type: "file-contract", requiredPatterns: ["^a"] }).rules[0]?.["flags"], "");
  });

  test("leaves what has no replacement, and says so", () => {
    for (const rule of [
      { ...base, type: "file-contract", assertions: { minLines: 3 } },
      { ...base, type: "file-contract", captureFromPath: { pattern: "^src/([^/]+)/" }, templatedRequiredPatterns: ["{{capture}}"] },
      { ...base, type: "file-pairing", pair: { from: "a", to: "b" }, mustExist: false },
    ]) {
      const { rules, notes } = convertRule(rule);
      assert.deepEqual(rules, [rule]);
      assert.match(notes[0] ?? "", /^r: not converted, write it by hand: /);
    }
  });

  test("duplicate-code, repeated-literal and unique-capture", () => {
    const allow = [{ files: ["a.ts", "b.ts"], reason: "x" }];
    assert.deepEqual(converted({ type: "duplicate-code", minTokens: 50, allow }).rules, [{ ...base, type: "no-repeats", of: "code", minTokens: 50, allow }]);

    const literal = { literalPattern: "a.*", contextPattern: "cn\\(", contextFiles: ["b"], maxOccurrences: 3, allow: [{ literal: "a b", reason: "x" }] };
    assert.deepEqual(converted({ type: "repeated-literal", ...literal }).rules, [
      { ...base, type: "no-repeats", of: "strings", matching: "a.*", within: "cn\\(", withinFiles: ["b"], max: 3, allow: [{ string: "a b", reason: "x" }] },
    ]);

    const names = (capture: object) => converted({ type: "unique-capture", capture });
    const key = (pattern: string) => ({ rules: [{ ...base, type: "no-repeats", of: "names", key: pattern }], notes: [] });
    assert.deepEqual(names({ pattern: "^(\\d{4})_", source: "basename" }), key("^(\\d{4})_"));
    assert.deepEqual(names({ pattern: "([^/]+)\\.ts$" }), key("([^/]+)\\.ts$"));
    for (const capture of [{ pattern: "adr/(\\d+)" }, { pattern: "^(\\d+)" }, { pattern: "(.+)\\.ts$" }, { pattern: "((a))$", group: 2 }]) {
      assert.match(convertRule({ ...base, type: "unique-capture", capture }).notes[0] ?? "", /not converted, write it by hand/, JSON.stringify(capture));
    }
  });

  test("package-fields: a pattern for one text becomes that text", () => {
    const { rules } = converted({
      type: "package-fields",
      requiredFields: ["name", "scripts.test"],
      forbiddenFields: ["private"],
      fieldPatterns: { "scripts.test": "^node --test 'a/\\*\\.ts'$", main: "^dist/", bin: "^a|b$", path: "^/a/$" },
    });
    assert.deepEqual(rules[0]?.["fields"], {
      name: true,
      "scripts.test": "node --test 'a/*.ts'",
      main: "/^dist//",
      bin: "/^a|b$/",
      path: "/^/a/$/",
      private: false,
    });
  });

  test("import-boundary and public-api", () => {
    const layers = { a: { files: "a/**", allowImportsFrom: [] }, b: { files: "b/**", allowImportsFrom: ["a"] } };
    assert.deepEqual(converted({ type: "import-boundary", files: undefined, layers }).rules[0]?.["layers"], {
      a: { files: "a/**", mayUse: [] },
      b: { files: "b/**", mayUse: ["a"] },
    });
    const api = { type: "public-api", modules: "src/**/features/*", barrelFile: "index.ts", allowSameModule: true };
    assert.deepEqual(converted(api), { rules: [{ ...base, type: "layers", layers: { features: { modules: "src/**/features/*" } } }], notes: [] });
    const other = converted({ ...api, barrelFile: "public.ts", allowSameModule: false });
    assert.deepEqual(other.rules[0]?.["layers"], { features: { modules: "src/**/features/*", entry: "public.ts" } });
    assert.equal(other.notes.length, 1);
    assert.deepEqual(convertRule({ id: "r", type: "public-api", disabled: true }).rules, [{ id: "r", type: "layers", disabled: true }]);
  });

  test("leaves other rules, and converted ones, as they are", () => {
    for (const rule of [{ ...base, type: "files", has: "a" }, { ...base, type: "only-in", code: "a" }]) {
      assert.deepEqual(convertRule(rule).rules, [rule]);
    }
  });
});

test("convertConfigFile rewrites the config and the local files it extends", () => {
  const folder = mkdtempSync(join(tmpdir(), "convert-config-"));
  try {
    const rule = { ...base, type: "regex", pattern: "a" };
    writeFileSync(join(folder, "a.json"), JSON.stringify({ extends: ["./b.json", "preset:react"], rules: { custom: [rule] } }));
    writeFileSync(join(folder, "b.json"), JSON.stringify({ extends: "./a.json", rules: { custom: [rule] } }));
    convertConfigFile(join(folder, "a.json"));
    writeFileSync(join(folder, "c.json"), JSON.stringify({ version: "1.0.0", rules: { custom: [{ type: "command", severity: "error", id: "c" }] } }, null, 2));
    const untouched = readFileSync(join(folder, "c.json"), "utf8");
    convertConfigFile(join(folder, "c.json"));
    assert.equal(readFileSync(join(folder, "c.json"), "utf8"), `${untouched}\n`);
    for (const name of ["a.json", "b.json"]) assert.match(readFileSync(join(folder, name), "utf8"), /"type": "only-in"/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
