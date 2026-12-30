/**
 * The commands this installation runs once selected by the launcher (src/launcher). Loaded lazily by src/cli.ts.
 */

import { VERSION } from "./version.ts";
import { runInit } from "./init/index.ts";
import { resolve } from "node:path";
import { check, checkAndFormat, createCheckOptions, ConfigError, formatDiagnostic, isRuleError } from "./check/index.ts";
import {
  BASELINE_FILENAME,
  BaselineError,
  fingerprintResults,
  formatBaselineUpdate,
  readBaselineFile,
  readCommittedBaseline,
  updateBaseline,
  verifiableIn,
  writeBaselineFile,
} from "./check/baseline/index.ts";
import { joinPath, readTextFile } from "./utils/fs.ts";
import { formatAI, OUTPUT_FORMATS } from "./check/formatters/index.ts";
import type { OutputFormat } from "./check/formatters/index.ts";
import { copyToClipboard } from "./utils/clipboard.ts";
import { createSpinner } from "./utils/spinner.ts";
import { createPalette, shouldUseColor } from "./utils/ansi.ts";
import { isCI } from "./utils/env.ts";
import { EXIT, parseArgs, UsageError, type FlagSpec } from "./utils/args.ts";
import { GitError } from "./utils/git.ts";
import { getUpdateNotification, isUpdateCheckDisabled, refreshUpdateCache } from "./update-notifier.ts";

const HELP_TEXT = `
chaperone v${VERSION} - Code enforcer CLI

USAGE:
  chaperone <command> [options]

COMMANDS:
  init        Initialize Chaperone configuration
  check       Check codebase against the rules in .chaperone.json
  baseline    Record existing violations, so check fails only on new ones
  version     Show the version that runs here
  help        Show this help message

CHECK OPTIONS:
  --config, -c <path>   Config file path (default: .chaperone.json)
  --cwd <path>          Working directory (default: current directory)
  --format, -f <type>   Output format: text, json, ai (default: text)
  --quiet, -q           List only errors (all formats)
  --no-warnings         Hide warnings, show only errors
  --copy                Copy remaining errors to clipboard (AI format)
  --no-progress         Disable progress spinner
  --debug               Show detailed rule execution info (stderr)
  --since <git-ref>     Custom rules only check files changed since <git-ref>
                        (merge base with HEAD, plus uncommitted and untracked files)
  --no-baseline         Ignore ${BASELINE_FILENAME} and report every violation
  --no-cache            Look at every file, not only at those that changed since the
                        last check (never remembered on CI)

BASELINE OPTIONS:
  --allow-growth        Also add violations that are not in the baseline yet

GENERAL OPTIONS:
  --help, -h            Show help
  --version, -v         Show version

EXIT CODES:
  0  passed
  1  the check found errors
  2  configuration error, usage error or internal error

VERSIONS:
  npm i -D chaperone-cli@<version> sets the project's version. A global
  install defers to the project's local install when the versions differ.

EXAMPLES:
  chaperone init
  chaperone check
  chaperone check --copy                 Copy the errors to clipboard
  chaperone check --format ai            AI-friendly output
  chaperone check --format json          JSON output for CI/CD
  chaperone baseline                     Record legacy violations (only shrinks after that)
  chaperone version
`;

const ANALYZE_REMOVED = `chaperone analyze was removed in 0.14.0: Chaperone no longer calls AI APIs.
Ask your coding agent to write rules into .chaperone.json; the README lists every rule type.`;

const FIX_REMOVED = `chaperone check --fix was removed in 0.15.0: it only fixed through ESLint and Prettier, which Chaperone no longer runs.
Run them yourself before the check, such as: eslint --fix . && prettier --write .`;

const CHECK_HELP_TEXT = `
chaperone check - Check codebase for convention violations

USAGE:
  chaperone check [options]

OPTIONS:
  --config, -c <path>   Config file path (default: .chaperone.json)
  --cwd <path>          Working directory (default: current directory)
  --format, -f <type>   Output format: text, json, ai (default: text)
  --quiet, -q           List only errors (all formats)
  --no-warnings         Hide warnings, show only errors
  --copy                Copy remaining errors to clipboard (AI format)
  --no-progress         Disable progress spinner
  --debug               Show detailed rule execution info (stderr)
  --since <git-ref>     Custom rules only check files changed since <git-ref>
                        (merge base with HEAD, plus uncommitted and untracked files)
  --no-baseline         Ignore ${BASELINE_FILENAME} and report every violation
  --no-cache            Look at every file, not only at those that changed since the
                        last check (never remembered on CI)
  --help, -h            Show this help message

BASELINE:
  When ${BASELINE_FILENAME} exists (written by "chaperone baseline"), only
  violations it does not cover count: the baselined ones are reported apart and
  never fail the check, and entries that no longer occur are reported as stale.

OUTPUT:
  Results go to stdout; progress, debug output and notices go to stderr.
  json and ai output never contain ANSI codes, and text output is coloured
  only on a terminal (NO_COLOR and FORCE_COLOR are honoured).

EXIT CODES:
  0  passed
  1  the check found errors
  2  configuration error, usage error or internal error

EXAMPLES:
  chaperone check
  chaperone check --format json
  chaperone check --copy
  chaperone check --debug
`;

