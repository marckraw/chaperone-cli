/**
 * What a check found, kept on the disk for the next one, which then looks only at the files that
 * changed since. It is one file for each project and config, in node_modules/.cache/chaperone.
 *
 * Whether a file changed is told as git tells it, without reading it: by its size, its times and its
 * number on the disk. What is kept says which code made it: another Chaperone or Node never
 * uses it. It is written beside its place and then moved there, and has a checksum: one that is
 * damaged is as good as none.
 */

import { hash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, type Stats, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { FileIndex } from "../../utils/file-index.ts";
import type { TokenLists } from "../rules/utils/clones.ts";
import type { ImportEntry } from "../rules/utils/import-extractor.ts";
import type { CustomRule } from "../types.ts";
import type { AllFindings, Findings } from "./parts.ts";
import { type Answer, sameAnswers } from "./watched.ts";

/** The lists of numbers are kept apart, as they are: as text they would be several times as long. */
interface KeptTokens extends Pick<TokenLists, "paths" | "texts"> {
  counts: number[];
  /** Where the values are, in bytes from where the text ends */
  from: number;
  to: number;
  checksum: string;
}

type KeptFindings = Exclude<Findings, { kind: "code" | "failed" }> | { kind: "code"; tokens: KeptTokens };

/** Rules are named by their whole config, so one that changed isn't found. */
interface Kept {
  files: string[];
  /** For each of the files, null when it has to be looked at again */
  stamps: (string | null)[];
  /** What the rules that look at one file at a time found in these files */
  findings: Record<string, KeptFindings>;
  /** What the rules that need the project said */
  results: Record<string, Answer>;
  /** By file. A list, as a file can have the name of something that every object has. */
  imports: [file: string, entries: [source: string, line: number, kind: ImportEntry["kind"], isTypeImport: boolean][]][];
}

export interface Memory {
  /** Whether a file is as it was when the last check looked at it */
  isSame(file: string): boolean;
  /** What a rule found then in all files that are the same, and maybe in others. Null when it hasn't looked at them. */
  findings(rule: CustomRule): Findings | null;
  /** What a rule said then, if it would say it again */
  answer(rule: CustomRule): Answer | null;
  /** The imports of a file that is the same */
  imports(file: string): ImportEntry[] | null;
  /** Keeps what this check found instead. Nothing happens when nothing is new. */
  save(found: Found, unreadable: readonly string[]): void;
}

export interface Found {
  findings: ReadonlyMap<CustomRule, AllFindings>;
  results: ReadonlyMap<CustomRule, Answer>;
  imports: ReadonlyMap<string, ImportEntry[]>;
}

/** The folder for what is kept: in the nearest node_modules, not above the repository. */
export function memoryFolder(cwd: string): string | null {
  for (let folder = resolve(cwd); ; folder = dirname(folder)) {
    if (existsSync(join(folder, "node_modules"))) return join(folder, "node_modules", ".cache", "chaperone");
    if (existsSync(join(folder, ".git")) || dirname(folder) === folder) return null;
  }
}

/** Says when a file changes. Its content isn't in it, so a change that comes right after a look could be missed. */
export function stampOf(path: string, now: number): string | null {
  let stats: Stats;
  try {
    stats = statSync(path);
  } catch {
    return null;
  }
  const changed = Math.max(stats.mtimeMs, stats.ctimeMs);
  // Some disks count in whole seconds, or two. On others a change is told apart after a few milliseconds
  const settles = Number.isInteger(stats.ctimeMs / 1000) ? 2000 : 50;
  return changed > now - settles ? null : `${stats.mtimeMs} ${stats.ctimeMs} ${stats.size} ${stats.ino}`;
}

/** What made it: the code of this very Chaperone, and what that runs on. */
export function maker(code = resolve(import.meta.dirname, "../..")): string {
  const files = readdirSync(code, { recursive: true, encoding: "utf8" }).sort();
  const stamps = files.map((file) => {
    const { mtimeMs, ctimeMs, size } = statSync(join(code, file));
    return `${file} ${mtimeMs} ${ctimeMs} ${size}`;
  });
  const { resolve: find } = createRequire(import.meta.url);
  const packages = ["typescript", "picomatch"].map((name) => readFileSync(find(`${name}/package.json`), "utf8"));
  return hash("sha1", [process.version, process.arch, ...packages, ...stamps].join("\n"));
}

/** A project that is gone, or a check that was stopped while writing, leaves a file that nobody asks for again. */
const FORGET_AFTER_DAYS = 30;

function forgetOld(folder: string): void {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (statSync(path).mtimeMs < Date.now() - FORGET_AFTER_DAYS * 24 * 60 * 60 * 1000) rmSync(path, { force: true });
  }
}

const keyOf = (rule: CustomRule): string => hash("sha1", JSON.stringify(rule));

