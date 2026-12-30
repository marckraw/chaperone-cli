/** Runs the rules of a check, on several threads when there is enough to do to pay for starting them. */

import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { CustomRule } from "../types.ts";
import { runRule } from "./dispatch.ts";
import {
  type AllFindings,
  conclude,
  type Done,
  type Findings,
  findingsIn,
  hasFailed,
  type Part,
  type PartsRule,
  together,
  type Work,
  workOn,
  worksInParts,
} from "./parts.ts";
import { type Answer, type Asked, askedOfAll, watched, withKnownImports } from "./watched.ts";
import type { RuleResult, RuleRunnerOptions } from "../rules/types.ts";
import type { ImportEntry } from "../rules/utils/import-extractor.ts";
import { getRuleContext } from "../rules/utils/rule-context.ts";

/** With more, a check takes more memory and hardly less time. */
const MAX_THREADS = 3;

/** Another thread pays off for every so many files. With fewer, starting it takes longer than it saves. */
export const FILES_A_THREAD = 1000;

/** So many that the threads finish at about the same time. */
const PARTS_A_THREAD = 4;

/** Rules that need the whole project, and get all they know of it from their context: the same questions give the same result. */
const ASKS_ONLY_THE_CONTEXT: ReadonlySet<CustomRule["type"]> = new Set<CustomRule["type"]>(["files", "symbol-reference"]);

function inPartsOf(size: number, files: readonly string[], rules: readonly PartsRule[]): Part[] {
  if (rules.length === 0) return [];
  return Array.from({ length: Math.ceil(files.length / size) }, (_, part) => ({ files: files.slice(part * size, (part + 1) * size), rules }));
}

/** The result of every rule. What the memory has is used as it is, and the rest is looked at. */
export async function runRules(rules: readonly CustomRule[], given: RuleRunnerOptions): Promise<Map<CustomRule, RuleResult>> {
  const options = { ...given, context: getRuleContext(given) };
  const { cwd, include, exclude, context } = options;
  const { index, changedFiles } = context;
  const { files } = index;
  // The findings in a file that is the same are the same with --since, but not what a rule says of all files
  const memory = options.memory;
  const answers = changedFiles ? undefined : memory;
  const toKeep = { findings: new Map<PartsRule, AllFindings>(), results: new Map<CustomRule, Answer>(), imports: new Map<string, ImportEntry[]>() };

  const inParts = rules.filter(worksInParts);
  const known = new Map(inParts.flatMap((rule) => {
    const findings = memory?.findings(rule);
    return findings ? [[rule, findingsIn(findings, memory!.isSame)] as const] : [];
  }));
  const unknown = inParts.filter((rule) => !known.has(rule));
  const changed = memory ? files.filter((file) => !memory.isSame(file)) : files;
  const same = memory && unknown.length > 0 ? files.filter(memory.isSame) : [];
  const toLookAt = changed.length + same.length;

  const pays = Math.min(MAX_THREADS, availableParallelism(), 1 + Math.floor(toLookAt / FILES_A_THREAD));
  const threads = index.onDisk ? (options.threads ?? pays) : 1;
  const partSize = Math.max(1, Math.ceil(toLookAt / (threads * PARTS_A_THREAD)));
  const parts = [...inPartsOf(partSize, changed, inParts), ...inPartsOf(partSize, same, unknown)];
  const work: Work = { cwd, include, exclude, parts, changedFiles, next: new SharedArrayBuffer(4) };

  /** What a rule says, or said when it would say that again. */
  const sayAgain = async (rule: CustomRule, say: () => Promise<{ result: RuleResult; asked: Asked | null }>): Promise<RuleResult> => {
    const { result, asked } = answers?.answer(rule) ?? (await say());
    if (asked && !hasFailed(result)) toKeep.results.set(rule, { result, asked });
    return result;
  };

  const knowing = memory ? withKnownImports(context, memory, toKeep.imports) : context;
  const runWhole = async (rule: CustomRule): Promise<RuleResult> => {
    if (!answers || !ASKS_ONLY_THE_CONTEXT.has(rule.type)) return runRule(rule, { ...options, context: knowing });
    return sayAgain(rule, async () => {
      const watch = watched(context);
      return { result: await runRule(rule, { ...options, context: watch.context }), asked: watch.asked() };
    });
  };

  const resultOf = async (rule: PartsRule, findings: AllFindings): Promise<RuleResult> => {
    // Comparing all code is most of the work of this one, so what it says is kept too
    if (!answers || rule.type !== "no-repeats" || rule.of !== "code") return conclude(rule, findings, options);
    return sayAgain(rule, async () => ({ result: conclude(rule, findings, options), asked: askedOfAll(index, rule.files, rule.exclude ?? []) }));
  };

  const workers = Array.from({ length: parts.length === 0 ? 0 : threads - 1 }, () => startWorker(work));
  try {
    const results = new Map<CustomRule, RuleResult>();
    const here = async (): Promise<Done> => {
      // Rules that need the whole project at once. The workers are on the parts meanwhile.
      for (const rule of rules) if (!worksInParts(rule)) results.set(rule, await runWhole(rule));
      return workOn(work, context);
    };
    const done = await Promise.all([here(), ...workers.map((worker) => worker.done)]);
    index.addUnreadable(done.flatMap(({ unreadable }) => unreadable));
    const found = new Map<PartsRule, Findings[]>(inParts.map((rule) => [rule, known.has(rule) ? [known.get(rule)!] : []]));
    for (const one of done.flatMap(({ parts }) => parts)) {
      for (const [place, rule] of parts[one.part]!.rules.entries()) found.get(rule)!.push(one.findings[place]!);
    }
    for (const [rule, findings] of found) {
      const all = together(findings);
      toKeep.findings.set(rule, all);
      results.set(rule, await resultOf(rule, all));
    }
    answers?.save(toKeep, index.unreadable());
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
