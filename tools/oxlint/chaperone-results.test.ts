import { describe, expect, test } from "bun:test";
import { toChaperoneResults } from "./chaperone-results";

describe("toChaperoneResults", () => {
  test("turns oxlint's diagnostics into Chaperone results", () => {
    const report = {
      diagnostics: [
        {
          message: "Promises must be awaited, add void operator to ignore.",
          code: "typescript(no-floating-promises)",
          severity: "error",
          help: "Await it, or mark it with void.",
          filename: "src/a.ts",
          labels: [{ span: { offset: 76, length: 3, line: 2, column: 33 } }],
        },
        { message: "Unused oxlint-disable directive", severity: "error", filename: "src/b.ts", labels: [] },
      ],
      number_of_files: 2,
    };
    expect(toChaperoneResults(report)).toEqual([
      {
        file: "src/a.ts",
        message: "typescript(no-floating-promises): Promises must be awaited, add void operator to ignore.",
        line: 2,
        column: 33,
        suggestion: "Await it, or mark it with void.",
      },
      { file: "src/b.ts", message: "Unused oxlint-disable directive" },
    ]);
  });

  test("no diagnostics is no results", () => {
    expect(toChaperoneResults({ diagnostics: [] })).toEqual([]);
  });

  test("anything that is not a report is null", () => {
    expect(toChaperoneResults(null)).toBeNull();
    expect(toChaperoneResults({ results: [] })).toBeNull();
    expect(toChaperoneResults({ diagnostics: [{ message: "no file" }] })).toBeNull();
  });
});
