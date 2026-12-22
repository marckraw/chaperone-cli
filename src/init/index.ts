/**
 * Main init orchestrator for Chaperone
 */

import { detectProjectTools } from "./detector.ts";
import { writeConfig, getConfigFilename } from "./config-writer.ts";
import { confirm, inputList } from "./prompts.ts";
import { suggestPresets, type Suggestion } from "./suggestions.ts";
import { getBuiltInPreset } from "../presets/index.ts";
import { EXIT, parseArgs, UsageError } from "../utils/args.ts";
import type {
  ChaperoneConfig,
  DetectionResult,
  InitOptions,
  ToolDetection,
} from "./types.ts";

const CONFIG_VERSION = "1.0.0";

const DEFAULT_INCLUDE = ["src/**/*"];
// node_modules, .git, /dist and /build are always excluded; this list only adds to them
const DEFAULT_EXCLUDE: string[] = [];

/**
 * What was found, one line per tool, and nothing about the tools that were not.
 */
export function describeDetection(detection: DetectionResult): string[] {
  const { typescript, eslint, typescriptEslint, prettier, biome, oxlint, oxfmt, packageManager } = detection;
  const lines: string[] = [];
  const add = (label: string, tool: ToolDetection, details: string[] = []) => {
    if (!tool.detected) return;
    lines.push(`✓ ${label} (${tool.configPath})${details.length > 0 ? ` - ${details.join(", ")}` : ""}`);
  };

  add("TypeScript", typescript, [
    ...(typescript.settings?.strict ? ["strict mode"] : []),
    ...(typescript.settings?.target ? [`target: ${typescript.settings.target}`] : []),
  ]);
  add("ESLint", eslint, [eslint.configFormat === "flat" ? "flat config" : "legacy config"]);
  add("typescript-eslint", typescriptEslint);
  add("Prettier", prettier);
  add("Biome", biome);
  add("oxlint", oxlint);
  add("oxfmt", oxfmt);
  if (packageManager) {
    lines.push(`✓ Package Manager: ${packageManager.name}`);
  }
  return lines;
}

function printDetectionResults(detection: DetectionResult): void {
  const lines = describeDetection(detection);
  console.log("");
  if (lines.length === 0) {
    console.log("Detected tools: none");
  } else {
    console.log("Detected tools (Chaperone does not run them):");
    for (const line of lines) {
      console.log(`  ${line}`);
    }
  }
  console.log("");
}

/** A suggestion in a few lines: what it is, why it fits, and what it would say today. */
export function describeSuggestion({ preset, why, covered, finds }: Suggestion): string[] {
  return [
    `${preset}: ${getBuiltInPreset(preset.slice("chaperone/".length))?.description ?? ""}`,
    `  Why: ${why}`,
    ...covered.map(({ id, by }) => `  Without ${id}: ${by} has it`),
    `  Today: ${finds === 0 ? "finds nothing" : `finds ${finds} ${finds === 1 ? "place" : "places"} to fix`}`,
  ];
}

/** The presets that got a yes. */
export async function choosePresets(
  suggestions: readonly Suggestion[],
  ask: (question: string) => Promise<boolean>
): Promise<Suggestion[]> {
  if (suggestions.length === 0) {
    console.log("No preset fits by itself. The README lists them all, and how to write your own rules.\n");
    return [];
  }
  console.log("Presets that fit this project:");
  const chosen: Suggestion[] = [];
  for (const suggestion of suggestions) {
    console.log(describeSuggestion(suggestion).map((line) => `  ${line}`).join("\n"));
    if (await ask(`? Use ${suggestion.preset}`)) chosen.push(suggestion);
  }
  console.log("");
  return chosen;
}

/**
 * Build the configuration object from detection results
 */
