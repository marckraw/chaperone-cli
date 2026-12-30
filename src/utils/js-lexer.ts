/**
 * A small, forgiving JavaScript / TypeScript / JSX tokenizer.
 *
 * It exists to find module references (imports, re-exports, dynamic imports,
 * require calls) and top-level declarations reliably without a full parser:
 * comments, string literals, template literals (including nested `${}`),
 * regular expression literals and JSX text are recognised, so text inside them
 * is never mistaken for code. It never throws; malformed input degrades to
 * best-effort tokens.
 *
 * Pure TypeScript with no native code or dependencies.
 */

export type TokenType = "name" | "punct" | "string" | "template" | "regex" | "number" | "jsx" | "jsx-text";

export interface Token {
  type: TokenType;
  /**
   * name: the identifier; punct: the punctuator; string: the unquoted value;
   * template: the raw text when it has no substitutions ("" otherwise);
   * regex/number: the source text; jsx: "" (a whole JSX element);
   * jsx-text: JSX text, trimmed, its whitespace collapsed, "" for whitespace alone (only with `jsxContents`)
   */
  value: string;
  start: number;
  end: number;
  /** Templates only: whether the template contains `${...}` */
  hasSubstitutions?: boolean;
}

export interface TokenizeOptions {
  /** Recognise JSX (default: true). Disable for .ts files, where `<T>x` is a type assertion. */
  jsx?: boolean;
  /** When given, every comment the tokenizer skips is appended here, in source order. */
  comments?: Comment[];
  /**
   * Emit what is inside JSX elements instead of one `jsx` token per element: tag and
   * attribute names (`name`), `<`, `</`, `>`, `/>`, `=`, `{` and `}` (`punct`), attribute
   * strings (`string`, raw), text (`jsx-text`) and the code inside `{...}`. Default: false.
   */
  jsxContents?: boolean;
}

/** A comment the tokenizer skipped: `// …` or `/* … *\/` */
export interface Comment {
  start: number;
  /** Offset just past the comment (the end of the file for an unclosed block comment) */
  end: number;
  block: boolean;
  /** Block comments only: false when no `*\/` closes it */
  closed: boolean;
}

/** Keywords after which a `/` starts a regex and a `<` may start JSX */
const EXPRESSION_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
  "default",
  "extends",
]);

const MAX_NESTING = 1000;

const F_SPACE = 1;
const F_ID_START = 2;
const F_ID_PART = 4;
const F_JSX_TAG = 8;
const F_JSX_ATTR_STOP = 16;

const CHAR_FLAGS = new Uint8Array(128);
const ASCII_CHARS = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code));

for (let code = 0; code < 128; code++) {
  let flags = 0;
  if (code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12) {
    flags |= F_SPACE | F_JSX_ATTR_STOP;
  }
  if ((code >= 97 && code <= 122) || (code >= 65 && code <= 90) || code === 36 || code === 95) {
    flags |= F_ID_START | F_ID_PART | F_JSX_TAG;
  }
  if (code >= 48 && code <= 57) {
    flags |= F_ID_PART | F_JSX_TAG;
  }
  if (code === 46 || code === 58 || code === 45) {
    flags |= F_JSX_TAG;
  }
  if (code === 61 || code === 47 || code === 62 || code === 123 || code === 125 || code === 34 || code === 39 || code === 60) {
    flags |= F_JSX_ATTR_STOP;
  }
  CHAR_FLAGS[code] = flags;
}

function isIdentifierStart(code: number): boolean {
  return code < 128 ? (CHAR_FLAGS[code]! & F_ID_START) !== 0 : code > 127;
}

function isIdentifierPart(code: number): boolean {
  return code < 128 ? (CHAR_FLAGS[code]! & F_ID_PART) !== 0 : code > 127;
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isNonAsciiWhitespace(code: number): boolean {
  return (
    code === 0xa0 ||
    code === 0xfeff ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  );
}

function isWhitespace(code: number): boolean {
  return code < 128 ? (CHAR_FLAGS[code]! & F_SPACE) !== 0 : isNonAsciiWhitespace(code);
}

function isJsxTagChar(code: number): boolean {
  return code < 128 && (CHAR_FLAGS[code]! & F_JSX_TAG) !== 0;
}

function isJsxAttrStop(code: number): boolean {
  return code < 128 ? (CHAR_FLAGS[code]! & F_JSX_ATTR_STOP) !== 0 : isNonAsciiWhitespace(code);
}

const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  b: "\b",
  f: "\f",
  v: "\v",
  "0": "\0",
};

