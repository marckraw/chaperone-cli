/** Select an npm installation before loading commands, checks or zod. */

import { realpathSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { EXIT } from "../utils/args.ts";
import { VERSION } from "../version.ts";
import { launcherCommand, scanArgs, type LauncherArgs } from "./argv.ts";
import { logLine, readProjectPin, retiredDefaultNote } from "./context.ts";
import { findLocalInstall, resolveLocalBin, type LocalInstall } from "./local-install.ts";
import { formatMarker, isOwnMarker, LAUNCH_MARKER, parseMarker } from "./marker.ts";
import { installOrigin } from "./origin.ts";
import { decidePin, isTruthyEnv } from "./plan.ts";

export type LauncherOutcome = { kind: "run-self" } | { kind: "exit"; code: number };

function fail(message: string, args: LauncherArgs, error = "pinned-version-unavailable"): LauncherOutcome {
  logLine(message);
  if (args.jsonOutput) {
    const document = { success: false, error, exitCode: EXIT.ERROR, message };
    writeSync(1, `${JSON.stringify(document, null, 2)}\n`);
  }
  return { kind: "exit", code: EXIT.ERROR };
}

function failLocalInstall(reason: string, args: LauncherArgs): LauncherOutcome {
  return fail(
    `cannot run the repository's chaperone-cli: ${reason}. Run npm ci in this repository to reinstall its dependencies.`,
    args,
    "local-install-unavailable"
  );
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
    return failLocalInstall(
      `the local install reported version ${marker.version}, but its CLI runs ${VERSION}`,
      scanned
    );
  }

  const cwd = process.cwd();
  const ignorePin = isTruthyEnv(process.env["CHAPERONE_IGNORE_PIN"]);
  let local: LocalInstall | null = null;
  let runningLocal = Boolean(handedOff);
  try {
    if (!handedOff) {
      local = findLocalInstall(resolve(cwd, scanned.cwd ?? "."));
      runningLocal = local !== null && local.root === realpathSync(packageRoot);
      if (!ignorePin && local && !runningLocal && local.version !== VERSION) {
        const bin = resolveLocalBin(local);
        const { exitLikeChild, runLocalCli } = await import("./run-local.ts");
        const env = { ...process.env, [LAUNCH_MARKER]: formatMarker({ version: local.version, pid: process.pid }) };
        return { kind: "exit", code: exitLikeChild(await runLocalCli(bin, args, env)) };
      }
    }
  } catch (error) {
    // Under the override, the lookup only supplies a note about a skipped version.
    if (!ignorePin) return failLocalInstall(error instanceof Error ? error.message : String(error), scanned);
  }

  const skippedLocal = ignorePin && local && !runningLocal && local.version !== VERSION ? local : null;
  if (skippedLocal) {
    logLine(`CHAPERONE_IGNORE_PIN is set: running ${VERSION}, ignoring local chaperone-cli ${skippedLocal.version}.`);
  }
  const defaultNote = retiredDefaultNote(VERSION);
  if (defaultNote) logLine(defaultNote);

  const project = readProjectPin(scanned, cwd);
  const pin = decidePin(project.pin, project.configLabel, VERSION, ignorePin);
  if (pin.kind === "fail") return fail(pin.message, scanned);
  if (pin.kind !== "continue") logLine(pin.message);

  if (command === "version") {
    const root = realpathSync(packageRoot);
    const origin = installOrigin(root) ?? `running from ${root}`;
    let details = ignorePin
      ? "invoked install; CHAPERONE_IGNORE_PIN is set"
      : `${origin}; this repository has no chaperone-cli in node_modules`;
    if (local) details = `${origin}; local install has the same version`;
    if (skippedLocal) details = `local install v${skippedLocal.version} skipped by CHAPERONE_IGNORE_PIN`;
    if (runningLocal) details = "local install";
    if (pin.kind === "match") details = `pinned in ${project.configLabel}: remove the field`;
    if (project.pin.kind === "invalid") details = `${project.configLabel}: ${project.pin.message}`;
    writeSync(1, `chaperone v${VERSION} (${details})\n`);
    return { kind: "exit", code: project.pin.kind === "invalid" ? EXIT.ERROR : EXIT.OK };
  }

  return { kind: "run-self" };
}
