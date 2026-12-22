/**
 * Where a type is written in TypeScript: `any`, `Function`, `React.FC`. The same word as a value, a
 * name or text isn't a type. TypeScript's own parser decides, loaded once a file may have a match.
 */

import type ts from "typescript";

export const TYPE_NAME = /^[\p{L}_$][\p{L}\p{N}_$]*(\.[\p{L}_$][\p{L}\p{N}_$]*)*$/u;

/** Whether a file can have types that this reads. */
export function hasReadableTypes(file: string): boolean {
  return /\.[mc]?tsx?$/i.test(file);
}

/**
 * What comes just before a type: a sign (`: any`, `=> any`, `...any`, the end of a comment), a word
 * (`as any`, `[K in any]`, `a is any`), or a new line.
 */
const BEFORE_A_TYPE = new RegExp(
  [
    "(?:^|\\n|[:|&<,([=>{?/]|\\.\\.\\.)",
    "(?<![\\p{L}\\p{N}_$])(?:as|extends|implements|keyof|readonly|satisfies|unique|new)",
    "\\[\\s*[\\p{L}\\p{N}_$]+\\s+in",
    "(?::|asserts)\\s*[\\p{L}\\p{N}_$]+\\s+is",
  ]
    .map((one) => `${one}\\s*$`)
    .join("|"),
  "u"
);

/** Enough to see the words before a type. Nothing but space in it counts as a new line. */
const LOOK_BACK = 200;

/**
 * A quick look, so that most files are never parsed: is the name there, with something before it
 * that comes before a type? It never misses one, and may take text for one.
 */
function mayHave(name: string): (content: string) => boolean {
  const parts = name.split(".");
  const spaced = parts.map((part) => part.replaceAll("$", "\\$")).join("\\s*\\.\\s*");
  const word = new RegExp(`(?<![\\p{L}\\p{N}_$])${spaced}(?![\\p{L}\\p{N}_$])`, "gu");
  return (content) => {
    if (!content.includes(parts[0] ?? "")) return false;
    for (const { index } of content.matchAll(word)) {
      if (BEFORE_A_TYPE.test(content.slice(Math.max(0, index - LOOK_BACK), index))) return true;
    }
    return false;
  };
}

function nameOf(ts: typeof import("typescript"), node: ts.Node, parents: readonly ts.Node[], source: ts.SourceFile): string | null {
  if (ts.isTypeReferenceNode(node)) return entityName(ts, node.typeName);
  // `class A extends B` names a value; `implements B` and an interface's `extends B` name a type
  const [owner, clause] = parents.slice(-2);
  if (owner && clause && ts.isHeritageClause(clause) && ts.isExpressionWithTypeArguments(node)) {
    const isClass = ts.isClassLike(owner) && clause.token === ts.SyntaxKind.ExtendsKeyword;
    return isClass ? null : node.expression.getText(source).replace(/\s+/g, "");
  }
  return ts.isTypeNode(node) && ts.isToken(node) ? node.getText(source) : null;
}

function entityName(ts: typeof import("typescript"), name: ts.EntityName): string {
  return ts.isIdentifier(name) ? name.text : `${entityName(ts, name.left)}.${name.right.text}`;
}

export interface TypePlace {
  name: string;
  start: number;
}

/** Finds the types with these names in one file after another, in the file's order. */
export function typeFinder(names: readonly string[]): (content: string, file: string) => Promise<TypePlace[]> {
  const wanted = new Set(names);
  const looks = names.map(mayHave);
  return async (content, file) => {
    if (!hasReadableTypes(file) || !looks.some((look) => look(content))) return [];
    const ts = (await import("typescript")).default;
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest);
    const places: TypePlace[] = [];
    const parents: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
      const name = nameOf(ts, node, parents, source);
      if (name !== null && wanted.has(name)) places.push({ name, start: node.getStart(source) });
      parents.push(node);
      ts.forEachChild(node, visit);
      parents.pop();
    };
    visit(source);
    return places;
  };
}
