import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { cleanupProjects, makeProject } from "../../../testing/fixtures.ts";
import { validateRule } from "../../config-schema.ts";
import type { RepeatedNamesRule } from "../../types.ts";
import { filesByRepeatedKey, findRepeatedNames } from "./names.ts";
import { createRuleContext } from "../utils/rule-context.ts";

afterEach(cleanupProjects);

const MIGRATIONS: RepeatedNamesRule = {
  type: "no-repeats",
  of: "names",
  id: "migration-numbers",
  severity: "error",
  files: "packages/db/drizzle/*.sql",
  key: "^(\\d{4})_",
  message: "Two migrations share a number: generate yours again after master's",
};

describe("filesByRepeatedKey", () => {
  test("groups the files that share a key, and only those", () => {
    const duplicates = filesByRepeatedKey(
      ["d/0016_meet.sql", "d/0015_mentions.sql", "d/0016_files.sql", "d/notes.sql"],
      "^(\\d{4})_"
    );
    assert.deepStrictEqual([...duplicates], [["0016", ["d/0016_files.sql", "d/0016_meet.sql"]]]);
  });

  test("without a group, the key is all it matched; folders are not part of a file's name", () => {
    const files = ["docs/0007/7-a.md", "docs/0007/7-b.md", "docs/0007/8-c.md"];
    assert.deepStrictEqual([...filesByRepeatedKey(files, "^\\d+").keys()], ["7"]);
    assert.deepStrictEqual([...filesByRepeatedKey(files, "0007").keys()], []);
    assert.deepStrictEqual([...filesByRepeatedKey(files, "^(x)?\\d").keys()], []);
  });
});

describe("findRepeatedNames", () => {
  test("reports each shared key once, at its first file, with every file that shares it", async () => {
    const cwd = makeProject({
      "packages/db/drizzle/0015_mentions.sql": "",
      "packages/db/drizzle/0016_meet.sql": "",
      "packages/db/drizzle/0016_files.sql": "",
      "packages/db/drizzle/0017_a.sql": "",
      "packages/db/drizzle/0017_b.sql": "",
      "packages/db/drizzle/0017_c.sql": "",
    });
    const result = await findRepeatedNames(MIGRATIONS, { cwd, include: [], exclude: [] });
    assert.strictEqual(result.filesChecked, 6);
    assert.deepStrictEqual(result.results.map(({ file, message, context }) => ({ file, message, locations: context?.locations })), [
      {
        file: "packages/db/drizzle/0016_files.sql",
        message: `${MIGRATIONS.message} (2 files share the key "0016")`,
        locations: ["packages/db/drizzle/0016_files.sql", "packages/db/drizzle/0016_meet.sql"],
      },
      {
        file: "packages/db/drizzle/0017_a.sql",
        message: `${MIGRATIONS.message} (3 files share the key "0017")`,
        locations: ["packages/db/drizzle/0017_a.sql", "packages/db/drizzle/0017_b.sql", "packages/db/drizzle/0017_c.sql"],
      },
    ]);
    const { message: _message, ...plain } = MIGRATIONS;
    const without = await findRepeatedNames(plain, { cwd, include: [], exclude: [] });
    assert.strictEqual(without.results[0]!.message, '2 files share the key "0016"');
  });

  test("under --since, reports a key when one of its files changed", async () => {
    const cwd = makeProject({
      "packages/db/drizzle/0016_meet.sql": "",
      "packages/db/drizzle/0016_files.sql": "",
      "packages/db/drizzle/0017_a.sql": "",
      "packages/db/drizzle/0017_b.sql": "",
    });
    const context = createRuleContext(cwd, [], { changedFiles: new Set(["packages/db/drizzle/0017_b.sql"]) });
    const result = await findRepeatedNames(MIGRATIONS, { cwd, include: [], exclude: [], context });
    assert.deepStrictEqual(result.results.map((entry) => entry.context?.matchedText), ["0017"]);
  });

  test("passes a folder where every key is its own", async () => {
    const cwd = makeProject({ "packages/db/drizzle/0000_init.sql": "", "packages/db/drizzle/0001_auth.sql": "" });
    const result = await findRepeatedNames(MIGRATIONS, { cwd, include: [], exclude: [] });
    assert.deepStrictEqual(result.results, []);
  });

  test("validation rejects an invalid capture pattern", () => {
    const { diagnostics } = validateRule({ ...MIGRATIONS, key: "(\\d{4}" }, ".chaperone.json", ["rules", "custom", 0]);
    assert.strictEqual(diagnostics.some((diagnostic) => diagnostic.level === "error"), true);
  });
});
