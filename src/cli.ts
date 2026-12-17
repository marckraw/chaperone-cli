#!/usr/bin/env node

/**
 * Select the npm installation before loading commands. A handoff never needs to load the
 * checks or zod in the launcher that started it.
 */

import { resolve } from "node:path";
import { runLauncher } from "./launcher/index.ts";
import { logLine } from "./launcher/context.ts";
import { watchParent } from "./utils/parent-watch.ts";
import { stopRunningCommands } from "./utils/process.ts";

// Orphaned (the process that started Chaperone exited without stopping it): stop the tools it
// runs and exit. A launcher that handed off to the local install exits without signaling it; the
// local Chaperone, orphaned in turn, stops itself the same way.
watchParent({
  onOrphaned: () => {
    stopRunningCommands("SIGTERM");
    try {
      logLine("stopping: the process that started it has exited.");
    } catch {
      // stderr went away with the parent
    }
    process.exit(2);
  },
});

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
  process.exit(await runCommand(args));
}

// A crash is exit code 2 (Chaperone could not do its job), not the 1 an unhandled rejection
// would give, which means the check ran and found errors.
main().catch((error: unknown) => {
  console.error(`chaperone: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  process.exit(2);
});
