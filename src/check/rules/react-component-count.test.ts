import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runReactComponentCountRule } from "./react-component-count.ts";

const tempDirs: string[] = [];

function makeProject(files: Record<string, string>) {
  const cwd = mkdtempSync(join(tmpdir(), "chaperone-react-component-count-"));
  tempDirs.push(cwd);

  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = join(cwd, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }

  return cwd;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("runReactComponentCountRule", () => {
  test("passes when a file contains only one React component", async () => {
    const cwd = makeProject({
      "src/button.tsx": `export function Button() {\n  return <button />;\n}\n`,
    });

    const result = await runReactComponentCountRule(
      {
        type: "react-component-count",
        id: "single-react-component",
        severity: "error",
        files: "src/**/*.{tsx,jsx}",
        maxComponents: 1,
      },
      {
        cwd,
        include: ["src/**/*"],
        exclude: [],
      }
    );

    assert.strictEqual(result.results.length, 0);
  });

  test("flags files with multiple top-level React components", async () => {
    const cwd = makeProject({
      "src/button.tsx": `export function Button() {\n  return <button />;\n}\n\nfunction ButtonIcon() {\n  return <svg />;\n}\n`,
    });

    const result = await runReactComponentCountRule(
      {
        type: "react-component-count",
        id: "single-react-component",
        severity: "error",
        files: "src/**/*.{tsx,jsx}",
        maxComponents: 1,
      },
      {
        cwd,
        include: ["src/**/*"],
        exclude: [],
      }
    );

    assert.strictEqual(result.results.length, 1);
    assert.strictEqual(result.results[0]?.line, 5);
    assert.ok(result.results[0]?.context?.actualValue!.includes("Button"));
    assert.ok(result.results[0]?.context?.actualValue!.includes("ButtonIcon"));
  });

  test("ignores hooks and PascalCase values that are not React components", async () => {
    const cwd = makeProject({
      "src/button.tsx": `const APIUrl = "https://example.com";\n\nexport function useButtonState() {\n  return { APIUrl };\n}\n`,
    });

    const result = await runReactComponentCountRule(
      {
        type: "react-component-count",
        id: "single-react-component",
        severity: "error",
        files: "src/**/*.{tsx,jsx}",
      },
      {
        cwd,
        include: ["src/**/*"],
        exclude: [],
      }
    );

    assert.strictEqual(result.results.length, 0);
  });

  test("counts memo and forwardRef component declarations", async () => {
    const cwd = makeProject({
      "src/button.tsx": `import { forwardRef, memo } from "react";\n\nconst Button = memo(function Button() {\n  return <button />;\n});\n\nconst ButtonIcon = forwardRef(function ButtonIcon(_props, ref) {\n  return <svg ref={ref} />;\n});\n`,
    });

    const result = await runReactComponentCountRule(
      {
        type: "react-component-count",
        id: "single-react-component",
        severity: "error",
        files: "src/**/*.{tsx,jsx}",
        maxComponents: 1,
      },
      {
        cwd,
        include: ["src/**/*"],
        exclude: [],
      }
    );

    assert.strictEqual(result.results.length, 1);
    assert.ok(result.results[0]?.context?.actualValue!.includes("Button"));
    assert.ok(result.results[0]?.context?.actualValue!.includes("ButtonIcon"));
  });
});

describe("runReactComponentCountRule: component detection", () => {
  const RULE = {
    type: "react-component-count" as const,
    id: "single-react-component",
    severity: "error" as const,
    files: "src/**/*.{tsx,jsx}",
    maxComponents: 1,
  };

  async function componentsIn(source: string): Promise<string[]> {
    const cwd = makeProject({ "src/file.tsx": source });
    const result = await runReactComponentCountRule({ ...RULE, maxComponents: 99 }, {
      cwd,
      include: [],
      exclude: [],
    });
    assert.deepStrictEqual(result.results, []);
    const strict = await runReactComponentCountRule({ ...RULE, maxComponents: 1 }, { cwd, include: [], exclude: [] });
    return strict.results[0]?.context?.detectedPatterns ?? [];
  }

  test("destructured props are not mistaken for the component body", async () => {
    const cwd = makeProject({
      "src/card.tsx": `export function Card({ title }: { title: string }) {\n  return <div>{title}</div>;\n}\n\nfunction CardHeader({ title }) {\n  return <h2>{title}</h2>;\n}\n`,
    });

    const result = await runReactComponentCountRule(RULE, { cwd, include: [], exclude: [] });

    assert.strictEqual(result.results.length, 1);
    assert.strictEqual(result.results[0]?.line, 5);
    assert.strictEqual(result.results[0]?.context?.actualValue, "2: Card, CardHeader");
  });

  test("handles return type annotations, default exports and JSX text with apostrophes", async () => {
    assert.deepStrictEqual(await componentsIn(
        `export default function ({ a }: Props): JSX.Element {\n  return <p>Don't {a}</p>;\n}\nfunction Second(): { node: unknown } | null {\n  return null;\n}\nfunction Third(props: Props): React.ReactNode {\n  return <span>it's "fine"</span>;\n}\n`
      ), ["default export", "Third"]);
  });

  test("counts class components, arrows and memo/forwardRef wrappers, but not nested helpers", async () => {
    assert.deepStrictEqual(await componentsIn(
        `class Legacy extends React.Component {\n  render() { return <div />; }\n}\n` +
          `export const Arrow = ({ x }: Props) => <span>{x}</span>;\n` +
          `const Generic = <T,>({ items }: { items: T[] }) => <ul>{items.length}</ul>;\n` +
          `const Wrapped = memo(function Wrapped() { return <b />; });\n` +
          `export function Parent() {\n  function Nested() { return <i />; }\n  const Inner = () => <em />;\n  return <Nested />;\n}\n`
      ), ["Legacy", "Arrow", "Generic", "Wrapped", "Parent"]);
  });

  test("ignores constants and functions that do not render", async () => {
    assert.deepStrictEqual(await componentsIn(
        `const Title = "x"\nconst Config = { a: 1 }\nexport function Compute(a: number) {\n  return a < 2 ? a : 2;\n}\nexport function Only() {\n  return <div />;\n}\n`
      ), []);
  });
});

describe("runReactComponentCountRule: generic wrappers", () => {
  test("counts forwardRef components with multi-argument generics", async () => {
    const cwd = makeProject({
      "src/menu.tsx": [
        "const MenuContent = React.forwardRef<",
        "  React.ComponentRef<typeof Primitive.Content>,",
        "  React.ComponentPropsWithoutRef<typeof Primitive.Content>",
        ">(({ className, ...props }, ref) => <Primitive.Content ref={ref} {...props} />)",
        "MenuContent.displayName = 'MenuContent'",
        "",
        "const MenuItem = React.forwardRef<HTMLDivElement, Props>((props, ref) => <div ref={ref} />)",
        "const Menu = Primitive.Root",
        "",
      ].join("\n"),
    });
    const result = await runReactComponentCountRule(
      { type: "react-component-count", id: "one", severity: "error", files: "src/**/*.tsx" },
      { cwd, include: [], exclude: [] }
    );
    assert.strictEqual(result.results[0]?.context?.actualValue, "2: MenuContent, MenuItem");
  });
});

describe("runReactComponentCountRule: default exports and generic classes", () => {
  test("counts default-exported arrows and wrappers, and generic class components", async () => {
    const cwd = makeProject({
      "src/a.tsx": "export function Named() { return <b />; }\nexport default () => <p />;\n",
      "src/b.tsx": "export function Named() { return <b />; }\nexport default forwardRef(function Input(props, ref) { return <input ref={ref} />; });\n",
      "src/c.tsx": "export function Named() { return <b />; }\nclass C extends React.Component<{ t: string }> {\n  render() { return <div>{this.props.t}</div>; }\n}\n",
      "src/d.tsx": "export function Named() { return <b />; }\nexport default memo(Named);\n",
    });
    const result = await runReactComponentCountRule(
      { type: "react-component-count", id: "one", severity: "error", files: "src/**/*.tsx" },
      { cwd, include: [], exclude: [] }
    );
    assert.deepStrictEqual(result.results.map((entry) => [entry.file, entry.context?.actualValue]), [
      ["src/a.tsx", "2: Named, default export"],
      ["src/b.tsx", "2: Named, default export"],
      ["src/c.tsx", "2: Named, C"],
    ]);
  });
});
