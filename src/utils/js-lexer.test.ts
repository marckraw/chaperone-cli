import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { analyzeBrackets, type Comment, jsxEnabledFor, tokenize, type Token } from "./js-lexer.ts";

const summary = (tokens: Token[]) => tokens.map((token) => `${token.type}:${token.value}`);

describe("tokenize", () => {
  test("tells regex literals from division", () => {
    assert.deepStrictEqual(summary(tokenize("a / b / c")), ["name:a", "punct:/", "name:b", "punct:/", "name:c"]);
    assert.deepStrictEqual(summary(tokenize("x = /ab+c/g.test(s)")).slice(0, 3), ["name:x", "punct:=", "regex:/ab+c/g"]);
    assert.deepStrictEqual(summary(tokenize("return /[/]/")).slice(1), ["regex:/[/]/"]);
    assert.deepStrictEqual(summary(tokenize("(a) / 2")), ["punct:(", "name:a", "punct:)", "punct:/", "number:2"]);
  });

  test("skips comments and decodes string values", () => {
    assert.deepStrictEqual(summary(tokenize('// a\n/* b */ "x\\"y" \'z\'')), ['string:x"y', "string:z"]);
  });

  test("tokenizes expressions inside nested template literals", () => {
    const tokens = tokenize("`a${`b${inner}`}c` + `plain`");
    assert.deepStrictEqual(summary(tokens), ["name:inner", "template:", "template:", "punct:+", "template:plain"]);
    assert.strictEqual(tokens[2]!.hasSubstitutions, true);
  });

  test("treats JSX text as text, but tokenizes JSX expressions", () => {
    const tokens = tokenize(`const el = <div className="a'b">Don't {value} <>{"x"}</></div>; next`);
    assert.deepStrictEqual(summary(tokens), [
      "name:const",
      "name:el",
      "punct:=",
      "name:value",
      "string:x",
      "jsx:",
      "punct:;",
      "name:next",
    ]);
  });

  test("does not treat generics as JSX", () => {
    const tokens = tokenize("const f = <T,>(x: T) => x; useState<string>(''); type F = <U>(u: U) => U;");
    assert.strictEqual(tokens.some((token) => token.type === "jsx"), false);
  });

  test("never enables JSX for .ts files", () => {
    assert.strictEqual(jsxEnabledFor("a.ts"), false);
    assert.strictEqual(jsxEnabledFor("a.d.ts"), false);
    assert.strictEqual(jsxEnabledFor("a.mts"), false);
    assert.strictEqual(jsxEnabledFor("a.tsx"), true);
    assert.strictEqual(jsxEnabledFor("a.js"), true);
    assert.strictEqual(tokenize("const a = <string>b;", { jsx: false }).some((token) => token.type === "jsx"), false);
  });

  test("never throws on malformed input", () => {
    for (const source of ["`unterminated ${", '"open', "/unclosed", "<div><p>", "{{{", "a ? <b : c", "#!/bin/sh\nx"]) {
      assert.doesNotThrow(() => tokenize(source));
    }
  });
});

describe("analyzeBrackets", () => {
  test("pairs brackets and records depth", () => {
    const tokens = tokenize("f(a, [b], { c })");
    const { partner, depth } = analyzeBrackets(tokens);
    const open = tokens.findIndex((token) => token.value === "(");
    const close = tokens.findIndex((token) => token.value === ")");
    assert.strictEqual(partner[open], close);
    assert.strictEqual(depth[tokens.findIndex((token) => token.value === "c")], 2);
  });
});

describe("tokenize: TypeScript operators", () => {
  test("a non-null assertion before / is division, not a regex", () => {
    const tokens = tokenize("const pct = Math.round((done! / total) * 100); // %\nexport const after = 1;", { jsx: false });
    assert.strictEqual(tokens.some((token) => token.type === "regex"), false);
    assert.ok(tokens.map((token) => token.value).includes("after"));
    assert.strictEqual(tokenize("if (!/x/.test(s)) {}").some((token) => token.type === "regex"), true);
  });

  test("||, && and ?? are single tokens", () => {
    assert.deepStrictEqual(summary(tokenize("a || b && c ?? d")).filter((entry) => entry.startsWith("punct")), [
      "punct:||",
      "punct:&&",
      "punct:??",
    ]);
  });

  test("multi-letter generic signatures in .tsx are not JSX", () => {
    const tokens = tokenize(
      "type P = { render: <TItem>(item: TItem) => void; map: <TKey = string>(k: TKey) => TKey };\nconst later = 1;"
    );
    assert.strictEqual(tokens.some((token) => token.type === "jsx"), false);
    assert.ok(tokens.map((token) => token.value).includes("later"));
    // A real element followed by parenthesised text is still JSX
    assert.strictEqual(tokenize("const el = <Label>(optional)</Label>;").some((token) => token.type === "jsx"), true);
  });
});

