import assert from "node:assert/strict";
import { test } from "node:test";
import { builtInRules } from "./built-in-rules.ts";

test("builtInRules gives a preset's rules with the app's settings in them", () => {
  const rules = builtInRules("chaperone/cli", { entry: ["src/main.ts"] });
  assert.equal(rules.find((rule) => rule.id === "preset/prints-in-entry")?.message?.includes("(src/main.ts)"), true);
  assert.throws(() => builtInRules("chaperone/cli", {}), /needs the setting "entry"/);
  assert.throws(() => builtInRules("chaperone/nothing", {}), /there is no preset chaperone\/nothing/);
});
