import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createPalette, shouldUseColor, stripAnsi } from "./ansi.ts";
import { createSpinner } from "./spinner.ts";

describe("shouldUseColor", () => {
  test("colours only interactive terminals by default", () => {
    assert.strictEqual(shouldUseColor({ isTTY: true }, {}), true);
    assert.strictEqual(shouldUseColor({ isTTY: false }, {}), false);
    assert.strictEqual(shouldUseColor({}, {}), false);
  });

  test("honours NO_COLOR and FORCE_COLOR", () => {
    assert.strictEqual(shouldUseColor({ isTTY: true }, { NO_COLOR: "1" }), false);
    assert.strictEqual(shouldUseColor({ isTTY: false }, { FORCE_COLOR: "1" }), true);
    assert.strictEqual(shouldUseColor({ isTTY: true }, { FORCE_COLOR: "0" }), false);
  });
});

describe("createPalette", () => {
  test("a disabled palette produces no escape codes", () => {
    const colors = createPalette(false);
    assert.strictEqual(`${colors.red}x${colors.reset}`, "x");
  });

  test("stripAnsi removes escape sequences", () => {
    const colors = createPalette(true);
    assert.strictEqual(stripAnsi(`\r\x1b[K\x1b[?25h${colors.bold}x${colors.reset}`), "\rx");
  });
});

describe("createSpinner", () => {
  test("a disabled spinner writes nothing", () => {
    const writes: string[] = [];
    const spinner = createSpinner("", { enabled: false, stream: { write: (chunk) => writes.push(chunk) } });
    spinner.start("Working");
    spinner.succeed("Done");
    spinner.stop();
    assert.deepStrictEqual(writes, []);
  });

  test("stop() on a spinner that never started writes nothing", () => {
    const writes: string[] = [];
    const spinner = createSpinner("", { enabled: true, stream: { write: (chunk) => writes.push(chunk) } });
    spinner.stop();
    assert.deepStrictEqual(writes, []);
  });
});
