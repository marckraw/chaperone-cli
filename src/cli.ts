#!/usr/bin/env node

/**
 * Select the npm installation before loading commands. A handoff never needs to load the
 * checks, zod or the AI SDK in the launcher that started it.
 */

import { resolve } from "node:path";
import { runLauncher } from "./launcher/index.ts";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let launch: Awaited<ReturnType<typeof runLauncher>>;
  try {
    launch = await runLauncher(args, resolve(import.meta.dirname, ".."));
  } catch (error) {
    console.error(`chaperone: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  if (launch.kind === "exit") process.exit(launch.code);

  const { runCommand } = await import("./main.ts");
  process.exit(await runCommand(args, launch.context));
}

// A crash is exit code 2 (Chaperone could not do its job), not the 1 an unhandled rejection
// would give, which means the check ran and found errors.
main().catch((error: unknown) => {
  console.error(`chaperone: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  process.exit(2);
});