const CHECK_FLAGS = {
  help: { names: ["--help", "-h"], type: "boolean" },
  config: { names: ["--config", "-c"], type: "string" },
  cwd: { names: ["--cwd"], type: "string" },
  fix: { names: ["--fix"], type: "boolean" },
  format: { names: ["--format", "-f"], type: "string", choices: OUTPUT_FORMATS },
  quiet: { names: ["--quiet", "-q"], type: "boolean" },
  copy: { names: ["--copy"], type: "boolean" },
  noProgress: { names: ["--no-progress"], type: "boolean" },
  noWarnings: { names: ["--no-warnings"], type: "boolean" },
  debug: { names: ["--debug"], type: "boolean" },
  since: { names: ["--since"], type: "string" },
  noBaseline: { names: ["--no-baseline"], type: "boolean" },
  noCache: { names: ["--no-cache"], type: "boolean" },
} satisfies Record<string, FlagSpec>;

const BASELINE_HELP_TEXT = `
chaperone baseline - Record existing violations, so check fails only on new ones

USAGE:
  chaperone baseline [options]

Runs the check and writes ${BASELINE_FILENAME} in the project root: one entry per
violation (rule id, file and a fingerprint of the offending text, so it survives
lines moving). Commit the file. From then on "chaperone check" fails only on
violations that are not in it.

The baseline only shrinks. Run again, it removes the entries that no longer occur
and adds nothing: new violations are listed and must be fixed. --allow-growth adds
them too, and prints every entry it added. When the file is missing but git has it
committed, the committed one is the starting point: deleting it cannot grow it.

OPTIONS:
  --config, -c <path>   Config file path (default: .chaperone.json)
  --cwd <path>          Working directory (default: current directory)
  --allow-growth        Also add violations that are not in the baseline yet
  --help, -h            Show this help message

EXIT CODES:
  0  the baseline was written, or is up to date
  1  violations that are not in the baseline remain (they were not added)
  2  configuration error, invalid baseline, a rule that could not
     check (nothing is written then), usage error or internal error

EXAMPLES:
  chaperone baseline                     Create the baseline, or shrink it
  chaperone baseline --allow-growth      Add new violations on purpose
`;

const BASELINE_FLAGS = {
  help: { names: ["--help", "-h"], type: "boolean" },
  config: { names: ["--config", "-c"], type: "string" },
  cwd: { names: ["--cwd"], type: "string" },
  allowGrowth: { names: ["--allow-growth"], type: "boolean" },
} satisfies Record<string, FlagSpec>;

function printConfigError(error: ConfigError, format: OutputFormat): number {
  const errors = error.diagnostics.filter((diagnostic) => diagnostic.level === "error");
  const warnings = error.diagnostics.filter((diagnostic) => diagnostic.level === "warning");

  if (format === "json") {
    // Keep stdout parseable for machines even when the run cannot start.
    console.log(
      JSON.stringify(
        { success: false, error: "invalid-config", exitCode: EXIT.ERROR, diagnostics: error.diagnostics },
        null,
        2
      )
    );
  }

  const colors = createPalette(shouldUseColor(process.stderr));
  const counts = [
    `${errors.length} error${errors.length === 1 ? "" : "s"}`,
    ...(warnings.length > 0 ? [`${warnings.length} warning${warnings.length === 1 ? "" : "s"}`] : []),
  ].join(", ");
  console.error(`${colors.red}Invalid configuration${colors.reset} (${counts}):`);
  for (const diagnostic of errors) {
    console.error(`  ${colors.red}error${colors.reset}   ${formatDiagnostic(diagnostic)}`);
  }
  for (const diagnostic of warnings) {
    console.error(`  ${colors.yellow}warning${colors.reset} ${formatDiagnostic(diagnostic)}`);
  }
  console.error("");
  console.error("Nothing was checked. Fix the configuration and run again (exit code 2).");
  return EXIT.ERROR;
}

