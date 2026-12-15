import { afterEach, describe, expect, test } from "bun:test";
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
    expect(isUpdateCheckDisabled({})).toBe(false);
    expect(isUpdateCheckDisabled({ CHAPERONE_NO_UPDATE_CHECK: "1" })).toBe(true);
    expect(isUpdateCheckDisabled({ CHAPERONE_NO_UPDATE_CHECK: "0" })).toBe(false);
    expect(isUpdateCheckDisabled({ CHAPERONE_NO_UPDATE_CHECK: "false" })).toBe(false);
    expect(isUpdateCheckDisabled({ CI: "true" })).toBe(true);
  });
});

describe("compareSemver", () => {
  test("equal versions return 0", () => {
    expect(compareSemver("1.2.3", "1.2.3")).toBe(0);
  });

  test("a greater than b returns positive", () => {
    expect(compareSemver("2.0.0", "1.0.0")).toBeGreaterThan(0);
    expect(compareSemver("1.1.0", "1.0.0")).toBeGreaterThan(0);
    expect(compareSemver("1.0.1", "1.0.0")).toBeGreaterThan(0);
  });

  test("a less than b returns negative", () => {
    expect(compareSemver("1.0.0", "2.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0", "1.1.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0", "1.0.1")).toBeLessThan(0);
  });

  test("strips v prefix", () => {
    expect(compareSemver("v1.2.3", "1.2.3")).toBe(0);
    expect(compareSemver("1.2.3", "v1.2.3")).toBe(0);
    expect(compareSemver("v2.0.0", "v1.0.0")).toBeGreaterThan(0);
  });

  test("handles missing patch version", () => {
    expect(compareSemver("1.2", "1.2.0")).toBe(0);
    expect(compareSemver("1", "1.0.0")).toBe(0);
  });
});

describe("evaluateCache", () => {
  test("returns null for null cache", () => {
    expect(evaluateCache(null, "1.0.0")).toBeNull();
  });

  test("returns null when versions are equal", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now(),
      latestVersion: "1.0.0",
      currentVersion: "1.0.0",
    };
    expect(evaluateCache(cache, "1.0.0")).toBeNull();
  });

  test("returns update info when newer version available", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now(),
      latestVersion: "2.0.0",
      currentVersion: "1.0.0",
    };
    expect(evaluateCache(cache, "1.0.0")).toEqual({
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
    expect(evaluateCache(cache, "2.0.0")).toBeNull();
  });
});

describe("isCacheStale", () => {
  test("returns true for null cache", () => {
    expect(isCacheStale(null)).toBe(true);
  });

  test("returns false for fresh cache", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now(),
      latestVersion: "1.0.0",
      currentVersion: "1.0.0",
    };
    expect(isCacheStale(cache)).toBe(false);
  });

  test("returns true for stale cache", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now() - 25 * 60 * 60 * 1000, // 25 hours ago
      latestVersion: "1.0.0",
      currentVersion: "1.0.0",
    };
    expect(isCacheStale(cache)).toBe(true);
  });

  test("respects custom TTL", () => {
    const cache: UpdateCache = {
      lastChecked: Date.now() - 5000, // 5 seconds ago
      latestVersion: "1.0.0",
      currentVersion: "1.0.0",
    };
    expect(isCacheStale(cache, 3000)).toBe(true);
    expect(isCacheStale(cache, 10000)).toBe(false);
  });
});

describe("formatUpdateNotice", () => {
  test("contains both versions", () => {
    const notice = formatUpdateNotice("1.0.0", "2.0.0");
    expect(notice).toContain("1.0.0");
    expect(notice).toContain("2.0.0");
  });

  test("contains download URL", () => {
    const notice = formatUpdateNotice("1.0.0", "2.0.0");
    expect(notice).toContain(
      "https://github.com/marckraw/chaperone-cli/releases/latest",
    );
  });

  test("in a pinned repository, says how to move the pin instead", () => {
    const notice = formatUpdateNotice("1.0.0", "2.0.0", { pinned: true });
    expect(notice).toContain("This repository pins 1.0.0:");
    expect(notice).toContain("chaperone pin 2.0.0");
    expect(notice).not.toContain("releases/latest");
  });

  test("where the machine default chose the version, says how to move the default instead", () => {
    // Installing a newer chaperone changes nothing there: the default decides.
    const notice = formatUpdateNotice("1.0.0", "2.0.0", { machineDefault: true });
    expect(notice).toContain("The machine default is 1.0.0:");
    expect(notice).toContain("chaperone default 2.0.0");
    expect(notice).not.toContain("releases/latest");
    // eslint-disable-next-line no-control-regex
    const widths = new Set(notice.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter(Boolean).map((line) => line.length));
    expect(widths.size).toBe(1);
  });

  test("the box fits its longest line", () => {
    // eslint-disable-next-line no-control-regex
    const plain = formatUpdateNotice("1.0.0", "2.0.0").replace(/\x1b\[[0-9;]*m/g, "");
    const widths = new Set(plain.split("\n").filter(Boolean).map((line) => line.length));
    expect(widths.size).toBe(1);
  });
});

describe("readCache", () => {
  /** readCache in a process whose home holds `content` as the cache file. */
  /** What readCache returned, as JSON. */
  const readCacheWith = (content: string): string => {
    const home = makeProject({ ".chaperone/update-check.json": content });
    const program = `const { readCache } = await import(${JSON.stringify(join(import.meta.dir, "update-notifier.ts"))});
console.log(JSON.stringify(readCache()));`;
    const run = Bun.spawnSync([process.execPath, "-e", program], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdout: "pipe",
      stderr: "pipe",
    });
    return run.stdout.toString();
  };

  afterEach(cleanupProjects);

  test("returns the cache as written, other fields included", () => {
    const cache = { lastChecked: 1, latestVersion: "2.0.0", currentVersion: "1.0.0", note: "kept" };
    expect(JSON.parse(readCacheWith(JSON.stringify(cache)))).toEqual(cache);
  });

  test("returns null for a cache of the wrong shape", () => {
    expect(JSON.parse(readCacheWith('{ "lastChecked": "yesterday" }'))).toBeNull();
    expect(JSON.parse(readCacheWith("null"))).toBeNull();
  });
});
