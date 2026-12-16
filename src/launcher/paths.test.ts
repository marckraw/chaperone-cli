import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cachedBinaryPath,
  findChecksum,
  homeRelativePath,
  releaseAsset,
  releaseFileUrl,
  resolveCacheRoot,
  resolveMachineConfigPath,
} from "./paths.ts";

describe("resolveMachineConfigPath (the machine default's file)", () => {
  const home = "/home/ada";

  test("defaults to ~/.config/chaperone/config.json on Linux and macOS", () => {
    assert.strictEqual(resolveMachineConfigPath({ env: {}, platform: "linux", home }), "/home/ada/.config/chaperone/config.json");
    assert.strictEqual(resolveMachineConfigPath({ env: {}, platform: "darwin", home: "/Users/ada" }), "/Users/ada/.config/chaperone/config.json");
  });

  test("follows an absolute XDG_CONFIG_HOME and ignores a relative one", () => {
    assert.strictEqual(resolveMachineConfigPath({ env: { XDG_CONFIG_HOME: "/etc/ada" }, platform: "linux", home }), "/etc/ada/chaperone/config.json");
    assert.strictEqual(resolveMachineConfigPath({ env: { XDG_CONFIG_HOME: "conf" }, platform: "darwin", home }), "/home/ada/.config/chaperone/config.json");
  });

  test("uses %APPDATA% on Windows, and an absolute XDG_CONFIG_HOME there too", () => {
    const winHome = "C:\\Users\\ada";
    assert.strictEqual(resolveMachineConfigPath({ env: { APPDATA: "D:\\Roaming" }, platform: "win32", home: winHome }), "D:\\Roaming\\chaperone\\config.json");
    assert.strictEqual(resolveMachineConfigPath({ env: {}, platform: "win32", home: winHome }), "C:\\Users\\ada\\AppData\\Roaming\\chaperone\\config.json");
    assert.strictEqual(resolveMachineConfigPath({ env: { XDG_CONFIG_HOME: "C:\\xdg", APPDATA: "D:\\Roaming" }, platform: "win32", home: winHome }), "C:\\xdg\\chaperone\\config.json");
  });
});

describe("homeRelativePath", () => {
  test("shows a path inside the home directory as ~/...", () => {
    assert.strictEqual(homeRelativePath("/home/ada/.config/chaperone/config.json", "/home/ada", "linux"), "~/.config/chaperone/config.json");
    assert.strictEqual(homeRelativePath("/home/ada/.config/chaperone/config.json", "/home/ada/", "darwin"), "~/.config/chaperone/config.json");
  });

  test("leaves other paths, a sibling that shares the prefix, and Windows paths alone", () => {
    assert.strictEqual(homeRelativePath("/etc/chaperone/config.json", "/home/ada", "linux"), "/etc/chaperone/config.json");
    assert.strictEqual(homeRelativePath("/home/adam/.config/x.json", "/home/ada", "linux"), "/home/adam/.config/x.json");
    assert.strictEqual(homeRelativePath("/x/config.json", "/", "linux"), "/x/config.json");
    assert.strictEqual(homeRelativePath("C:\\Users\\ada\\x.json", "C:\\Users\\ada", "win32"), "C:\\Users\\ada\\x.json");
  });
});

