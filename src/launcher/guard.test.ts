import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMarker, isOwnMarker, parseMarker } from "./marker.ts";

test("the launch marker belongs only to the process that the launcher spawned", () => {
  const marker = { version: "1.2.3", pid: 123 };
  assert.deepEqual(parseMarker(formatMarker(marker)), marker);
  assert.equal(isOwnMarker(marker, 123), true);
  assert.equal(isOwnMarker(marker, 456), false);
  assert.equal(parseMarker("1.2.3 spawn garbage"), null);
  assert.equal(parseMarker(undefined), null);
});
