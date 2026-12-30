import { neededTexts } from "../../../utils/regex-needs.ts";
import { createTextFinder } from "../../../utils/text-finder.ts";

/** Says for a regex in which files it can match: false is certain, true means that it has to be run. */
export type PatternFilter = (regex: RegExp) => (file: string) => boolean;

/**
 * Most regexes match nothing in most files. Reading a file once tells which of the texts they need
 * are in it, and so which of them can match there at all. A regex that isn't in `regexes` always can.
 * Made once for the regexes, then used for one set of files after another.
 *
 * A file that few regexes ask about, such as a large `.json` that only one rule looks at, is searched
 * for their own texts: that is quicker than one pass for all texts. From the third question on, that
 * pass is made and answers for every regex.
 */
export function createPatternFilter(regexes: readonly RegExp[]): (read: (file: string) => string | null) => PatternFilter {
  const needs = [...new Map(regexes.map((regex) => [String(regex), neededTexts(regex)]))];
  const whichOf = new Map(needs.map(([source], which) => [source, which]));
  /** For every text, the lists it is in, and the regex of each */
  const listsWith = new Map<string, { list: number; which: number }[]>();
  let lists = 0;
  for (const [which, [, needed]] of needs.entries()) {
    for (const texts of needed) {
      const list = lists++;
      for (const text of texts) {
        const already = listsWith.get(text);
        if (already) already.push({ list, which });
        else listsWith.set(text, [{ list, which }]);
      }
    }
  }
  const places = [...listsWith.values()];
  const listsOf = Uint16Array.from(needs, ([, needed]) => needed.length);
  let find: ((content: string) => number[]) | null = null;

  /** For every regex, how many of its lists have no text in the content. It can match when that is 0. */
  const missingIn = (content: string): Uint16Array => {
    find ??= createTextFinder([...listsWith.keys()]);
    const missing = listsOf.slice();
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
    const missingOf = new Map<string, Uint16Array>();
    const asked = new Map<string, { content: string; times: number }>();

    return (regex) => {
      const which = whichOf.get(String(regex));
      const needed = which === undefined ? [] : needs[which]![1];
      if (which === undefined || needed.length === 0) return () => true;
      const isQuick = needed.flat().length <= 4;

      return (file) => {
        let missing = missingOf.get(file);
        if (missing) return missing[which] === 0;

        const known = asked.get(file) ?? { content: read(file) ?? "", times: 0 };
        if (isQuick && known.times < 2) {
          known.times++;
          asked.set(file, known);
          return needed.every((texts) => texts.some((text) => known.content.includes(text)));
        }
        asked.delete(file);
        missing = missingIn(known.content);
        missingOf.set(file, missing);
        return missing[which] === 0;
      };
    };
  };
}
