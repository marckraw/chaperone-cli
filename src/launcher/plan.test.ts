import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { decidePin, FIRST_NPM_VERSION, isBeforeNpm } from "./plan.ts";

describe("isBeforeNpm", () => {
  test("binary-era versions are before npm; the first npm version and later are not", () => {
    for (const version of ["0.7.1", "0.12.1", "0.12.99"]) assert.equal(isBeforeNpm(version), true, version);
    for (const version of [FIRST_NPM_VERSION, "0.13.0-rc.1", "0.13.1", "0.14.0", "1.0.0", "10.0.0"]) assert.equal(isBeforeNpm(version), false, version);
  });
});

describe("decidePin", () => {
  const pinned = (version: string) => ({ kind: "pinned", version }) as const;

  test("no pin continues; a matching pin asks to remove the field", () => {
    assert.deepEqual(decidePin({ kind: "none" }, ".chaperone.json", "0.13.0", false), { kind: "continue" });
    assert.equal(decidePin(pinned("0.13.0"), ".chaperone.json", "0.13.0", false).kind, "match");
  });

  test("a different npm-era pin says which chaperone-cli to install", () => {
    const decision = decidePin(pinned("0.14.0"), ".chaperone.json", "0.13.0", false);
    assert.equal(decision.kind, "fail");
    assert.ok("message" in decision && decision.message.includes("npm i -D chaperone-cli@0.14.0"));
  });

  test("a binary-era pin says to remove the field", () => {
    const decision = decidePin(pinned("0.12.1"), ".chaperone.json", "0.13.0", false);
    assert.equal(decision.kind, "fail");
    assert.ok("message" in decision && decision.message.includes("remove the field to run the chaperone-cli in package.json (0.13.0)"));
    assert.ok("message" in decision && !decision.message.includes("npm i -D"));
  });

  test("CHAPERONE_IGNORE_PIN sets a different pin aside", () => {
    assert.equal(decidePin(pinned("0.12.1"), ".chaperone.json", "0.13.0", true).kind, "ignore");
  });
});
