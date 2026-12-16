import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, describe, test } from "node:test";
import { join } from "node:path";
import { cleanupProjects, makeProject } from "./testing/fixtures.ts";
import {
  compareSemver,
  evaluateCache,
  isCacheStale,
  isUpdateCheckDisabled,
  formatUpdateNotice,
  type UpdateCache,
} from "./update-notifier.ts";

describe("isUpdateCheckDisabled", () => {
  test("honours CHAPERONE_NO_UPDATE_CHECK and CI", () => {
    assert.strictEqual(isUpdateCheckDisabled({}), false);
    assert.strictEqual(isUpdateCheckDisabled({ CHAPERONE_NO_UPDATE_CHECK: "1" }), true);
    assert.strictEqual(isUpdateCheckDisabled({ CHAPERONE_NO_UPDATE_CHECK: "0" }), false);
    assert.strictEqual(isUpdateCheckDisabled({ CHAPERONE_NO_UPDATE_CHECK: "false" }), false);
    assert.strictEqual(isUpdateCheckDisabled({ CI: "true" }), true);
  });
});

describe("compareSemver", () => {
  test("equal versions return 0", () => {
    assert.strictEqual(compareSemver("1.2.3", "1.2.3"), 0);
  });

  test("a greater than b returns positive", () => {
    assert.ok(compareSemver("2.0.0", "1.0.0") > 0);
    assert.ok(compareSemver("1.1.0", "1.0.0") > 0);
    assert.ok(compareSemver("1.0.1", "1.0.0") > 0);
  });

  test("a less than b returns negative", () => {
    assert.ok(compareSemver("1.0.0", "2.0.0") < 0);
    assert.ok(compareSemver("1.0.0", "1.1.0") < 0);
    assert.ok(compareSemver("1.0.0", "1.0.1") < 0);
  });

  test("strips v prefix", () => {
    assert.strictEqual(compareSemver("v1.2.3", "1.2.3"), 0);
    assert.strictEqual(compareSemver("1.2.3", "v1.2.3"), 0);
    assert.ok(compareSemver("v2.0.0", "v1.0.0") > 0);
  });

  test("handles missing patch version", () => {
    assert.strictEqual(compareSemver("1.2", "1.2.0"), 0);
    assert.strictEqual(compareSemver("1", "1.0.0"), 0);
  });
});

describe("evaluateCache", () => {
  test("returns null for null cache", () => {
    assert.strictEqual(evaluateCache(null, "1.0.0"), null);
  });

  test("returns null when versions are equal", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now(),
      latestVersion: "1.0.0",
      currentVersion: "1.0.0",
    };
    assert.strictEqual(evaluateCache(cache, "1.0.0"), null);
  });

  test("returns update info when newer version available", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now(),
      latestVersion: "2.0.0",
      currentVersion: "1.0.0",
    };
    assert.deepStrictEqual(evaluateCache(cache, "1.0.0"), {
      current: "1.0.0",
      latest: "2.0.0",
    });
  });

  test("returns null when current is newer than latest", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now(),
      latestVersion: "1.0.0",
      currentVersion: "2.0.0",
    };
    assert.strictEqual(evaluateCache(cache, "2.0.0"), null);
  });
});

describe("isCacheStale", () => {
  test("returns true for null cache", () => {
    assert.strictEqual(isCacheStale(null), true);
  });

  test("returns false for fresh cache", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now(),
      latestVersion: "1.0.0",
      currentVersion: "1.0.0",
    };
    assert.strictEqual(isCacheStale(cache), false);
  });

  test("returns true for stale cache", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now() - 25 * 60 * 60 * 1000, // 25 hours ago
      latestVersion: "1.0.0",
      currentVersion: "1.0.0",
    };
    assert.strictEqual(isCacheStale(cache), true);
  });

  test("respects custom TTL", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now() - 5000, // 5 seconds ago
      latestVersion: "1.0.0",
      currentVersion: "1.0.0",
    };
    assert.strictEqual(isCacheStale(cache, 3000), true);
    assert.strictEqual(isCacheStale(cache, 10000), false);
  });
});

describe("formatUpdateNotice", () => {
  test("contains both versions", () => {
    const notice = formatUpdateNotice("1.0.0", "2.0.0");
    assert.ok(notice.includes("1.0.0"));
    assert.ok(notice.includes("2.0.0"));
  });

  test("contains download URL", () => {
    const notice = formatUpdateNotice("1.0.0", "2.0.0");
    assert.ok(notice.includes("https://github.com/marckraw/chaperone-cli/releases/latest"));
  });

  test("in a pinned repository, says how to move the pin instead", () => {
    const notice = formatUpdateNotice("1.0.0", "2.0.0", { pinned: true });
    assert.ok(notice.includes("This repository pins 1.0.0:"));
    assert.ok(notice.includes("chaperone pin 2.0.0"));
    assert.ok(!notice.includes("releases/latest"));
  });

  test("where the machine default chose the version, says how to move the default instead", () => {
    // Installing a newer chaperone changes nothing there: the default decides.
    const notice = formatUpdateNotice("1.0.0", "2.0.0", { machineDefault: true });
    assert.ok(notice.includes("The machine default is 1.0.0:"));
    assert.ok(notice.includes("chaperone default 2.0.0"));
    assert.ok(!notice.includes("releases/latest"));
    // eslint-disable-next-line no-control-regex
    const widths = new Set(notice.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter(Boolean).map((line) => line.length));
    assert.strictEqual(widths.size, 1);
  });

  test("the box fits its longest line", () => {
    // eslint-disable-next-line no-control-regex
    const plain = formatUpdateNotice("1.0.0", "2.0.0").replace(/\x1b\[[0-9;]*m/g, "");
    const widths = new Set(plain.split("\n").filter(Boolean).map((line) => line.length));
    assert.strictEqual(widths.size, 1);
  });
});

describe("readCache", () => {
  /** readCache in a process whose home holds `content` as the cache file. */
  /** What readCache returned, as JSON. */
  const readCacheWith = (content: string): string => {
    const home = makeProject({ ".chaperone/update-check.json": content });
    const program = `const { readCache } = await import(${JSON.stringify(join(import.meta.dirname, "update-notifier.ts"))});
console.log(JSON.stringify(readCache()));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "--eval", program], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8",
    });
    return run.stdout;
  };

  afterEach(cleanupProjects);

  test("returns the cache as written, other fields included", () => {
    const cache = { lastChecked: 1, latestVersion: "2.0.0", currentVersion: "1.0.0", note: "kept" };
    assert.deepStrictEqual(JSON.parse(readCacheWith(JSON.stringify(cache))), cache);
  });

  test("returns null for a cache of the wrong shape", () => {
    assert.strictEqual(JSON.parse(readCacheWith('{ "lastChecked": "yesterday" }')), null);
    assert.strictEqual(JSON.parse(readCacheWith("null")), null);
  });
});
