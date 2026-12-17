/**
 * Notice that the process that started Chaperone has gone away.
 *
 * A package manager or CI runner that is ended by a signal sent to it alone (not to its process
 * group) exits without stopping its children. The orphaned Chaperone is reparented to init or a
 * subreaper, and `process.ppid` stops naming the process that started it.
 */

export interface ParentWatchOptions {
  /** Called once, when the process that started this one is no longer its parent */
  onOrphaned: () => void;
  /** How often to look at the parent process id */
  intervalMs?: number;
  /** Reads the parent process id */
  readParentPid?: () => number;
  platform?: string;
}

/**
 * Look at the parent process id every `intervalMs` and call `onOrphaned` once it has changed.
 * The timer never keeps the process alive. Returns a function that stops watching.
 *
 * Windows does not reparent: `process.ppid` keeps naming the parent after it exits, and reading it
 * takes a snapshot of every process. There it does nothing.
 */
export function watchParent({
  onOrphaned,
  intervalMs = 1000,
  readParentPid = () => process.ppid,
  platform = process.platform,
}: ParentWatchOptions): () => void {
  if (platform === "win32") return () => {};
  const startParentPid = readParentPid();
  const timer = setInterval(() => {
    if (readParentPid() === startParentPid) return;
    clearInterval(timer);
    onOrphaned();
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