function buildConfig(
  detection: DetectionResult,
  include: string[],
  exclude: string[],
  presets: readonly Suggestion[]
): ChaperoneConfig {
  const { typescriptEslint, biome, oxlint, oxfmt } = detection;
  const disabled = presets.flatMap((one) => one.covered.map(({ id }) => ({ id, disabled: true as const })));
  return {
    version: CONFIG_VERSION,
    ...(presets.length > 0 && { extends: presets.map(({ preset, settings }) => (settings ? { preset, settings } : preset)) }),
    project: {
      typescript: detection.typescript,
      eslint: detection.eslint,
      prettier: detection.prettier,
      ...(typescriptEslint.detected && { typescriptEslint }),
      ...(biome.detected && { biome }),
      ...(oxlint.detected && { oxlint }),
      ...(oxfmt.detected && { oxfmt }),
      packageManager: detection.packageManager,
    },
    rules: disabled.length > 0 ? { custom: disabled } : {},
    include,
    exclude,
  };
}

/**
 * Parse init command arguments
 *
 * @throws {UsageError} for unknown options or missing values
 */
export function parseInitArgs(args: string[]): InitOptions & { help?: boolean } {
  const parsed = parseArgs(args, {
    help: { names: ["--help", "-h"], type: "boolean" },
    yes: { names: ["--yes", "-y"], type: "boolean" },
    force: { names: ["--force", "-f"], type: "boolean" },
    dryRun: { names: ["--dry-run"], type: "boolean" },
    cwd: { names: ["--cwd"], type: "string" },
  });

  return { ...parsed, cwd: parsed.cwd ?? process.cwd() };
}

/**
 * Show init command help
 */
export function showInitHelp(): void {
  console.log(`
chaperone init - Initialize Chaperone configuration

USAGE:
  chaperone init [options]

OPTIONS:
  --yes, -y         Skip prompts: use every preset that fits, and the defaults
  --force, -f       Overwrite existing ${getConfigFilename()}
  --cwd <path>      Target directory (default: current directory)
  --dry-run         Show what would be created without writing

EXAMPLES:
  chaperone init
  chaperone init --yes
  chaperone init --force --cwd ./my-project
  chaperone init --dry-run
`);
}

/**
 * Run the init command. Returns the process exit code.
 */
export async function runInit(args: string[]): Promise<number> {
  let options: ReturnType<typeof parseInitArgs>;
  try {
    options = parseInitArgs(args);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`Error: ${error.message}`);
      console.error('Run "chaperone init --help" for usage information.');
      return EXIT.ERROR;
    }
    throw error;
  }

  if (options.help) {
    showInitHelp();
    return EXIT.OK;
  }

  const cwd = options.cwd || process.cwd();

  console.log("🔍 Scanning project...");

  // Run detection
  const detection = detectProjectTools(cwd);

  // Print results
  printDetectionResults(detection);

  const presets = await choosePresets(await suggestPresets(cwd), options.yes ? async () => true : confirm);

  // Get include/exclude paths
  let include = DEFAULT_INCLUDE;
  let exclude = DEFAULT_EXCLUDE;

  if (!options.yes) {
    // Interactive mode - prompt for include/exclude
    include = await inputList("? Include patterns", DEFAULT_INCLUDE);
    exclude = await inputList(
      "? Extra exclude patterns (node_modules, .git, /dist and /build are always excluded)",
      DEFAULT_EXCLUDE
    );
    console.log("");
  }

  // Build configuration
  const config = buildConfig(detection, include, exclude, presets);

  // Show what would be created in dry-run mode
  if (options.dryRun) {
    console.log("Dry run mode - would create the following configuration:");
    console.log("");
    console.log(JSON.stringify(config, null, 2));
    console.log("");
    return EXIT.OK;
  }

  // Write configuration
  console.log(`Creating ${getConfigFilename()}...`);

  const result = writeConfig(cwd, config, {
    force: options.force,
    dryRun: options.dryRun,
  });

  if (result.success) {
    console.log(`✅ Configuration created!`);
    console.log("Next: chaperone check");
    return EXIT.OK;
  }

  console.error(`❌ ${result.message}`);
  return EXIT.ERROR;
}

// Re-export types and functions for external use
export { detectProjectTools } from "./detector.ts";
export type {
  ChaperoneConfig,
  DetectionResult,
  InitOptions,
  TypeScriptDetection,
  ESLintDetection,
  PrettierDetection,
  PackageManagerDetection,
  ToolDetection,
} from "./types.ts";
