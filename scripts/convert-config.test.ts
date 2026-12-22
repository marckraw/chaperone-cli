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

  test("a regex that must match becomes a file-contract, and keeps what ^ meant", () => {
    const required = (rule: Record<string, unknown>) => converted({ type: "regex", mustMatch: true, ...rule }).rules[0]?.["requiredPatterns"];
    assert.deepEqual(required({ pattern: "a" }), ["a"]);
    assert.deepEqual(required({ pattern: "^a" }), ["(?m:^a)"]);
    assert.deepEqual(required({ pattern: "^a", flags: "" }), ["^a"]);
    assert.deepEqual(required({ pattern: "[^a]\\$", flags: "im" }), ["(?i:[^a]\\$)"]);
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
      { ...base, type: "file-contract", requiredPatterns: ["a"], assertions: { maxLines: 9 } },
      { ...base, id: "r-forbids", type: "only-in", code: ["b", "c"], import: "react-dom", includeTypeImports: true },
    ]);
    assert.equal(notes.length, 1);
    assert.deepEqual(converted({ type: "file-contract", forbiddenPatterns: ["b"] }).rules, [{ ...base, type: "only-in", code: "b" }]);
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
    for (const rule of [{ ...base, type: "file-contract", requiredPatterns: ["a"] }, { ...base, type: "only-in", code: "a" }]) {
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
