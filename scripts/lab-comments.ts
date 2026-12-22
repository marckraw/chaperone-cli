/**
 * Does Chaperone see the same comments as TypeScript's own parser? `npm run lab:comments` compares
 * them on every app: a comment only one of the two sees is a mistake in how Chaperone reads code,
 * which every rule about code depends on.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import { z } from "zod";
import { createRuleContext } from "../src/check/rules/utils/rule-context.ts";
import { isMain } from "../tools/is-main.ts";
import { AppSchema, checkOut, chosenApps, git, record, root } from "./lab.ts";

const FILES = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";

export const CommentsSchema = z.object({
  app: z.string(),
  at: z.string(),
  chaperone: z.string(),
  commit: z.string(),
  files: z.number(),
  /** By TypeScript's parser */
  comments: z.number(),
  missed: z.number(),
  extra: z.number(),
  note: z.string().optional(),
});
export type CommentsRun = z.infer<typeof CommentsSchema>;

const TAGS = [
  ts.isJsxOpeningElement,
  ts.isJsxSelfClosingElement,
  ts.isJsxClosingElement,
  ts.isJsxOpeningFragment,
  ts.isJsxClosingFragment,
  ts.isJsxExpression,
];

/** Where each comment starts, by TypeScript's parser: comments are what stands between its tokens. */
export function commentStarts(file: string, content: string): Set<number> {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const starts = new Set<number>();
  const visit = (node: ts.Node): void => {
    // A JSDoc comment is a child of what it's on, also of the end of the file
    const children = node.getChildren(source).filter((child) => !ts.isJSDoc(child));
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    if (ts.isJsxText(node)) return;
    for (const range of ts.getLeadingCommentRanges(content, node.pos) ?? []) starts.add(range.pos);
    // What follows a tag's last token is text, and not a comment
    const parent = node.parent;
    const endsTag = parent.end === node.end && TAGS.some((isTag) => isTag(parent));
    if (endsTag) return;
    for (const range of ts.getTrailingCommentRanges(content, node.end) ?? []) starts.add(range.pos);
  };
  visit(source);
  return starts;
}

if (isMain(import.meta.url)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { record: { type: "string" } } });
  const chaperone = git(root, "describe", "--always", "--dirty", "--exclude", "*");
  for (const [name, folder] of chosenApps(positionals)) {
    const app = AppSchema.parse(JSON.parse(readFileSync(join(folder, "lab.json"), "utf8")));
    const context = createRuleContext(checkOut(name, app.repo, app.commit), ["**/node_modules/**"], {});
    const files = context.index.glob(FILES, []);
    const places: string[] = [];
    const run: CommentsRun = { app: name, at: new Date().toISOString(), chaperone, commit: app.commit, files: files.length, comments: 0, missed: 0, extra: 0 };
    for (const file of files) {
      const content = context.index.read(file) ?? "";
      const expected = commentStarts(file, content);
      const found = new Set(context.comments(file).map((comment) => comment.start));
      const missed = [...expected].filter((start) => !found.has(start));
      const extra = [...found].filter((start) => !expected.has(start));
      run.comments += expected.size;
      run.missed += missed.length;
      run.extra += extra.length;
      const place = (start: number): string => `${file}:${content.slice(0, start).split("\n").length}`;
      places.push(...missed.map((start) => `    ✗ missed: ${place(start)}`), ...extra.map((start) => `    ✗ not a comment: ${place(start)}`));
    }
    if (values.record !== undefined) record(folder, "comments.jsonl", { ...run, note: values.record });
    console.log(`${name}: ${run.comments} comments in ${run.files} files, ${run.missed} missed, ${run.extra} extra`);
    if (places.length > 0) console.log(places.slice(0, 20).join("\n"));
  }
}
