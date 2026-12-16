/**
 * The recursion guard's environment marker. Pure.
 * The marker applies only to the direct child it was set for. The child removes it before
 * running commands so a rule can launch Chaperone normally in another package.
 */

export const LAUNCH_MARKER = "CHAPERONE_LAUNCHED";

export interface LaunchMarker {
  /** The version the launcher meant to run */
  version: string;
  /** The launcher's pid */
  pid: number;
}

export function formatMarker(marker: LaunchMarker): string {
  return `${marker.version} spawn ${marker.pid}`;
}

export function parseMarker(value: string | undefined): LaunchMarker | null {
  if (!value) return null;
  const match = /^(\S+) spawn (\d+)$/.exec(value.trim());
  if (!match) return null;
  return { version: match[1]!, pid: Number(match[2]) };
}

/**
 * True when this process is the one the marker was made for (and not a process further down
 * that inherited it).
 */
export function isOwnMarker(marker: LaunchMarker, parentPid: number): boolean {
  return marker.pid === parentPid;
}
