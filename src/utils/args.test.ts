import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseArgs, UsageError } from "./args.ts";

const SPEC = {
  format: { names: ["--format", "-f"], type: "string", choices: ["text", "json", "ai"] },
  quiet: { names: ["--quiet", "-q"], type: "boolean" },
  cwd: { names: ["--cwd"], type: "string" },
} as const;

describe("parseArgs", () => {
  test("parses booleans, values and --flag=value", () => {
    assert.deepStrictEqual(parseArgs(["-q", "--format", "json", "--cwd=/tmp/x"], SPEC), {
      quiet: true,
      format: "json",
      cwd: "/tmp/x",
    });
  });

  test("rejects unknown options", () => {
    assert.throws(() => parseArgs(["--bogus"], SPEC), { message: "Unknown option: --bogus" });
  });

  test("rejects unexpected positional arguments", () => {
    assert.throws(() => parseArgs(["src"], SPEC), { message: /Unexpected argument: src/ });
  });

  test("rejects values outside the allowed choices", () => {
    assert.throws(() => parseArgs(["--format", "xml"], SPEC), { message: /Invalid value for --format: "xml"/ });
  });

  test("rejects missing values", () => {
    assert.throws(() => parseArgs(["--format"], SPEC), { message: /Option --format requires a value/ });
    assert.throws(() => parseArgs(["--cwd", "--quiet"], SPEC), { message: /Option --cwd requires a value/ });
  });

  test("rejects values on boolean flags", () => {
    assert.throws(() => parseArgs(["--quiet=yes"], SPEC), { message: /does not take a value/ });
  });
});
