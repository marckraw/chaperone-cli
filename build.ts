#!/usr/bin/env node

/**
 * Multi-platform build script for Chaperone CLI
 *
 * Builds single executables for multiple platforms with `bun build --compile`: the one thing
 * Bun is still needed for, until the release binaries stop (MAR-6005). The script itself runs
 * on Node; `bun` must be on the PATH.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// The directory where this script lives
const ROOT_DIR = import.meta.dirname;
const SRC_CLI = join(ROOT_DIR, "src", "cli.ts");
const BIN_DIR = join(ROOT_DIR, "bin");

interface BuildTarget {
  name: string;
  target: string;
  extension: string;
}

const TARGETS: BuildTarget[] = [
  { name: "darwin-arm64", target: "bun-darwin-arm64", extension: "" },
  { name: "darwin-x64", target: "bun-darwin-x64", extension: "" },
  { name: "linux-x64", target: "bun-linux-x64", extension: "" },
  { name: "linux-arm64", target: "bun-linux-arm64", extension: "" },
  { name: "windows-x64", target: "bun-windows-x64", extension: ".exe" },
];

function build(targets: BuildTarget[]): void {
  // Ensure bin directory exists
  mkdirSync(BIN_DIR, { recursive: true });

  for (const { name, target, extension } of targets) {
    const outputName = `chaperone-${name}${extension}`;
    const outputPath = join(BIN_DIR, outputName);
    console.log(`Building ${outputName}...`);

    const result = spawnSync(
      "bun",
      ["build", SRC_CLI, "--compile", "--minify", "--bytecode", `--target=${target}`, `--outfile=${outputPath}`],
      { stdio: "inherit" }
    );
    if (result.status === 0) {
      console.log(`  ✅ Created bin/${outputName}`);
    } else {
      console.error(`  ❌ Failed to build ${outputName}`);
      console.error(`     ${result.error?.message ?? `bun build exited with ${result.status ?? result.signal}`}`);
    }
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const buildAll = args.includes("--all");

  console.log("🔨 Chaperone Build Script");
  console.log("");

  if (buildAll) {
    console.log("Building for all platforms...");
    console.log("");
    build(TARGETS);
  } else {
    // Build only for current platform
    const platform = process.platform;
    const arch = process.arch;
    const currentTarget = `${platform}-${arch === "arm64" ? "arm64" : "x64"}`;

    const target = TARGETS.find((t) => t.name === currentTarget);
    if (target) {
      console.log(`Building for current platform (${currentTarget})...`);
      console.log("");
      build([target]);
    } else {
      console.error(`Unknown platform: ${currentTarget}`);
      process.exit(1);
    }
  }

  console.log("");
  console.log("Build complete!");
}

main();
