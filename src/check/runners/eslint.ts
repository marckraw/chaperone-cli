import { relative } from "node:path";
import { execCommand, findBinary, type ExecResult } from "../../utils/process";
import { isRecord } from "../../utils/record";
import {
  ESLINT_FLAT_CONFIG_FILES,
  ESLINT_LEGACY_CONFIG_FILES,
  findConfigFile,
  packageJsonHasKey,
} from "../../utils/tool-configs";
import type { CheckResult } from "../types";
import {
  DEFAULT_RUNNER_TIMEOUT_MS,
  runnerFailure,
  type Runner,
  type RunnerAvailability,
  type RunnerOptions,
  type RunnerResult,
} from "./types";

/**
 * Parse ESLint `--format json` output. Returns null when the output is not a JSON array.
 *
 * @throws {Error} when an entry of the array is not one of ESLint's file results (the check stops
 * then, with exit code 2)
 */
export function parseESLintOutput(output: string, cwd: string): CheckResult[] | null {
  const trimmed = output.trim();
  if (!trimmed.startsWith("[")) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) {
    return null;
  }

  const notESLint = (where: string, problem: string) =>
    new Error(`ESLint's output is not its JSON format: ${where} ${problem}`);
  const results: CheckResult[] = [];
  for (const [index, file] of parsed.entries()) {
    const where = `entry ${index}`;
    if (!isRecord(file) || typeof file["filePath"] !== "string") throw notESLint(where, 'has no "filePath"');
    const relativePath = relative(cwd, file["filePath"]);
    const messages = file["messages"] ?? [];
    if (!Array.isArray(messages)) throw notESLint(where, 'has "messages" that is not an array');
    for (const msg of messages) {
      if (!isRecord(msg)) throw notESLint(where, "has a message that is not an object");
      const { ruleId, severity, message, line, column, fatal, fix } = msg;
      if (severity === 0) continue;
      if (typeof message !== "string") throw notESLint(where, 'has a message without a "message"');
      results.push({
        file: relativePath,
        line: typeof line === "number" ? line : undefined,
        column: typeof column === "number" ? column : undefined,
        rule: `eslint/${typeof ruleId === "string" ? ruleId : fatal ? "parse-error" : "unknown"}`,
        message,
        severity: severity === 2 || fatal ? "error" : "warning",
        source: "eslint",
        fixable: !!fix,
      });
    }
  }
  return results;
}

/**
 * Turn a finished ESLint process into a runner result. Fails closed: exit code 2
 * (configuration or internal error) or unparseable output is an error, never a pass.
 */
export function interpretESLintRun(execResult: ExecResult, cwd: string, command: string): RunnerResult {
  const results = parseESLintOutput(execResult.stdout, cwd);

  const failure = (reason: string): RunnerResult => ({
    source: "eslint",
    results: [
      runnerFailure({
        source: "eslint",
        message: reason,
        command,
        exitCode: execResult.exitCode,
        stdout: execResult.stdout,
        stderr: execResult.stderr,
      }),
    ],
    success: false,
    error: reason,
  });

  if (execResult.timedOut) {
    return failure("ESLint timed out");
  }
  if (execResult.spawnError) {
    return failure(`ESLint could not be started: ${execResult.spawnError}`);
  }
  if (execResult.exitCode === 2) {
    return failure("ESLint exited with code 2 (configuration or internal error)");
  }
  if (results === null) {
    if (execResult.exitCode === 0 && execResult.stdout.trim() === "") {
      return { source: "eslint", results: [], success: true };
    }
    return failure(`ESLint exited with code ${execResult.exitCode} and its output could not be parsed`);
  }
  if (execResult.exitCode !== 0 && results.length === 0) {
    return failure(`ESLint exited with code ${execResult.exitCode} without reporting any problems`);
  }
  if (execResult.exitCode !== 0 && !results.some((result) => result.severity === "error")) {
    // e.g. --max-warnings exceeded: ESLint failed the run, so the check must fail too
    results.push({
      file: "",
      rule: "eslint/max-warnings",
      message: `ESLint exited with code ${execResult.exitCode} although it reported only warnings (for example --max-warnings was exceeded)`,
      severity: "error",
      source: "eslint",
      context: { command, exitCode: execResult.exitCode },
    });
  }

  return {
    source: "eslint",
    results,
    success: results.every((result) => result.severity !== "error"),
  };
}

function detectESLintConfig(cwd: string): string | null {
  return (
    findConfigFile(cwd, ESLINT_FLAT_CONFIG_FILES) ??
    findConfigFile(cwd, ESLINT_LEGACY_CONFIG_FILES) ??
    (packageJsonHasKey(cwd, "eslintConfig") ? "package.json" : null)
  );
}

/**
 * ESLint runner
 */
export const eslintRunner: Runner = {
  name: "eslint",
  label: "ESLint",

  detect(cwd: string): RunnerAvailability {
    if (!detectESLintConfig(cwd)) {
      return { available: false, reason: "no ESLint config in the project root" };
    }
    const binary = findBinary("eslint", cwd);
    if (!binary) {
      return {
        available: false,
        reason: "ESLint config found, but no eslint binary (looked in node_modules/.bin and PATH)",
      };
    }
    return { available: true, binary };
  },

  async isAvailable(cwd: string): Promise<boolean> {
    return this.detect(cwd).available;
  },

  async run(options: RunnerOptions): Promise<RunnerResult> {
    const { cwd, fix, config, files } = options;
    const binary = options.binary ?? findBinary("eslint", cwd);
    if (!binary) {
      return { source: "eslint", results: [], success: true, skipped: true, skipReason: "no eslint binary found" };
    }

    const args = ["--format", "json"];
    if (fix) {
      args.push("--fix");
    }
    args.push(...(config?.args ?? []));
    args.push(...(files && files.length > 0 ? files : ["."]));

    const execResult = await execCommand(binary, args, {
      cwd,
      timeout: options.timeoutMs ?? DEFAULT_RUNNER_TIMEOUT_MS,
    });

    return interpretESLintRun(execResult, cwd, ["eslint", ...args].join(" "));
  },
};
