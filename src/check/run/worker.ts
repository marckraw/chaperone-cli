/** A thread that takes parts of a check. */

import { parentPort, workerData } from "node:worker_threads";
import { type Work, workOn } from "./parts.ts";

// SAFETY: only threads.ts starts this file, with a Work as its data.
const done = await workOn(workerData as Work);

// The long lists are handed over, not copied
const lists = done.parts.flatMap(({ findings }) =>
  findings.flatMap((one) => (one.kind === "code" ? [one.tokens.counts, one.tokens.values, one.tokens.starts, one.tokens.ends] : []))
);
parentPort?.postMessage(done, lists.map((list) => list.buffer));
