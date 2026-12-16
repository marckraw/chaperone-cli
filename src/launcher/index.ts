/** Select an npm installation before loading commands, checks, zod or the AI SDK. */

import { realpathSync, writeSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { EXIT } from "../utils/args.ts";
import { VERSION } from "../version.ts";
import { launcherCommand, scanArgs, type LauncherArgs } from "./argv.ts";
import { logLine, readProjectPin, retiredDefaultNote } from "./context.ts";
import { findLocalInstall, type LocalInstall } from "./local-install.ts";
import { formatMarker, isOwnMarker, LAUNCH_MARKER, parseMarker } from "./marker.ts";
import type { PinState } from "./pin.ts";
import { decidePin, isTruthyEnv } from "./plan.ts";

export interface LaunchContext {
  pin: PinState;
  /** Kept for the legacy update notice until MAR-6005 replaces it. */
  machineDefault: null;
}

export type LauncherOutcome = { kind: "run-self"; context: LaunchContext } | { kind: "exit"; code: number };

function fail(message: string, args: LauncherArgs, error = "pinned-version-unavailable"): LauncherOutcome {
  logLine(message);
  if (args.jsonOutput) {
    const document = { success: false, error, exitCode: EXIT.ERROR, message };
    writeSync(1, `${JSON.stringify(document, null, 2)}\n`);
  }
  return { kind: "exit", code: EXIT.ERROR };
}

export async function runLauncher(args: string[], packageRoot: string): Promise<LauncherOutcome> {
  const marker = parseMarker(process.env[LAUNCH_MARKER]);
  delete process.env[LAUNCH_MARKER];
  const handedOff = marker && isOwnMarker(marker, process.ppid);

  const scanned = scanArgs(args);
  const command = launcherCommand(scanned.command);
  if (command && command !== "version") {
    const { retiredCommand } = await import("./commands.ts");
    return { kind: "exit", code: retiredCommand(command) };
  }

  if (handedOff && marker.version !== VERSION) {
    return fail(
      `the local install reported version ${marker.version}, but its CLI runs ${VERSION}. Reinstall chaperone-cli in this repository.`,
      scanned,
      "local-install-unavailable"
    );
  }

  const cwd = process.cwd();
  const project = readProjectPin(scanned, cwd);
  const start = project.exists ? dirname(project.configPath) : resolve(cwd, scanned.cwd ?? ".");
  let local: LocalInstall | null = null;
  let runningLocal = Boolean(handedOff);
  try {
    if (!handedOff) {
      local = findLocalInstall(start);
      runningLocal = local !== null && local.root === realpathSync(packageRoot);
      if (local && !runningLocal && local.version !== VERSION) {
        if (!local.bin) throw new Error(`missing bin.chaperone in ${local.root}/package.json`);
        const { exitLikeChild, runLocalCli } = await import("./run-local.ts");
        const env = { ...process.env, [LAUNCH_MARKER]: formatMarker({ version: local.version, pid: process.pid }) };
        return { kind: "exit", code: exitLikeChild(await runLocalCli(local.bin, args, env)) };
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return fail(`cannot run the repository's chaperone-cli: ${reason}`, scanned, "local-install-unavailable");
  }

  const defaultNote = retiredDefaultNote(VERSION);
  if (defaultNote) logLine(defaultNote);

  const pin = decidePin(project.pin, project.configLabel, VERSION, isTruthyEnv(process.env["CHAPERONE_IGNORE_PIN"]));
  if (pin.kind === "fail") return fail(pin.message, scanned);
  if (pin.kind !== "continue") logLine(pin.message);

  if (command === "version") {
    let details = "global; this repository has no chaperone-cli in node_modules";
    if (local) details = "global; local install has the same version";
    if (runningLocal) details = "local install";
    if (pin.kind === "match") details = `pinned in ${project.configLabel}: remove the field`;
    if (project.pin.kind === "invalid") details = `${project.configLabel}: ${project.pin.message}`;
    writeSync(1, `chaperone v${VERSION} (${details})\n`);
    return { kind: "exit", code: project.pin.kind === "invalid" ? EXIT.ERROR : EXIT.OK };
  }

  return { kind: "run-self", context: { pin: project.pin, machineDefault: null } };
}
