/** Runs the rules of a check, on several threads when there is enough to do to pay for starting them. */

import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { CustomRule } from "../types.ts";
import { runRule } from "./dispatch.ts";
import { conclude, type Done, type Work, workOn, worksInParts } from "./parts.ts";
import type { RuleResult, RuleRunnerOptions } from "../rules/types.ts";
import { getRuleContext } from "../rules/utils/rule-context.ts";

/** With more, a check takes more memory and hardly less time. */
const MAX_THREADS = 3;

/** Another thread pays off for every so many files. With fewer, starting it takes longer than it saves. */
export const FILES_A_THREAD = 1000;

/** So many that the threads finish at about the same time. */
const PARTS_A_THREAD = 4;

/** The result of every rule. */
export async function runRules(rules: readonly CustomRule[], given: RuleRunnerOptions): Promise<Map<CustomRule, RuleResult>> {
  const options = { ...given, context: getRuleContext(given) };
  const { index, changedFiles } = options.context;
  const { cwd, include, exclude } = options;
  const { files } = index;
  const inParts = rules.filter(worksInParts);
  const pays = Math.min(MAX_THREADS, availableParallelism(), 1 + Math.floor(files.length / FILES_A_THREAD));
  const threads = index.onDisk ? (options.threads ?? pays) : 1;
  const partSize = Math.max(1, Math.ceil(files.length / (threads * PARTS_A_THREAD)));
  const work: Work = { cwd, include, exclude, files, partSize, changedFiles, rules: inParts, next: new SharedArrayBuffer(4) };

  const workers = Array.from({ length: inParts.length === 0 ? 0 : threads - 1 }, () => startWorker(work));
  try {
    const results = new Map<CustomRule, RuleResult>();
    const here = async (): Promise<Done> => {
      // Rules that need the whole project at once. The workers are on the parts meanwhile.
      for (const rule of rules) if (!worksInParts(rule)) results.set(rule, await runRule(rule, options));
      return workOn(work, options.context);
    };
    const done = await Promise.all([here(), ...workers.map((worker) => worker.done)]);
    index.addUnreadable(done.flatMap(({ unreadable }) => unreadable));
    const parts = done.flatMap((one) => one.parts).sort((a, b) => a.part - b.part);
    for (const [place, rule] of inParts.entries()) results.set(rule, conclude(rule, parts.map(({ findings }) => findings[place]!), options));
    return results;
  } finally {
    await Promise.all(workers.map((worker) => worker.stop()));
  }
}

/** The package ships JavaScript, and the source runs as TypeScript */
const WORKER = new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js", import.meta.url);

/** A thread that takes parts. `done` fails when the thread does, or ends early: a check never goes on without its results. */
export function startWorker(work: Work, file = WORKER): { done: Promise<Done>; stop: () => Promise<number> } {
  const worker = new Worker(file, { workerData: work });
  const done = new Promise<Done>((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", (error) => reject(new Error(`A thread of the check failed: ${error.message}`, { cause: error })));
    worker.once("exit", (code) => reject(new Error(`A thread of the check ended without its results (exit code ${code})`)));
  });
  return { done, stop: () => worker.terminate() };
}
