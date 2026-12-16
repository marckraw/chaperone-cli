import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, describe, test } from "node:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { cleanupProjects, makeProject } from "./testing/fixtures.ts";
import {
  compareSemver,
  evaluateCache,
  isCacheStale,
  isUpdateCheckDisabled,
  formatUpdateNotice,
  installKind,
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

  test("in a project, says how to upgrade the devDependency", () => {
    const notice = formatUpdateNotice("1.0.0", "2.0.0", { install: "project" });
    assert.ok(notice.includes("Upgrade: \x1b[36mnpm i -D chaperone-cli@latest\x1b[0m"));
    assert.ok(!notice.includes("-g"));
  });

  test("installed globally, says how to upgrade the global install", () => {
    const notice = formatUpdateNotice("1.0.0", "2.0.0", { install: "global" });
    assert.ok(notice.includes("npm i -g chaperone-cli@latest"));
    assert.ok(!notice.includes("-D"));
  });

  test("where the install is unknown, gives the devDependency and a word on the global install", () => {
    for (const notice of [formatUpdateNotice("1.0.0", "2.0.0"), formatUpdateNotice("1.0.0", "2.0.0", { install: "unknown" })]) {
      assert.ok(notice.includes("npm i -D chaperone-cli@latest"));
      assert.ok(notice.includes("(-g if installed globally)"));
    }
  });

  test("in a pinned repository, says how to move the pin instead", () => {
    const notice = formatUpdateNotice("1.0.0", "2.0.0", { pinned: true });
    assert.ok(notice.includes("This repository pins 1.0.0:"));
    assert.ok(notice.includes("chaperone pin 2.0.0"));
    assert.ok(!notice.includes("npm i"));
  });

  test("where the machine default chose the version, says how to move the default instead", () => {
    // Installing a newer chaperone changes nothing there: the default decides.
    const notice = formatUpdateNotice("1.0.0", "2.0.0", { machineDefault: true });
    assert.ok(notice.includes("The machine default is 1.0.0:"));
    assert.ok(notice.includes("chaperone default 2.0.0"));
    assert.ok(!notice.includes("npm i"));
    // eslint-disable-next-line no-control-regex
    const widths = new Set(notice.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter(Boolean).map((line) => line.length));
    assert.strictEqual(widths.size, 1);
  });

  test("the box fits its longest line", () => {
    for (const install of ["project", "global", "unknown"] as const) {
      // eslint-disable-next-line no-control-regex
      const plain = formatUpdateNotice("1.0.0", "2.0.0", { install }).replace(/\x1b\[[0-9;]*m/g, "");
      const widths = new Set(plain.split("\n").filter(Boolean).map((line) => line.length));
      assert.strictEqual(widths.size, 1, install);
    }
  });
});

describe("installKind", () => {
  test("in the node_modules of the project it runs in: project", () => {
    const file = "/home/ada/app/node_modules/chaperone-cli/dist/update-notifier.js";
    assert.strictEqual(installKind(file, "/home/ada/app"), "project");
    assert.strictEqual(installKind(file, "/home/ada/app/packages/web"), "project");
  });

  test("pnpm's store inside the project: project", () => {
    const file = "/home/ada/app/node_modules/.pnpm/chaperone-cli@1.0.0/node_modules/chaperone-cli/dist/update-notifier.js";
    assert.strictEqual(installKind(file, "/home/ada/app"), "project");
  });

  test("in a node_modules the working directory is not in: global", () => {
    assert.strictEqual(installKind("/usr/local/lib/node_modules/chaperone-cli/dist/update-notifier.js", "/home/ada/app"), "global");
    // A sibling folder whose name starts the same is not inside it
    assert.strictEqual(installKind("/home/ada/app/node_modules/chaperone-cli/dist/update-notifier.js", "/home/ada/app2"), "global");
  });

  test("Windows paths", () => {
    const global = String.raw`C:\Users\ada\AppData\Roaming\npm\node_modules\chaperone-cli\dist\update-notifier.js`;
    assert.strictEqual(installKind(global, String.raw`C:\work\app`), "global");
    const local = String.raw`C:\work\app\node_modules\chaperone-cli\dist\update-notifier.js`;
    assert.strictEqual(installKind(local, String.raw`C:\work\app`), "project");
  });

  test("npx's cache, or a checkout without node_modules: unknown", () => {
    assert.strictEqual(installKind("/home/ada/.npm/_npx/1a2b/node_modules/chaperone-cli/dist/update-notifier.js", "/home/ada/app"), "unknown");
    assert.strictEqual(installKind("/home/ada/chaperone-cli/src/update-notifier.ts", "/home/ada/chaperone-cli"), "unknown");
  });
});

describe("readCache", () => {
  /** Run `code` (with readCache and writeCache in scope) in a process whose home is `home`; its stdout. */
  const runInHome = (home: string, code: string): string => {
    const program = `const { readCache, writeCache } = await import(${JSON.stringify(join(import.meta.dirname, "update-notifier.ts"))});
${code}`;
    const run = spawnSync(process.execPath, ["--input-type=module", "--eval", program], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8",
    });
    return run.stdout;
  };
  /** What readCache returned, as JSON, in a home that holds `content` as the cache file. */
  const readCacheWith = (content: string): string =>
    runInHome(makeProject({ ".chaperone/update-check-npm.json": content }), "console.log(JSON.stringify(readCache()));");

  afterEach(cleanupProjects);

  test("returns the cache as written, other fields included", () => {
    const cache = { lastChecked: 1, latestVersion: "2.0.0", currentVersion: "1.0.0", note: "kept" };
    assert.deepStrictEqual(JSON.parse(readCacheWith(JSON.stringify(cache))), cache);
  });

  test("never reads the binaries' cache (update-check.json, from GitHub releases)", () => {
    const binaries = JSON.stringify({ lastChecked: Date.now(), latestVersion: "9.9.9", currentVersion: "0.12.1" });
    const home = makeProject({ ".chaperone/update-check.json": binaries });
    assert.strictEqual(JSON.parse(runInHome(home, "console.log(JSON.stringify(readCache()));")), null);
  });

  test("writeCache writes update-check-npm.json and leaves the binaries' update-check.json alone", () => {
    const binaries = JSON.stringify({ lastChecked: 1, latestVersion: "0.12.1", currentVersion: "0.12.1" });
    const home = makeProject({ ".chaperone/update-check.json": binaries });
    const cache = { lastChecked: 2, latestVersion: "0.13.0", currentVersion: "0.12.1" };
    runInHome(home, `writeCache(${JSON.stringify(cache)});`);
    assert.deepStrictEqual(JSON.parse(readFileSync(join(home, ".chaperone", "update-check-npm.json"), "utf8")), cache);
    assert.strictEqual(readFileSync(join(home, ".chaperone", "update-check.json"), "utf8"), binaries);
  });

  test("returns null for a cache of the wrong shape", () => {
    assert.strictEqual(JSON.parse(readCacheWith('{ "lastChecked": "yesterday" }')), null);
    assert.strictEqual(JSON.parse(readCacheWith("null")), null);
  });
});