async function runCheck(args: string[]): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArgs(args, CHECK_FLAGS);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`Error: ${error.message}`);
      console.error('Run "chaperone check --help" for usage information.');
      return EXIT.ERROR;
    }
    throw error;
  }

  if (parsedArgs.help) {
    console.log(CHECK_HELP_TEXT);
    return EXIT.OK;
  }

  // Ignoring it would let a script think its files were fixed
  if (parsedArgs.fix) {
    console.error(`Error: ${FIX_REMOVED}`);
    if (parsedArgs.format === "json") {
      console.log(JSON.stringify({ success: false, error: "usage", exitCode: EXIT.ERROR, message: FIX_REMOVED }, null, 2));
    }
    return EXIT.ERROR;
  }

  // SAFETY: parseArgs has rejected a --format outside OUTPUT_FORMATS, the OutputFormats.
  const format = (parsedArgs.format ?? "text") as OutputFormat;
  const interactive = Boolean(process.stdout.isTTY) && Boolean(process.stderr.isTTY);
  const showProgress = format === "text" && interactive && !parsedArgs.noProgress && !parsedArgs.quiet;
  const stderrColors = createPalette(shouldUseColor(process.stderr));

  const activeSteps: string[] = [];
  const completedSteps = new Set<string>();
  const spinner = createSpinner("", { enabled: showProgress });
  const refreshSpinner = () => {
    if (activeSteps.length === 0) {
      spinner.stop();
    } else {
      spinner.update(activeSteps.join(", "));
      spinner.start();
    }
  };

  const options = createCheckOptions({
    cwd: parsedArgs.cwd ?? process.cwd(),
    configPath: parsedArgs.config,
    format,
    quiet: parsedArgs.quiet ?? false,
    noWarnings: parsedArgs.noWarnings ?? false,
    debug: parsedArgs.debug ?? false,
    color: format === "text" && shouldUseColor(process.stdout),
    since: parsedArgs.since,
    useBaseline: !parsedArgs.noBaseline,
    useCache: !parsedArgs.noCache && !isCI(process.env),
    onProgress: showProgress
      ? (step, status) => {
          if (status === "start") {
            if (!activeSteps.includes(step)) activeSteps.push(step);
            refreshSpinner();
            return;
          }
          if (completedSteps.has(step)) return;
          completedSteps.add(step);
          const position = activeSteps.indexOf(step);
          if (position !== -1) activeSteps.splice(position, 1);
          const marker =
            status === "done"
              ? `${stderrColors.green}✓${stderrColors.reset} ${step}`
              : status === "failed"
                ? `${stderrColors.red}✗${stderrColors.reset} ${step} ${stderrColors.dim}(could not run)${stderrColors.reset}`
                : `${stderrColors.yellow}○${stderrColors.reset} ${step} ${stderrColors.dim}(skipped)${stderrColors.reset}`;
          spinner.log(marker);
          refreshSpinner();
        }
      : undefined,
    onDebug: parsedArgs.debug
      ? (message) => {
          spinner.stop();
          console.error(`${stderrColors.dim}${message}${stderrColors.reset}`);
        }
      : undefined,
  });

  try {
    const { summary, output } = await checkAndFormat(options);

    // Make sure spinner is stopped before output
    spinner.stop();

    // Separate progress lines from the results
    if (showProgress) {
      process.stderr.write("\n");
    }

    await writeReport(output);

    // If --copy flag is set and there are remaining errors, copy to clipboard
    if (parsedArgs.copy && summary.results.length > 0) {
      // Always use AI format for clipboard (most useful for pasting to AI assistants)
      const clipboardContent = formatAI(summary);
      const success = await copyToClipboard(clipboardContent);

      if (success) {
        console.error(`\n${stderrColors.green}✓${stderrColors.reset} Remaining errors copied to clipboard (AI format)`);
      } else {
        console.error(`\n${stderrColors.red}✗${stderrColors.reset} Failed to copy to clipboard`);
      }
    }

    return summary.success ? EXIT.OK : EXIT.VIOLATIONS;
  } catch (error) {
    spinner.stop();
    if (error instanceof ConfigError) {
      return printConfigError(error, format);
    }
    if (error instanceof GitError || error instanceof UsageError) {
      console.error(`Error: ${error.message}`);
      if (format === "json") {
        console.log(JSON.stringify({ success: false, error: "usage", exitCode: EXIT.ERROR, message: error.message }, null, 2));
      }
      return EXIT.ERROR;
    }
    if (error instanceof BaselineError) {
      console.error(`Error: ${error.message}`);
      console.error(`Fix or delete ${BASELINE_FILENAME}, or run with --no-baseline (exit code 2).`);
      if (format === "json") {
        console.log(
          JSON.stringify({ success: false, error: "invalid-baseline", exitCode: EXIT.ERROR, message: error.message }, null, 2)
        );
      }
      return EXIT.ERROR;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    if (format === "json") {
      console.log(
        JSON.stringify({ success: false, error: "internal-error", exitCode: EXIT.ERROR, message }, null, 2)
      );
    }
    return EXIT.ERROR;
  }
}