/** The first line says who made it, how long the text is and its checksum. Then come the text and the lists. */
function readKept(path: string, by: string): { kept: Kept; lists: Buffer } | null {
  let file: Buffer;
  try {
    file = readFileSync(path);
  } catch {
    return null;
  }
  const start = file.indexOf("\n") + 1;
  const [madeBy, length, checksum] = file.toString("utf8", 0, Math.max(0, start - 1)).split(" ");
  const text = file.subarray(start, start + Number(length));
  if (madeBy !== by || hash("sha1", text) !== checksum) return null;
  // SAFETY: the checksum says that it is as this very version of the code wrote it
  return { kept: JSON.parse(text.toString("utf8")) as Kept, lists: file.subarray(start + text.length) };
}

function writeKept(path: string, by: string, kept: Kept, lists: readonly Uint8Array[]): void {
  const text = Buffer.from(JSON.stringify(kept));
  const beside = `${path}.${process.pid}`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(beside, Buffer.concat([Buffer.from(`${by} ${text.length} ${hash("sha1", text)}\n`), text, ...lists]));
    renameSync(beside, path);
    forgetOld(dirname(path));
  } catch {
    // A folder that can't be written to, or a full disk: the next check looks at every file again
    try {
      rmSync(beside, { force: true });
    } catch {}
  }
}

export interface MemoryOptions {
  folder: string;
  /** The config that was asked for, when it isn't the project's own */
  config?: string;
  index: FileIndex;
}

export function openMemory({ folder, config = "", index }: MemoryOptions): Memory {
  const { root, files } = index;
  const path = join(folder, `${hash("sha1", `${root}\n${config}`).slice(0, 16)}.check`);
  const by = maker();
  const { kept, lists } = readKept(path, by) ?? { kept: null, lists: Buffer.alloc(0) };

  // Before any file is read: one that changes from here on has another stamp the next time
  const now = Date.now();
  const stamps = files.map((file) => stampOf(join(root, file), now));
  const stampThen = new Map(kept?.files.map((file, index) => [file, kept.stamps[index]]));
  const same = new Set(files.filter((file, index) => stamps[index] !== null && stamps[index] === stampThen.get(file)));
  const isSame = (file: string): boolean => same.has(file);

  /** The lists of a rule's tokens, or null when they are damaged. */
  const valuesOf = ({ from, to, checksum }: KeptTokens): Int32Array<ArrayBuffer> | null => {
    const bytes = Uint8Array.from(lists.subarray(from, to));
    return hash("sha1", bytes) === checksum ? new Int32Array(bytes.buffer) : null;
  };

  const importsThen = new Map(kept?.imports);

  const isNew = (found: Found): boolean =>
    !kept ||
    kept.files.length !== files.length ||
    !files.every(isSame) ||
    [...found.findings.keys()].some((rule) => !(keyOf(rule) in kept.findings)) ||
    [...found.results].some(([rule, { result }]) => kept.results[keyOf(rule)]?.result !== result) ||
    [...found.imports.keys()].some((file) => !importsThen.has(file));

  return {
    isSame,
    findings(rule) {
      const then = kept?.findings[keyOf(rule)];
      if (then?.kind !== "code") return then ?? null;
      const { paths, texts, counts } = then.tokens;
      const values = valuesOf(then.tokens);
      return values && { kind: "code", tokens: { paths, texts, counts: Int32Array.from(counts), values } };
    },
    answer(rule) {
      const then = kept?.results[keyOf(rule)];
      return then && sameAnswers(then.asked, index, isSame) ? then : null;
    },
    imports(file) {
      const then = isSame(file) ? importsThen.get(file) : undefined;
      return then?.map(([source, line, kind, isTypeImport]) => ({
        source,
        line,
        isTypeImport,
        isDynamic: kind === "dynamic",
        isRequire: kind === "require",
        kind,
      })) ?? null;
    },
    save(found, unreadable) {
      if (!isNew(found)) return;
      const cannotRead = new Set(unreadable);
      const next: Kept = {
        files: [...files],
        stamps: stamps.map((stamp, place) => (cannotRead.has(files[place]!) ? null : stamp)),
        findings: {},
        results: {},
        imports: Array.from(found.imports, ([file, entries]) => [
          file,
          entries.map(({ source, line, kind, isTypeImport }) => [source, line, kind, isTypeImport]),
        ]),
      };
      const nextLists: Uint8Array[] = [];
      let length = 0;
      for (const [rule, one] of found.findings) {
        if (one.kind === "failed") continue;
        if (one.kind !== "code") {
          next.findings[keyOf(rule)] = one;
          continue;
        }
        const { paths, texts, counts, values } = one.tokens;
        const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
        const place = { from: length, to: length + bytes.length, checksum: hash("sha1", bytes) };
        next.findings[keyOf(rule)] = { kind: "code", tokens: { paths, texts, counts: [...counts], ...place } };
        nextLists.push(bytes);
        length += bytes.length;
      }
      for (const [rule, one] of found.results) next.results[keyOf(rule)] = one;
      writeKept(path, by, next, nextLists);
    },
  };
}