function decodeEscapes(raw: string): string {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g, (_, escape: string) => {
    if (escape.startsWith("u{")) return String.fromCodePoint(Number.parseInt(escape.slice(2, -1), 16));
    if (escape.startsWith("u") && escape.length === 5) return String.fromCharCode(Number.parseInt(escape.slice(1), 16));
    if (escape.startsWith("x") && escape.length === 3) return String.fromCharCode(Number.parseInt(escape.slice(1), 16));
    if (escape === "\n" || escape === "\r\n" || escape === "\r") return "";
    return SIMPLE_ESCAPES[escape] ?? escape;
  });
}

/**
 * Tokenize source code. Never throws.
 */
export function tokenize(code: string, options: TokenizeOptions = {}): Token[] {
  const jsx = options.jsx ?? true;
  const jsxContents = options.jsxContents ?? false;
  const comments = options.comments;
  const tokens: Token[] = [];
  const length = code.length;
  let pos = 0;
  let nesting = 0;
  /** With jsxContents: the index of the token that closed the last top-level JSX element */
  let jsxEnd = -1;
  /** How many tokens there were when the current `{` or `${` opened: its code starts an expression */
  let opened = 0;

  if (code.charCodeAt(0) === 0xfeff) pos = 1;
  if (code.startsWith("#!", pos)) {
    const end = code.indexOf("\n", pos);
    pos = end === -1 ? length : end;
  }

  const push = (type: TokenType, value: string, start: number, end: number): void => {
    tokens.push({ type, value, start, end });
  };

  /** Whether a token ends an operand (a value), after which `/` divides and `<` compares */
  const endsOperand = (token: Token | undefined): boolean => {
    if (!token) return false;
    switch (token.type) {
      case "name":
        return !EXPRESSION_KEYWORDS.has(token.value);
      case "punct":
        return token.value === ")" || token.value === "]" || token.value === "}";
      default:
        return true;
    }
  };

  /** Whether the next token may start an expression (so `/` is a regex and `<` may be JSX) */
  const expressionAllowed = (): boolean => {
    const previous = tokens[tokens.length - 1];
    if (!previous || tokens.length === opened) return true;
    // A JSX element is an operand, like the single `jsx` token it otherwise is
    if (tokens.length - 1 === jsxEnd) return false;
    switch (previous.type) {
      case "name":
        return EXPRESSION_KEYWORDS.has(previous.value);
      case "punct":
        if (previous.value === "!") {
          // TypeScript non-null assertion `value! / 2` versus logical not `!/re/.test(s)`
          return !endsOperand(tokens[tokens.length - 2]);
        }
        return !(
          previous.value === ")" ||
          previous.value === "]" ||
          previous.value === "}" ||
          previous.value === "++" ||
          previous.value === "--"
        );
      default:
        return false;
    }
  };

  const skipTrivia = (): void => {
    while (pos < length) {
      const code0 = code.charCodeAt(pos);
      if (code0 < 128 ? (CHAR_FLAGS[code0]! & F_SPACE) !== 0 : isNonAsciiWhitespace(code0)) {
        pos++;
        continue;
      }
      if (code0 === 47 /* / */) {
        const next = code.charCodeAt(pos + 1);
        if (next === 47) {
          const end = code.indexOf("\n", pos + 2);
          const stop = end === -1 ? length : end;
          if (comments) comments.push({ start: pos, end: stop, block: false, closed: true });
          pos = stop;
          continue;
        }
        if (next === 42) {
          const end = code.indexOf("*/", pos + 2);
          const stop = end === -1 ? length : end + 2;
          if (comments) comments.push({ start: pos, end: stop, block: true, closed: end !== -1 });
          pos = stop;
          continue;
        }
      }
      break;
    }
  };

  const readString = (quote: number): void => {
    const start = pos;
    pos++;
    let hasEscape = false;
    while (pos < length) {
      const current = code.charCodeAt(pos);
      if (current === quote) {
        const raw = code.slice(start + 1, pos);
        pos++;
        push("string", hasEscape ? decodeEscapes(raw) : raw, start, pos);
        return;
      }
      if (current === 92 /* \ */) {
        hasEscape = true;
        pos += 2;
        continue;
      }
      if (current === 10 || current === 13) {
        break; // unterminated: recover at the end of the line
      }
      pos++;
    }
    const raw = code.slice(start + 1, pos);
    push("string", hasEscape ? decodeEscapes(raw) : raw, start, pos);
  };

  const readTemplate = (): void => {
    const start = pos;
    pos++;
    let hasSubstitutions = false;
    while (pos < length) {
      const current = code.charCodeAt(pos);
      if (current === 92 /* \ */) {
        pos += 2;
        continue;
      }
      if (current === 96 /* ` */) {
        pos++;
        tokens.push({
          type: "template",
          value: hasSubstitutions ? "" : code.slice(start + 1, pos - 1),
          start,
          end: pos,
          hasSubstitutions,
        });
        return;
      }
      if (current === 36 /* $ */ && code.charCodeAt(pos + 1) === 123 /* { */) {
        hasSubstitutions = true;
        pos += 2;
        lexCode(true);
        continue;
      }
      pos++;
    }
    tokens.push({ type: "template", value: "", start, end: pos, hasSubstitutions: true });
  };

  /** Try to read a regex literal at `/`. Returns false when it cannot be one. */
  const readRegex = (): boolean => {
    const start = pos;
    let index = pos + 1;
    let inClass = false;
    while (index < length) {
      const current = code.charCodeAt(index);
      if (current === 10 || current === 13) return false;
      if (current === 92 /* \ */) {
        index += 2;
        continue;
      }
      if (inClass) {
        if (current === 93 /* ] */) inClass = false;
      } else if (current === 91 /* [ */) {
        inClass = true;
      } else if (current === 47 /* / */) {
        break;
      }
      index++;
    }
    if (index >= length) return false;
    index++;
    while (index < length && isIdentifierPart(code.charCodeAt(index))) index++;
    push("regex", code.slice(start, index), start, index);
    pos = index;
    return true;
  };

  /** `type Name =` or `type Name<...> =` right before the current `<`: a type, not JSX */
  const inTypeAliasHead = (): boolean => {
    let index = tokens.length - 1;
    if (tokens[index]?.value !== "=") return false;
    index--;
    if (tokens[index]?.value === ">") {
      let depth = 0;
      for (; index >= 0; index--) {
        const value = tokens[index]!.value;
        if (value === ">") depth++;
        else if (value === "<" && --depth === 0) break;
      }
      index--;
    }
    return tokens[index]?.type === "name" && tokens[index - 1]?.type === "name" && tokens[index - 1]!.value === "type";
  };

  /**
   * After the `>` of `<Name>`: a parenthesised parameter list followed by `=>` or `:`
   * makes it a generic signature (`<TItem>(item: TItem) => void`), not a JSX element.
   */
  const isGenericSignature = (afterAngle: number): boolean => {
    let index = afterAngle;
    while (index < length && isWhitespace(code.charCodeAt(index))) index++;
    if (code.charCodeAt(index) !== 40 /* ( */) return false;
    let depth = 0;
    for (; index < length; index++) {
      const ch = code.charCodeAt(index);
      if (ch === 40 /* ( */) depth++;
      else if (ch === 41 /* ) */ && --depth === 0) break;
      else if (ch === 10 /* \n */ && depth === 0) return false;
    }
    index++;
    while (index < length && isWhitespace(code.charCodeAt(index))) index++;
    const after = code.charCodeAt(index);
    return (after === 61 /* = */ && code.charCodeAt(index + 1) === 62 /* > */) || after === 58 /* : */;
  };

  /** At `<` in expression position: an element or fragment, or a generic `<T,>` / `<T extends X>` */
  const looksLikeJsx = (): boolean => {
    const next = code.charCodeAt(pos + 1);
    if (next === 62 /* > */) return true;
    if (!isIdentifierStart(next)) return false;
    if (inTypeAliasHead()) return false;

    let index = pos + 1;
    while (index < length && isJsxTagChar(code.charCodeAt(index))) index++;
    while (index < length && isWhitespace(code.charCodeAt(index))) index++;
    const after = code.charCodeAt(index);

    if (after === 44 /* , */) return false; // <T,>(x) => ...
    if (after === 61 /* = */ && code.charCodeAt(index + 1) !== 62 /* > */) return false; // <T = Default>(x) => ...
    if (after === 101 /* e */ && code.startsWith("extends", index)) {
      const c7 = code.charCodeAt(index + 7);
      if (!(c7 < 128 && ((CHAR_FLAGS[c7]! & F_ID_PART) !== 0 || c7 === 61))) return false;
    }
    if (after === 62 /* > */ && next >= 65 && next <= 90 && isGenericSignature(index + 1)) {
      return false; // <TItem>(item: TItem) => void in a type position
    }
    return true;
  };

  const skipJsxTrivia = (): void => {
    skipTrivia();
  };

  /**
   * With jsxContents: the JSX text between `from` and `to` as one token, trimmed, its
   * whitespace collapsed; whitespace alone (a line break between two tags) has the value "".
   */
  const pushJsxText = (from: number, to: number): void => {
    if (!jsxContents || from >= to) return;
    let start = from;
    let end = to;
    while (start < end && isWhitespace(code.charCodeAt(start))) start++;
    while (end > start && isWhitespace(code.charCodeAt(end - 1))) end--;
    if (start < end) {
      let needsCollapse = false;
      let prevSpace = false;
      for (let index = start; index < end; index++) {
        const ch = code.charCodeAt(index);
        if (ch === 32) {
          if (prevSpace) {
            needsCollapse = true;
            break;
          }
          prevSpace = true;
        } else if (isWhitespace(ch)) {
          needsCollapse = true;
          break;
        } else {
          prevSpace = false;
        }
      }
      const raw = code.slice(start, end);
      push("jsx-text", needsCollapse ? raw.replace(/\s+/g, " ") : raw, start, end);
    } else {
      push("jsx-text", "", from, to);
    }
  };

  /** A `{...}` in JSX: its code, plus (with jsxContents) the braces themselves */
  const readJsxExpression = (): void => {
    if (jsxContents) push("punct", "{", pos, pos + 1);
    pos++;
    if (lexCode(true) && jsxContents) push("punct", "}", pos - 1, pos);
  };

  const readJsxChildren = (): void => {
    let textStart = pos;
    while (pos < length) {
      const current = code.charCodeAt(pos);
      if (current === 123 /* { */) {
        pushJsxText(textStart, pos);
        readJsxExpression();
        textStart = pos;
        continue;
      }
      if (current === 60 /* < */) {
        pushJsxText(textStart, pos);
        if (code.charCodeAt(pos + 1) === 47 /* / */) {
          const end = code.indexOf(">", pos);
          if (jsxContents) {
            push("punct", "</", pos, pos + 2);
            const stop = end === -1 ? length : end;
            const name = code.slice(pos + 2, stop).trim();
            if (name) {
              const nameStart = code.indexOf(name, pos + 2);
              push("name", name, nameStart, nameStart + name.length);
            }
            if (end !== -1) push("punct", ">", end, end + 1);
          }
          pos = end === -1 ? length : end + 1;
          return;
        }
        readJsxElement();
        textStart = pos;
        continue;
      }
      pos++;
    }
    pushJsxText(textStart, pos);
  };

  function readJsxElement(): void {
    if (++nesting > MAX_NESTING) {
      pos = length;
      return;
    }
    if (jsxContents) push("punct", "<", pos, pos + 1);
    pos++; // <
    skipJsxTrivia();
    if (code.charCodeAt(pos) === 62 /* > */) {
      if (jsxContents) push("punct", ">", pos, pos + 1);
      pos++;
      readJsxChildren();
      nesting--;
      return;
    }

    const tagStart = pos;
    while (pos < length && isJsxTagChar(code.charCodeAt(pos))) pos++;
    if (jsxContents && pos > tagStart) push("name", code.slice(tagStart, pos), tagStart, pos);
    skipJsxTrivia();

    // Type arguments on an element: <Select<Option> value={...} />
    if (code.charCodeAt(pos) === 60 /* < */) {
      let depth = 0;
      for (; pos < length; pos++) {
        const ch = code.charCodeAt(pos);
        if (ch === 60 /* < */) depth++;
        else if (ch === 62 /* > */ && --depth === 0) {
          pos++;
          break;
        }
      }
    }

    while (pos < length) {
      skipJsxTrivia();
      if (pos >= length) break;
      const current = code.charCodeAt(pos);
      if (current === 47 /* / */ && code.charCodeAt(pos + 1) === 62 /* > */) {
        if (jsxContents) push("punct", "/>", pos, pos + 2);
        pos += 2;
        nesting--;
        return;
      }
      if (current === 62 /* > */) {
        if (jsxContents) push("punct", ">", pos, pos + 1);
        pos++;
        readJsxChildren();
        nesting--;
        return;
      }
      if (current === 123 /* { */) {
        readJsxExpression();
        continue;
      }
      if (current === 34 /* " */ || current === 39 /* ' */) {
        const end = code.indexOf(current === 34 ? '"' : "'", pos + 1);
        const stop = end === -1 ? length : end + 1;
        // JSX attribute strings have no escapes: the value is the raw text
        if (jsxContents) push("string", code.slice(pos + 1, end === -1 ? length : end), pos, stop);
        pos = stop;
        continue;
      }
      if (current === 60 /* < */) {
        readJsxElement();
        continue;
      }
      if (current === 61 /* = */) {
        if (jsxContents) push("punct", "=", pos, pos + 1);
        pos++;
        continue;
      }
      const nameStart = pos;
      while (pos < length && !isJsxAttrStop(code.charCodeAt(pos))) pos++;
      if (pos === nameStart) pos++;
      else if (jsxContents) push("name", code.slice(nameStart, pos), nameStart, pos);
    }
    nesting--;
  }

  /**
   * Tokenize code. With `untilClosingBrace`, stop after the `}` that closes an
   * enclosing `${` or JSX `{` (it is consumed, not emitted). Returns whether it did.
   */
  function lexCode(untilClosingBrace: boolean): boolean {
    if (++nesting > MAX_NESTING) {
      pos = length;
      return false;
    }
    let braceDepth = 0;
    opened = tokens.length;

    while (pos < length) {
      let current = code.charCodeAt(pos);
      while (current < 128 && (CHAR_FLAGS[current]! & F_SPACE) !== 0) {
        if (++pos >= length) break;
        current = code.charCodeAt(pos);
      }
      if (pos >= length) break;
      if (current === 47 /* / */) {
        const next = code.charCodeAt(pos + 1);
        if (next === 47) {
          const end = code.indexOf("\n", pos + 2);
          const stop = end === -1 ? length : end;
          if (comments) comments.push({ start: pos, end: stop, block: false, closed: true });
          pos = stop;
          continue;
        }
        if (next === 42) {
          const end = code.indexOf("*/", pos + 2);
          const stop = end === -1 ? length : end + 2;
          if (comments) comments.push({ start: pos, end: stop, block: true, closed: end !== -1 });
          pos = stop;
          continue;
        }
      } else if (current >= 128 && isNonAsciiWhitespace(current)) {
        pos++;
        continue;
      }

      const start = pos;

      if (isIdentifierStart(current)) {
        pos++;
        while (pos < length && isIdentifierPart(code.charCodeAt(pos))) pos++;
        push("name", code.slice(start, pos), start, pos);
        continue;
      }

      if (isDigit(current) || (current === 46 /* . */ && isDigit(code.charCodeAt(pos + 1)))) {
        pos++;
        while (pos < length) {
          const next = code.charCodeAt(pos);
          const previous = code.charCodeAt(pos - 1);
          if (isIdentifierPart(next) || next === 46) {
            pos++;
          } else if ((next === 43 || next === 45) && (previous === 101 || previous === 69)) {
            pos++; // exponent sign: 1e-5
          } else {
            break;
          }
        }
        push("number", code.slice(start, pos), start, pos);
        continue;
      }

      if (current === 34 /* " */ || current === 39 /* ' */) {
        readString(current);
        continue;
      }

      if (current === 96 /* ` */) {
        readTemplate();
        continue;
      }

      if (current === 123 /* { */) {
        braceDepth++;
        pos++;
        push("punct", "{", start, pos);
        continue;
      }

      if (current === 125 /* } */) {
        pos++;
        if (untilClosingBrace && braceDepth === 0) {
          nesting--;
          return true;
        }
        braceDepth = Math.max(0, braceDepth - 1);
        push("punct", "}", start, pos);
        continue;
      }

      if (current === 47 /* / */) {
        if (expressionAllowed() && readRegex()) continue;
        pos++;
        push("punct", "/", start, pos);
        continue;
      }

      if (current === 60 /* < */ && jsx && expressionAllowed() && looksLikeJsx()) {
        readJsxElement();
        if (jsxContents) jsxEnd = tokens.length - 1;
        else push("jsx", "", start, pos);
        continue;
      }

      if (current === 35 /* # */ && isIdentifierStart(code.charCodeAt(pos + 1))) {
        pos++;
        while (pos < length && isIdentifierPart(code.charCodeAt(pos))) pos++;
        push("name", code.slice(start, pos), start, pos);
        continue;
      }

      switch (current) {
        case 61 /* = */:
          if (code.charCodeAt(pos + 1) === 62 /* > */) {
            pos += 2;
            push("punct", "=>", start, pos);
            continue;
          }
          break;
        case 43 /* + */:
          if (code.charCodeAt(pos + 1) === 43 /* + */) {
            pos += 2;
            push("punct", "++", start, pos);
            continue;
          }
          break;
        case 45 /* - */:
          if (code.charCodeAt(pos + 1) === 45 /* - */) {
            pos += 2;
            push("punct", "--", start, pos);
            continue;
          }
          break;
        case 124 /* | */:
          if (code.charCodeAt(pos + 1) === 124 /* | */) {
            pos += 2;
            push("punct", "||", start, pos);
            continue;
          }
          break;
        case 38 /* & */:
          if (code.charCodeAt(pos + 1) === 38 /* & */) {
            pos += 2;
            push("punct", "&&", start, pos);
            continue;
          }
          break;
        case 63 /* ? */: {
          const next = code.charCodeAt(pos + 1);
          if (next === 63 /* ? */) {
            pos += 2;
            push("punct", "??", start, pos);
            continue;
          }
          if (next === 46 /* . */ && !isDigit(code.charCodeAt(pos + 2))) {
            pos += 2;
            push("punct", "?.", start, pos);
            continue;
          }
          break;
        }
        case 46 /* . */:
          if (code.charCodeAt(pos + 1) === 46 && code.charCodeAt(pos + 2) === 46) {
            pos += 3;
            push("punct", "...", start, pos);
            continue;
          }
          break;
      }

      pos++;
      push("punct", current < 128 ? ASCII_CHARS[current]! : code[start]!, start, pos);
    }

    nesting--;
    return false;
  }

  lexCode(false);
  return tokens;
}

