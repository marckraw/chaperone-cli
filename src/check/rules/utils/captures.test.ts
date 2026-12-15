import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { captureGroupsOf, replaceWithTransforms, splitWords, transformCase } from "./captures.ts";

describe("transformCase", () => {
  for (const value of ["fan-stack", "fan_stack", "fanStack", "FanStack", "FAN_STACK", "fan stack"]) {
    test(`${value} in every case`, () => {
      assert.strictEqual(transformCase(value, "pascal"), "FanStack");
      assert.strictEqual(transformCase(value, "camel"), "fanStack");
      assert.strictEqual(transformCase(value, "kebab"), "fan-stack");
      assert.strictEqual(transformCase(value, "snake"), "fan_stack");
    });
  }

  test("acronyms and digits stay in their word", () => {
    assert.deepStrictEqual(splitWords("HTMLParser"), ["html", "parser"]);
    assert.strictEqual(transformCase("hero-2-col", "pascal"), "Hero2Col");
    assert.strictEqual(transformCase("hero2col", "kebab"), "hero2col");
    // The edges the README documents
    assert.strictEqual(transformCase("sb-2col-grid", "pascal"), "Sb2colGrid");
    assert.strictEqual(transformCase("HTMLParser", "pascal"), "HtmlParser");
  });
});

describe("replaceWithTransforms", () => {
  const FROM = /^src\/components\/[^/]+\/([a-z0-9-]+)\.sb\.ts$/;

  test("transforms the groups it names, and only those", () => {
    const from = /^src\/components\/[^/]+\/((?<base>[a-z0-9-]+))\.sb\.ts$/;
    const to = "src/components/$1/$<base>.sb.ts";
    assert.strictEqual(replaceWithTransforms("src/components/Old/fan-stack.sb.ts", from, to, { 1: "pascal" }), "src/components/FanStack/fan-stack.sb.ts");
    assert.strictEqual(replaceWithTransforms("src/components/Old/fan-stack.sb.ts", from, to, { base: "snake" }), "src/components/fan-stack/fan_stack.sb.ts");
    // A single transform applies to every group
    assert.strictEqual(replaceWithTransforms("src/components/Old/fan-stack.sb.ts", FROM, "$1/$1", "camel"), "fanStack/fanStack");
  });

  for (const [value, regex, to] of [
    ["src/components/X/fan-stack.sb.ts", FROM, "$$1 $& [$`] [$'] $0 $2 $10 $<name>"],
    ["a-b.ts", /(a)-(b)/, "$12|$2$1|$<x>"],
    ["a-b.ts", /(?<first>a)-(?<second>b)/, "$<second>$<first>$<missing>|$1"],
    ["no match", FROM, "$1"],
  ] as const) {
    test(`without a transform, replaces exactly like String.prototype.replace: ${value}`, () => {
      assert.strictEqual(replaceWithTransforms(value, regex, to, {}), value.replace(regex, to));
    });
  }
});

test("captureGroupsOf counts groups and names", () => {
  assert.deepStrictEqual(captureGroupsOf(/(a)(?<b>b)(?:c)/), { count: 2, names: ["b"] });
  assert.deepStrictEqual(captureGroupsOf(/abc/), { count: 0, names: [] });
});
