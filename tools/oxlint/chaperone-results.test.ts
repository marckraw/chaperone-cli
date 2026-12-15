import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { toChaperoneResults } from "./chaperone-results.ts";

const ADAPTER = join(import.meta.dir, "chaperone-results.ts");
const FINDING = {
  message: "Promises must be awaited, add void operator to ignore.",
  code: "typescript(no-floating-promises)",
  severity: "error",
  filename: "src/a.ts",
  labels: [{ span: { offset: 0, length: 3, line: 2, column: 3 } }],
};

const projects: string[] = [];
afterEach(() => {
  for (const project of projects.splice(0)) rmSync(project, { recursive: true, force: true });
});

/** Run the adapter's CLI in a project whose oxlint prints `stdout` and exits with `exitCode`. */
function runWithFakeOxlint(stdout: string, exitCode: number) {
  const project = mkdtempSync(join(tmpdir(), "oxlint-adapter-"));
  projects.push(project);
  mkdirSync(join(project, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(project, "report.json"), stdout);
  const fake = join(project, "node_modules", ".bin", "oxlint");
  writeFileSync(fake, `#!/bin/sh\ncat '${join(project, "report.json")}'\nexit ${exitCode}\n`);
  chmodSync(fake, 0o755);
  // The adapter where a project keeps it, so it finds the project's oxlint as it would there.
  const adapter = join(project, "tools", "oxlint", "chaperone-results.ts");
  mkdirSync(dirname(adapter), { recursive: true });
  copyFileSync(ADAPTER, adapter);
  const run = Bun.spawnSync([process.execPath, adapter], { cwd: project, stdout: "pipe", stderr: "pipe" });
  return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

const posixTest = process.platform === "win32" ? test.skip : test;

describe("the adapter's CLI", () => {
  posixTest("prints the findings when oxlint exits 1 with findings", () => {
    const run = runWithFakeOxlint(JSON.stringify({ diagnostics: [FINDING] }), 1);
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      results: [{ file: "src/a.ts", message: `${FINDING.code}: ${FINDING.message}`, line: 2, column: 3 }],
    });
  });

  posixTest("passes when oxlint exits 0 with an empty report", () => {
    const run = runWithFakeOxlint(JSON.stringify({ diagnostics: [] }), 0);
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ results: [] });
  });

  posixTest("fails when oxlint exits 1 but reports nothing", () => {
    const run = runWithFakeOxlint(JSON.stringify({ diagnostics: [] }), 1);
    expect(run.exitCode).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("exited with 1 but reported no findings");
  });

  posixTest("fails when oxlint crashes", () => {
    const run = runWithFakeOxlint("Error running type-aware linter", 1);
    expect(run.exitCode).toBe(2);
    expect(run.stdout).toBe("");
  });
});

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
