import { neededTexts } from "../../../utils/regex-needs.ts";
import { createTextFinder } from "../../../utils/text-finder.ts";

/** Says for a regex in which files it can match: false is certain, true means that it has to be run. */
export type PatternFilter = (regex: RegExp) => (file: string) => boolean;

/**
 * Most regexes match nothing in most files. Reading a file once tells which of the texts they need
 * are in it, and so which of them can match there at all. A regex that isn't in `regexes` always can.
 *
 * A file that only a handful of patterns ever ask about (such as large `.json` or `.md` files hit
 * only by one global rule) is checked directly with `String#includes`, which runs at SIMD speed;
 * once a file is queried more often or by a pattern with many needed texts, one Aho-Corasick pass
 * answers every pattern at once and is cached.
 */
export function createPatternFilter(regexes: readonly RegExp[], read: (file: string) => string | null): PatternFilter {
  const needs = [...new Map(regexes.map((regex) => [String(regex), neededTexts(regex)]))];
  const regexIndex = new Map<string, number>();
  const textCounts = new Int32Array(needs.length);
  /** For every text, the lists it is in, and the regex of each */
  const listsWith = new Map<string, { list: number; which: number }[]>();
  let lists = 0;
  for (const [which, [source, needed]] of needs.entries()) {
    regexIndex.set(source, which);
    let count = 0;
    for (const texts of needed) {
      count += texts.length;
      const list = lists++;
      for (const text of texts) {
        const bucket = listsWith.get(text);
        if (bucket) bucket.push({ list, which });
        else listsWith.set(text, [{ list, which }]);
      }
    }
    textCounts[which] = count;
  }

  let finder: ((content: string) => number[]) | null = null;
  let places: { list: number; which: number }[][] | null = null;
  const baseMissing = Uint16Array.from(needs, ([, needed]) => needed.length);
  const cache = new Map<string, Uint16Array>();
  const contentCache = new Map<string, string>();
  const probes = new Map<string, number>();
  const seen = new Uint32Array(lists);
  let stamp = 0;

  const readOnce = (file: string): string => {
    let text = contentCache.get(file);
    if (text === undefined) {
      text = read(file) ?? "";
      contentCache.set(file, text);
    }
    return text;
  };

  const ensureFinder = (): { find: (content: string) => number[]; targets: { list: number; which: number }[][] } => {
    if (!finder) {
      finder = createTextFinder([...listsWith.keys()]);
      places = [...listsWith.values()];
    }
    return { find: finder, targets: places! };
  };

  /** For every regex, how many of its lists have no text in the file. It can match when that is 0. */
  const missingIn = (file: string): Uint16Array => {
    const cached = cache.get(file);
    if (cached) return cached;
    if (++stamp === 0xffffffff) {
      seen.fill(0);
      stamp = 1;
    }
    const mark = stamp;
    const { find, targets } = ensureFinder();
    const missing = new Uint16Array(baseMissing);
    const content = readOnce(file);
    contentCache.delete(file);
    probes.delete(file);
    const found = find(content);
    for (let i = 0; i < found.length; i++) {
      const entries = targets[found[i]!]!;
      for (let j = 0; j < entries.length; j++) {
        const entry = entries[j]!;
        if (seen[entry.list] !== mark) {
          seen[entry.list] = mark;
          missing[entry.which]!--;
        }
      }
    }
    cache.set(file, missing);
    return missing;
  };

  const directCheck = (content: string, needed: readonly (readonly string[])[]): boolean => {
    for (let i = 0; i < needed.length; i++) {
      const texts = needed[i]!;
      let any = false;
      for (let j = 0; j < texts.length; j++) {
        if (content.includes(texts[j]!)) {
          any = true;
          break;
        }
      }
      if (!any) return false;
    }
    return true;
  };

  return (regex) => {
    const which = regexIndex.get(String(regex));
    if (which === undefined) return () => true;
    const needed = needs[which]![1];
    if (needed.length === 0) return () => true;
    const small = textCounts[which]! <= 4;
    return (file) => {
      const cached = cache.get(file);
      if (cached) return cached[which] === 0;
      if (small) {
        const count = (probes.get(file) ?? 0) + 1;
        if (count <= 2) {
          probes.set(file, count);
          return directCheck(readOnce(file), needed);
        }
      }
      return missingIn(file)[which] === 0;
    };
  };
}