describe("comments", () => {
  test("reports the comments it skips, and never the ones inside strings, templates or regexes", () => {
    const code = [
      "// line",
      "const a = '/* not */'; /** doc */",
      "const b = `// not ${/* inside */ 1}`;",
      "const c = /\\/*x/; /* open",
    ].join("\n");
    const comments: Comment[] = [];
    tokenize(code, { comments });
    assert.deepStrictEqual(comments.map(({ start, end, block, closed }) => [code.slice(start, end), block, closed]), [
      ["// line", false, true],
      ["/** doc */", true, true],
      ["/* inside */", true, true],
      ["/* open", true, false],
    ]);
  });

  test("what follows { in JSX, or ${ in a template, starts an expression whatever came before it", () => {
    const code = 'x = <Row open={false} icon={<b>Hi there</b>} />;\n/** After */\ny = 1;';
    const comments: Comment[] = [];
    assert.deepStrictEqual(summary(tokenize(code, { comments })).filter((one) => one.startsWith("name")), ["name:x", "name:false", "name:y"]);
    assert.deepStrictEqual(comments.map(({ start, end }) => code.slice(start, end)), ["/** After */"]);
    assert.ok(summary(tokenize("x = <Row a={b} c={/[}]/} />; z")).includes("regex:/[}]/"));
    assert.ok(summary(tokenize("`${a}${/[}]/.source}`")).includes("regex:/[}]/"));
  });

  test("reports comments inside JSX expressions", () => {
    const code = "const a = <div>{/* note */}<b x={1 /* one */} /></div>;";
    const comments: Comment[] = [];
    tokenize(code, { comments });
    assert.deepStrictEqual(comments.map(({ start, end }) => code.slice(start, end)), ["/* note */", "/* one */"]);
  });
});

describe("tokenize: jsxContents", () => {
  test("emits tags, attributes, attribute strings, text and expression containers", () => {
    const tokens = tokenize(
      `const a = <motion.div className="x  y" {...rest} on={() => go(1)}>Hi there <B k='v' /></motion.div>;`,
      { jsxContents: true }
    );
    assert.deepStrictEqual(summary(tokens), [
      "name:const",
      "name:a",
      "punct:=",
      "punct:<",
      "name:motion.div",
      "name:className",
      "punct:=",
      "string:x  y",
      "punct:{",
      "punct:...",
      "name:rest",
      "punct:}",
      "name:on",
      "punct:=",
      "punct:{",
      "punct:(",
      "punct:)",
      "punct:=>",
      "name:go",
      "punct:(",
      "number:1",
      "punct:)",
      "punct:}",
      "punct:>",
      "jsx-text:Hi there",
      "punct:<",
      "name:B",
      "name:k",
      "punct:=",
      "string:v",
      "punct:/>",
      "punct:</",
      "name:motion.div",
      "punct:>",
      "punct:;",
    ]);
  });

  test("whitespace between tags is one empty jsx-text token, and text is trimmed and collapsed", () => {
    const tokens = tokenize("const a = (\n  <p>\n    <b />\n    two   words\n  </p>\n);", { jsxContents: true });
    assert.deepStrictEqual(tokens.filter((token) => token.type === "jsx-text").map((token) => token.value), ["", "two words"]);
  });

  test("an element is an operand, so a / after it divides; fragments and nested elements work", () => {
    const tokens = tokenize("const a = <><b>{c}</b></> / 2;", { jsxContents: true });
    assert.strictEqual(tokens.some((token) => token.type === "regex"), false);
    assert.deepStrictEqual(summary(tokens).slice(3), [
      "punct:<",
      "punct:>",
      "punct:<",
      "name:b",
      "punct:>",
      "punct:{",
      "name:c",
      "punct:}",
      "punct:</",
      "name:b",
      "punct:>",
      "punct:</",
      "punct:>",
      "punct:/",
      "number:2",
      "punct:;",
    ]);
  });

  test("without jsxContents an element stays one jsx token", () => {
    assert.deepStrictEqual(summary(tokenize('const a = <div className="x">t</div>;')), [
      "name:const",
      "name:a",
      "punct:=",
      "jsx:",
      "punct:;",
    ]);
  });

  test("never throws on malformed JSX", () => {
    for (const source of ["<div><p>", "<a b={", "<a b='x", "</", "<>{</>", "<a>{`${</a>"]) {
      assert.doesNotThrow(() => tokenize(source, { jsxContents: true }));
    }
  });
});