/**
 * `chaperone baseline`: run the check without the baseline, then create the baseline or shrink it.
 */
async function runBaseline(args: string[]): Promise<number> {
  let parsedArgs;
  try {
    parsedArgs = parseArgs(args, BASELINE_FLAGS);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`Error: ${error.message}`);
      console.error('Run "chaperone baseline --help" for usage information.');
      return EXIT.ERROR;
    }
    throw error;
  }

  if (parsedArgs.help) {
    console.log(BASELINE_HELP_TEXT);
    return EXIT.OK;
  }

  const cwd = resolve(parsedArgs.cwd ?? process.cwd());
  try {
    const working = readBaselineFile(cwd);
    const previous = working ?? (await readCommittedBaseline(cwd));
    if (process.stderr.isTTY) {
      console.error("Running the check…");
    }
    const summary = await check(createCheckOptions({ cwd, configPath: parsedArgs.config, useBaseline: false }));

    // A rule that could not check would record its own error, or make its entries look fixed
    const ruleErrors = summary.results.filter(isRuleError);
    if (ruleErrors.length > 0) {
      for (const result of ruleErrors) {
        console.error(`Error: ${result.rule} could not check${result.file ? ` (${result.file})` : ""}: ${result.message}`);
      }
      console.error(`${BASELINE_FILENAME} was not changed. Fix the rule and run again (exit code 2).`);
      return EXIT.ERROR;
    }

    const update = updateBaseline(
      previous,
      fingerprintResults(summary.results, (file) => readTextFile(joinPath(cwd, file))),
      {
        allowGrowth: parsedArgs.allowGrowth ?? false,
        isVerifiable: verifiableIn({ unreadable: summary.unreadable }),
      }
    );
    // Restoring the committed file is a change even when its entries are unchanged
    if (update.changed || (previous && !working)) {
      writeBaselineFile(cwd, update.baseline);
    }
    await writeReport(
      formatBaselineUpdate(update, BASELINE_FILENAME, { previousFrom: previous && !working ? "head" : "working-tree" })
    );
    return update.fresh.some((result) => result.severity === "error") ? EXIT.VIOLATIONS : EXIT.OK;
  } catch (error) {
    if (error instanceof ConfigError) {
      return printConfigError(error, "text");
    }
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT.ERROR;
  }
}

/**
 * Writes the report to stdout, and resolves once a pipe has taken all of it. With console.log the
 * compiled binary lost everything past a pipe's first 64 KB when the reader was slower than the
 * write: `chaperone check --format json | jq` read half a document.
 */
async function writeReport(output: string): Promise<void> {
  const text = `${output}\n`;
  if (process.stdout.write(text)) return;
  await new Promise<void>((resolve) => process.stdout.once("drain", () => resolve()));
}

/**
 * Run a command and return the exit code. The launcher handles version and retired commands.
 */
export async function runCommand(args: string[]): Promise<number> {
  const command = args[0];

  // Update check: instant cached notice + fire-and-forget refresh for the next run.
  // Disabled with CHAPERONE_NO_UPDATE_CHECK=1 and on CI.
  let updateNotice: string | null = null;
  if (!isUpdateCheckDisabled(process.env)) {
    try {
      updateNotice = getUpdateNotification();
    } catch {}
    refreshUpdateCache().catch(() => {});
  }

  let exitCode: number = EXIT.OK;

  if (!command || command === "help" || command === "--help" || command === "-h") {
    console.log(HELP_TEXT);
  } else if (command === "check") {
    exitCode = await runCheck(args.slice(1));
  } else if (command === "baseline") {
    exitCode = await runBaseline(args.slice(1));
  } else if (command === "init") {
    exitCode = await runInit(args.slice(1));
  } else if (command === "analyze") {
    console.error(ANALYZE_REMOVED);
    exitCode = EXIT.ERROR;
  } else {
    console.error(`Unknown command: ${command}`);
    console.error('Run "chaperone help" for usage information');
    exitCode = EXIT.ERROR;
  }

  // Print update notice last, to stderr
  if (updateNotice) {
    console.error(updateNotice);
  }

  return exitCode;
}
