import { neededTexts } from "../../../utils/regex-needs.ts";
import { createTextFinder } from "../../../utils/text-finder.ts";

/** Says for a regex in which files it can match: false is certain, true means that it has to be run. */
export type PatternFilter = (regex: RegExp) => (file: string) => boolean;

/**
 * Most regexes match nothing in most files. Reading a file once tells which of the texts they need
 * are in it, and so which of them can match there at all. A regex that isn't in `regexes` always can.
 * Made once for the regexes, then used for one set of files after another.
 */
export function createPatternFilter(regexes: readonly RegExp[]): (read: (file: string) => string | null) => PatternFilter {
  const needs = [...new Map(regexes.map((regex) => [String(regex), neededTexts(regex)]))];
  /** For every text, the lists it is in, and the regex of each */
  const listsWith = new Map<string, { list: number; which: number }[]>();
  let lists = 0;
  for (const [which, [, needed]] of needs.entries()) {
    for (const texts of needed) {
      const list = lists++;
      for (const text of texts) listsWith.set(text, [...(listsWith.get(text) ?? []), { list, which }]);
    }
  }
  const find = createTextFinder([...listsWith.keys()]);
  const places = [...listsWith.values()];

  /** For every regex, how many of its lists have no text in the content. It can match when that is 0. */
  const missingIn = (content: string): Uint16Array => {
    const missing = Uint16Array.from(needs, ([, needed]) => needed.length);
    const seen = new Uint8Array(lists);
    for (const place of find(content)) {
      for (const { list, which } of places[place]!) {
        if (seen[list] === 0) missing[which]!--;
        seen[list] = 1;
      }
    }
    return missing;
  };

  return (read) => {
    const cache = new Map<string, Uint16Array>();
    return (regex) => {
      const which = needs.findIndex(([source]) => source === String(regex));
      if (which === -1 || needs[which]![1].length === 0) return () => true;
      return (file) => {
        let missing = cache.get(file);
        if (!missing) {
          missing = missingIn(read(file) ?? "");
          cache.set(file, missing);
        }
        return missing[which] === 0;
      };
    };
  };
}