describe("resolveCacheRoot", () => {
  const home = "/home/ada";
  const cwd = "/work/project";

  test("defaults to ~/.cache/chaperone on Linux and macOS", () => {
    assert.strictEqual(resolveCacheRoot({ env: {}, platform: "linux", home, cwd }), "/home/ada/.cache/chaperone");
    assert.strictEqual(resolveCacheRoot({ env: {}, platform: "darwin", home: "/Users/ada", cwd }), "/Users/ada/.cache/chaperone");
  });

  test("follows an absolute XDG_CACHE_HOME and ignores a relative one", () => {
    assert.strictEqual(resolveCacheRoot({ env: { XDG_CACHE_HOME: "/var/cache/ada" }, platform: "linux", home, cwd }), "/var/cache/ada/chaperone");
    assert.strictEqual(resolveCacheRoot({ env: { XDG_CACHE_HOME: "relative" }, platform: "linux", home, cwd }), "/home/ada/.cache/chaperone");
  });

  test("CHAPERONE_CACHE_DIR wins, and a relative one resolves against the working directory", () => {
    const env = { CHAPERONE_CACHE_DIR: "/tmp/pins", XDG_CACHE_HOME: "/var/cache/ada" };
    assert.strictEqual(resolveCacheRoot({ env, platform: "linux", home, cwd }), "/tmp/pins");
    assert.strictEqual(resolveCacheRoot({ env: { CHAPERONE_CACHE_DIR: "pins" }, platform: "linux", home, cwd }), "/work/project/pins");
  });

  test("uses %LOCALAPPDATA% on Windows", () => {
    assert.strictEqual(resolveCacheRoot({ env: { LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" }, platform: "win32", home: "C:\\Users\\ada", cwd: "C:\\" }), "C:\\Users\\ada\\AppData\\Local\\chaperone\\cache");
    assert.strictEqual(resolveCacheRoot({ env: {}, platform: "win32", home: "C:\\Users\\ada", cwd: "C:\\" }), "C:\\Users\\ada\\AppData\\Local\\chaperone\\cache");
  });
});

describe("cachedBinaryPath", () => {
  test("keeps one directory per version", () => {
    assert.strictEqual(cachedBinaryPath("/c", "0.9.0", "chaperone-linux-x64", "linux"), "/c/0.9.0/chaperone-linux-x64");
    assert.strictEqual(cachedBinaryPath("C:\\c", "0.9.0", "chaperone-windows-x64.exe", "win32"), "C:\\c\\0.9.0\\chaperone-windows-x64.exe");
  });
});

describe("releaseAsset", () => {
  test("names the asset each platform downloads", () => {
    assert.strictEqual(releaseAsset("darwin", "arm64"), "chaperone-darwin-arm64");
    assert.strictEqual(releaseAsset("darwin", "x64"), "chaperone-darwin-x64");
    assert.strictEqual(releaseAsset("linux", "x64"), "chaperone-linux-x64");
    assert.strictEqual(releaseAsset("linux", "arm64"), "chaperone-linux-arm64");
    assert.strictEqual(releaseAsset("win32", "x64"), "chaperone-windows-x64.exe");
  });

  test("returns null where no binary is published", () => {
    assert.strictEqual(releaseAsset("win32", "arm64"), null);
    assert.strictEqual(releaseAsset("freebsd", "x64"), null);
    assert.strictEqual(releaseAsset("linux", "ia32"), null);
  });

  test("matches every target build.ts publishes", () => {
    const build = readFileSync(join(import.meta.dirname, "..", "..", "build.ts"), "utf-8");
    const targets = [...build.matchAll(/name: "([a-z]+)-([a-z0-9]+)", target: "[^"]+", extension: "([^"]*)"/g)];
    assert.strictEqual(targets.length, 5);
    for (const [, os, cpu, extension] of targets) {
      const platform = os === "windows" ? "win32" : os!;
      assert.strictEqual(releaseAsset(platform, cpu!), `chaperone-${os}-${cpu}${extension}`);
    }
  });
});

describe("releaseFileUrl", () => {
  test("uses the v-prefixed tag", () => {
    assert.strictEqual(releaseFileUrl("https://github.com/marckraw/chaperone-cli/releases/download", "0.9.0", "SHA256SUMS.txt"), "https://github.com/marckraw/chaperone-cli/releases/download/v0.9.0/SHA256SUMS.txt");
    assert.strictEqual(releaseFileUrl("http://mirror.local/chaperone/", "0.9.0", "chaperone-linux-x64"), "http://mirror.local/chaperone/v0.9.0/chaperone-linux-x64");
  });
});

describe("findChecksum", () => {
  const a = "a".repeat(64);
  const b = "B".repeat(64);
  const sums = `${a}  chaperone-darwin-arm64\n${b} *chaperone-linux-x64\r\n${"c".repeat(64)}  chaperone-linux-x64-baseline\n`;

  test("finds the entry for exactly that asset", () => {
    assert.strictEqual(findChecksum(sums, "chaperone-darwin-arm64"), a);
    assert.strictEqual(findChecksum(sums, "chaperone-linux-x64"), "b".repeat(64));
  });

  test("returns null when the asset has no entry", () => {
    assert.strictEqual(findChecksum(sums, "chaperone-windows-x64.exe"), null);
    assert.strictEqual(findChecksum("not a checksum file", "chaperone-darwin-arm64"), null);
  });
});
