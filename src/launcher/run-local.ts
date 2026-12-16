/** Run the local npm installation and relay its exit status and signals. */

import { spawn } from "node:child_process";
import { constants } from "node:os";

export type ChildOutcome = { exitCode: number } | { signal: NodeJS.Signals };

/**
 * What the launcher does with the signals it receives while the local CLI runs as its child.
 *
 * On Windows, the child shares the console, so it gets Ctrl-C,
 * Ctrl-Break and the console's closing itself. "Sending" it a signal would terminate it outright
 * (TerminateProcess), with no cleanup and its own children left behind, so the launcher only
 * swallows them and waits. Elsewhere the launcher forwards them.
 */
export function signalHandling(platform: string): { forward: NodeJS.Signals[]; swallow: NodeJS.Signals[] } {
  return platform === "win32"
    ? { forward: [], swallow: ["SIGINT", "SIGBREAK", "SIGHUP"] }
    : { forward: ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"], swallow: [] };
}

/**
 * Run the local CLI as a child with this process's stdio, and report how it ended.
 */
export async function runLocalCli(
  bin: string,
  args: readonly string[],
  env: Record<string, string | undefined>,
  platform: string = process.platform
): Promise<ChildOutcome> {
  const child = spawn(process.execPath, [bin, ...args], { stdio: "inherit", env });
  const ended = new Promise<ChildOutcome>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exitCode, signal) => resolve(signal ? { signal } : { exitCode: exitCode ?? 2 }));
  });
  const { forward, swallow } = signalHandling(platform);
  const listeners = [
    ...forward.map((signal) => [signal, () => tryKill(child, signal)] as const),
    ...swallow.map((signal) => [signal, () => {}] as const),
  ];
  for (const [signal, listener] of listeners) {
    try {
      process.on(signal, listener);
    } catch {
      // A signal this platform does not know
    }
  }

  try {
    return await ended;
  } finally {
    for (const [signal, listener] of listeners) process.off(signal, listener);
  }
}

function tryKill(child: { kill(signal: NodeJS.Signals): void }, signal: NodeJS.Signals): void {
  try {
    child.kill(signal);
  } catch {}
}

/**
 * The exit code to end this process with: the child's, or for a child ended by a signal, 128 + the
 * signal number (as a shell reports it). Outside Windows the launcher first dies of the same signal
 * itself. On Windows "killing" itself would be TerminateProcess with exit code 1, which reads as
 * "violations found".
 */
export function exitLikeChild(outcome: ChildOutcome, platform: string = process.platform): number {
  if ("exitCode" in outcome) return outcome.exitCode;
  if (platform !== "win32") {
    try {
      process.kill(process.pid, outcome.signal);
    } catch {}
  }
  return 128 + (constants.signals[outcome.signal] ?? 0);
}