export interface BracketStructure {
  /** For each bracket token, the index of its partner (or -1) */
  partner: Int32Array;
  /** Bracket nesting depth before each token (0 = top level) */
  depth: Int32Array;
}

/**
 * Pair up (), [] and {} tokens and record the nesting depth of every token.
 */
export function analyzeBrackets(tokens: readonly Token[]): BracketStructure {
  const count = tokens.length;
  const partner = new Int32Array(count).fill(-1);
  const depth = new Int32Array(count);
  const stack: number[] = [];
  const expected: number[] = [];

  for (let index = 0; index < count; index++) {
    depth[index] = stack.length;
    const token = tokens[index]!;
    if (token.type !== "punct" || token.value.length !== 1) continue;
    const code = token.value.charCodeAt(0);
    if (code === 40 /* ( */) {
      stack.push(index);
      expected.push(41);
    } else if (code === 91 /* [ */) {
      stack.push(index);
      expected.push(93);
    } else if (code === 123 /* { */) {
      stack.push(index);
      expected.push(125);
    } else if (code === 41 || code === 93 || code === 125) {
      const last = expected.length - 1;
      if (last >= 0 && expected[last] === code) {
        expected.pop();
        const top = stack.pop()!;
        partner[top] = index;
        partner[index] = top;
      }
    }
  }

  return { partner, depth };
}

/**
 * Whether JSX should be recognised for a file path (not for .ts/.mts/.cts, where
 * `<Type>value` is a type assertion).
 */
export function jsxEnabledFor(filePath: string): boolean {
  return !/\.(?:d\.)?[mc]?ts$/i.test(filePath);
}
