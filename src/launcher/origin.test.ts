import assert from "node:assert/strict";
import { test } from "node:test";
import { installOrigin } from "./origin.ts";

const PACKAGE = "node_modules/chaperone-cli";
const PNPM_STORE = "node_modules/.pnpm/chaperone-cli@0.14.0/node_modules/chaperone-cli";

function assertOrigins(cases: ReadonlyArray<readonly [string, ReturnType<typeof installOrigin>]>): void {
  for (const [path, origin] of cases) assert.equal(installOrigin(path), origin, path);
}

test("npm's npx cache is npx, on macOS, Linux and Windows", () => {
  assertOrigins([
    [`/home/me/.npm/_npx/777ca25d9d752b9d/${PACKAGE}`, "npx"],
    [`/Users/me/.npm/_npx/0123456789abcdef/${PACKAGE}`, "npx"],
    [`C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\0123456789abcdef\\node_modules\\chaperone-cli`, "npx"],
  ]);
});

test("pnpm dlx's cache and its older temporary folder are pnpm dlx", () => {
  assertOrigins([
    [`/home/me/.cache/pnpm/dlx/abcdef/19b2c3d4e5f-1a2b/${PNPM_STORE}`, "pnpm dlx"],
    [`/Users/me/Library/Caches/pnpm/dlx/abcdef/19b2c3d4e5f-1a2b/${PACKAGE}`, "pnpm dlx"],
    [`C:\\Users\\me\\AppData\\Local\\pnpm-cache\\dlx\\abcdef\\19b2c3d4e5f-1a2b\\node_modules\\chaperone-cli`, "pnpm dlx"],
    [`/tmp/dlx-4242/${PNPM_STORE}`, "pnpm dlx"],
  ]);
});

test("yarn dlx's temporary project is yarn dlx", () => {
  assertOrigins([[`/tmp/xfs-1a2b3c4d/dlx-4242/${PACKAGE}`, "yarn dlx"]]);
});

test("global prefixes of npm, nvm, Homebrew, Volta, pnpm, yarn 1 and bun are global", () => {
  assertOrigins([
    [`/usr/local/lib/${PACKAGE}`, "global"],
    [`/opt/homebrew/lib/${PACKAGE}`, "global"],
    [`/home/me/.nvm/versions/node/v24.11.0/lib/${PACKAGE}`, "global"],
    [`/home/me/.volta/tools/image/packages/chaperone-cli/lib/${PACKAGE}`, "global"],
    [`C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\chaperone-cli`, "global"],
    [`C:\\Program Files\\nodejs\\node_modules\\chaperone-cli`, "global"],
    [`C:\\Users\\me\\AppData\\Roaming\\nvm\\v24.11.0\\node_modules\\chaperone-cli`, "global"],
    [`/home/me/.local/share/pnpm/global/5/${PNPM_STORE}`, "global"],
    [`/home/me/.config/yarn/global/${PACKAGE}`, "global"],
    [`/home/me/.bun/install/global/${PACKAGE}`, "global"],
  ]);
});

test("a source checkout or another project's node_modules has no origin to name", () => {
  assertOrigins([
    ["/home/me/code/chaperone-cli", null],
    [`/home/me/code/other-repo/${PACKAGE}`, null],
    [`/home/me/code/other-repo/${PNPM_STORE}`, null],
    [`/home/me/code/dlx-tools/${PACKAGE}`, null],
    [`/home/me/global/other-repo/${PACKAGE}`, null],
  ]);
});

test("only folders above the first node_modules count", () => {
  assertOrigins([[`/home/me/code/other-repo/node_modules/_npx/node_modules/dlx/lib/${PACKAGE}`, null]]);
});
