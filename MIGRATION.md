# Moving to the npm package (chaperone-cli)

Chaperone ships as the npm package `chaperone-cli`, for Node 24 or later. The command is still `chaperone`. Versions up to 0.12 were binaries, installed with `install.sh`, a download step in CI or a wrapper script, and pinned with `chaperoneVersion` in `.chaperone.json`. Those releases stay on GitHub, so an old pin keeps working until its repository moves. Newer versions are on npm only.

A repository moves once, in one pull request, and this section is all you need for it. The rest of the file is reference: what [0.16](#coming-from-015-what-016-changed) and [0.15](#coming-from-014-what-015-changed) changed, for every repository that installs that version or a later one, [what changed in the checks](#what-changed-in-the-checks-before-013) for repositories older than 0.12, [moving checks into Chaperone](#moving-checks-into-chaperone), and the [history of the binaries](#history-the-binaries-010-to-012). **Don't follow the history's steps** (`chaperone pin`, `chaperone default`, `install.sh`, `CHAPERONE_VERSION=pinned`, the wrapper parity check): they explain how a repository got where it is, not how it moves to npm.

## Steps

1. **Record what runs today, before you change anything.** Run the repository's tests and audit on an up-to-date master first, so failures that were already there aren't blamed on the move. Note the version (`chaperoneVersion` in `.chaperone.json`, a `VERSION` constant in a wrapper script, a version in CI) and how it runs (a wrapper script, a download in CI, a `chaperone` on the `PATH`). Then save its report, run the way the repository runs it, for step 10:

   ```sh
   node scripts/chaperone.mjs check --format json > /tmp/before.json; echo "exit=$?"   # through a wrapper script
   chaperone check --format json > /tmp/before.json; echo "exit=$?"                    # through the installed binary
   ```

   If the binary of the version you noted isn't on your machine, install it for this run only. This is the one use of `install.sh` in a move: `mkdir -p /tmp/old-chaperone && curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | CHAPERONE_VERSION=<version> CHAPERONE_INSTALL_DIR=/tmp/old-chaperone sh`, then run `/tmp/old-chaperone/chaperone`.

2. **Find every place that mentions Chaperone.** Search for the word, not for file names or commands:

   ```sh
   git grep -n -i chaperone
   ```

   Expect hits in package.json scripts, git hooks (`.husky/*`, `lefthook.yml`, `.pre-commit-config.yaml`, `simple-git-hooks`), CI workflows, the wrapper script and its tests, `.chaperone.json` and the local presets it extends, scripts that read the config, code that writes configs (templates, tests, fixtures), and docs. A narrower search misses things: in JSON a rule names the wrapper as `scripts/chaperone\\.mjs`, which neither `grep 'chaperone.mjs'` nor `grep -F chaperone.mjs` finds. Every hit is handled by one of the steps below, or is a dated record (a changelog, an audit) that stays as it is.

3. **Use Node 24 or later** wherever Chaperone runs: on your machine and in CI. Keep the repository's own way of choosing Node (`node-version-file: .nvmrc` in `actions/setup-node`, a `.node-version` file) and raise the version there. Don't add a `node-version: 24` next to it: some repositories have a rule that forbids it.

4. **Add the devDependency** at the root of the repository, and commit `package.json` and the lockfile (and `pnpm-workspace.yaml` when the version goes in a catalog). Install 0.14 or later. (0.13 still depended on the AI SDK, which brought `@opentelemetry/api` into the install, where pnpm can link it as an optional peer of other packages.)

   | | Add it | Upgrade later |
   |---|---|---|
   | npm | `npm i -D -E chaperone-cli` | `npm i -D -E chaperone-cli@latest` |
   | pnpm | `pnpm add -D -E chaperone-cli` (`-w` at a workspace root) | `pnpm add -D -E chaperone-cli@latest` |
   | Yarn | `yarn add -D -E chaperone-cli` | `yarn add -D -E chaperone-cli@latest` |

   `-E` writes the exact version. A range works too, and pnpm workspaces may use a catalog: see [pnpm, Yarn and exact versions](#pnpm-yarn-and-exact-versions).

5. **Remove `chaperoneVersion`** from `.chaperone.json`, and from every config that something writes: a template or generator that creates `.chaperone.json`, a test or canary that writes a scratch config, a fixture. A repository that writes configs for other projects (a generator, a `doctor --write` command) must also add `chaperone-cli` to the project it writes, and remove a pin left there. The lockfile is the only pin now. While a `chaperoneVersion` is left, chaperone-cli reads it as follows:
   - the same version as the one running: a note (`remove "chaperoneVersion" from .chaperone.json: the version comes from the chaperone-cli devDependency (package.json or your workspace catalog).`), and the check runs;
   - any other version: exit code 2 before anything runs, `--version` and `--help` included (`pinned-version-unavailable` in `--format json`). A pin older than 0.13 always differs, since npm never had those versions.

   `CHAPERONE_IGNORE_PIN=1` runs the invoked `chaperone` and skips both the pin and the project's install. It's for a one-off comparison, not for scripts.

6. **Delete the wrapper script**, if there is one: the script (often `scripts/chaperone.mjs`), the helpers and tests that belong to it, and the cache it kept (such as `node_modules/.cache/chaperone`). There's nothing to prove first: step 10 compares the reports. Do read each file before deleting it, though. A script next to the wrapper that reads `.chaperone.json` (step 9) is a different thing, and may still be needed. Note what else the wrapper did. Forwarding signals is no longer needed, since npm links `node_modules/.bin/chaperone` to the CLI and pnpm's shim `exec`s Node, so no process sits in between. A SHA-256 check of the binary is replaced by the lockfile's integrity hash. A version line it printed on stderr has to come from somewhere else now (step 7).

7. **Run it by its path in package.json scripts and git hooks:**

   ```json
   "scripts": {
     "chaperone": "./node_modules/.bin/chaperone check"
   }
   ```

   Hooks call that script (`npm run chaperone`) or the path. A bare `chaperone`, `npx --no -- chaperone` or `pnpm exec chaperone` runs the project's version when it is installed, but falls back to a `chaperone` installed on the machine when it isn't, and many machines still have an old binary. The path fails instead. See [Which chaperone runs](#which-chaperone-runs).

   The same goes for scripts and tests that run the wrapper or a bare `chaperone`: canary runners, boundary tests, evals, tests that check the `--version` output. Point them at `node_modules/.bin/chaperone` and run it as a command, not with `node` (pnpm's is a shell script). If something read the version line the wrapper printed, have the script print it now (`./node_modules/.bin/chaperone --version`).

8. **In CI, install the dependencies and run the script.** Delete every step that installed Chaperone: `install.sh` (`CHAPERONE_VERSION=…`), a download of a release binary, a step that read `chaperoneVersion`, CI variables that name a version, and **every cache step whose key uses `chaperoneVersion`**. Once the field is gone, such a key doesn't fail. It quietly becomes `…-undefined` (or ends in nothing), and the job carries on. Pushing a change to `.github/workflows/*` needs a token that may edit workflows (the `workflow` scope, or the Workflows permission of a fine-grained token or app): check yours before you start, not at the push.

   ```yaml
   # Before
   - run: curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | CHAPERONE_VERSION=pinned sh
   - run: chaperone check --format ai

   # After
   - uses: actions/setup-node@v4
     with:
       node-version-file: .nvmrc   # the repository's own choice, at 24 or later (step 3)
       cache: npm
   - run: npm ci
   - run: ./node_modules/.bin/chaperone check --format ai
   ```

   With pnpm, install with `pnpm install --frozen-lockfile` and run the same path, or the package.json script.

9. **Update what still describes the old setup.**
   - **Rules** in `.chaperone.json` and its local presets that name the wrapper or the old command, such as a `package-json` rule (`package-fields` before 0.16) requiring `scripts.chaperone` to be `^node scripts/chaperone\\.mjs check$`. Rewrite them for the new setup rather than deleting them: `^\\./node_modules/\\.bin/chaperone check$`, and perhaps a required `devDependencies.chaperone-cli`. If the repository has canaries for those rules, update them too.
   - **Scripts that list or inspect the rules** must use `loadConfig` from `chaperone-cli`. It merges the built-in presets, the local presets and `.chaperone.json` the way `check` does, and leaves out disabled rules. Parsing `.chaperone.json` yourself misses every rule a preset brings, and the built-in presets exist only inside the package:

     ```js
     import { loadConfig } from "chaperone-cli";

     const config = loadConfig(process.cwd()); // throws ConfigError when the config is invalid
     const regexRules = (config.rules?.custom ?? []).filter((rule) => rule.type === "regex");
     ```

     `loadConfig` returns the merged rules, without the file each came from. A script that needs each rule's source file, or that writes a changed config back and runs it with `--config`, keeps its own reader.

   - **Scripts that used the binary as more than a CLI:** running it as a Bun runtime (`BUN_BE_BUN=1`), or reading the built-in presets out of its bytes. Do that work in Node with the package's exports instead.
   - **Docs:** README, AGENTS.md, CLAUDE.md and contributing guides that describe the wrapper, the download, `chaperone pin` or `chaperoneVersion`. Dated records stay as they are. An ADR that describes the old setup gets a status note saying what replaced it.
   - **Tests and fixtures** that use `chaperoneVersion` or the wrapper's command as sample data: change the sample, so the retired field isn't shown as current.

10. **Compare the reports, and fix what is new.**

    ```sh
    ./node_modules/.bin/chaperone check --format json > /tmp/after.json; echo "exit=$?"
    diff <(jq -S .results /tmp/before.json) <(jq -S .results /tmp/after.json)
    diff <(jq -S '[.rules[] | {id, status, filesChecked}]' /tmp/before.json) \
         <(jq -S '[.rules[] | {id, status, filesChecked}]' /tmp/after.json)
    ```

    Without `jq`, Node writes the same two views to files to diff (the rules with their keys in another order):

    ```sh
    node -e '
    const fs = require("node:fs");
    const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
    for (const name of ["before", "after"]) {
      const report = JSON.parse(fs.readFileSync(`/tmp/${name}.json`, "utf8"));
      const rules = (report.rules ?? []).map(({ id, status, filesChecked }) => ({ id, status, filesChecked }));
      fs.writeFileSync(`/tmp/${name}.results.json`, JSON.stringify(sorted(report.results), null, 2) + "\n");
      fs.writeFileSync(`/tmp/${name}.rules.json`, JSON.stringify(rules, null, 2) + "\n");
    }'
    diff /tmp/before.results.json /tmp/after.results.json
    diff /tmp/before.rules.json /tmp/after.rules.json
    ```

    The exit codes must match, and the first `diff` must print nothing. In the second, a rule may check a few files fewer: the wrapper files you deleted, a checksums file next to it included. `summary.totalFiles` drops by those the config's `include` matches. To prove where a drop comes from, run the new version on the unchanged base commit, `git worktree add /tmp/base <base-sha>` and then `CHAPERONE_IGNORE_PIN=1 ./node_modules/.bin/chaperone check --cwd /tmp/base --format json`, or the old binary on the new branch. Take the exact commit the branch starts from, not a local `master` that may be behind. (Reports from before 0.8 have no `.rules`; compare `.results` alone.) Coming from 0.12, expect the same report. Coming from 0.10 or 0.11, expect it too, apart from two changes in 0.12 ([below](#what-changed-in-the-checks-before-013)); the first repository moved, from 0.10, got the same results rule by rule. [What changed besides the install](#what-changed-besides-the-install) lists what could still differ. Coming from 0.9 or older, the checks changed on the way: read [What changed in the checks before 0.13](#what-changed-in-the-checks-before-013), then fix the new violations in the code, or record them in a [baseline](./README.md#baselines). Don't delete a rule, lower a severity or widen an exclude to make the check pass.

11. **On each machine, once its repositories have moved** (not part of the pull request): remove the `chaperone` that `install.sh` put in `/usr/local/bin` or `~/.local/bin` (`which chaperone` shows it), its downloaded versions (`chaperone cache clear` before removing it, or delete `~/.cache/chaperone`), and the machine default if you set one (`CHAPERONE_DEFAULT_VERSION`, or `~/.config/chaperone/config.json`). For `chaperone` on the `PATH` everywhere, `npm i -g chaperone-cli` replaces it.

## Done when

- `package.json` has `chaperone-cli` 0.14 or later as a devDependency, and the lockfile is committed.
- `git grep -n chaperoneVersion` finds nothing but dated records, and code and tests that remove or forbid the field (they have to name it).
- No wrapper script, `install.sh` line, binary download, or cache keyed on Chaperone's version is left.
- Scripts, hooks and CI run `./node_modules/.bin/chaperone`, or a package.json script that does.
- Rules, scripts that read the config, docs and fixtures describe the new setup.
- `./node_modules/.bin/chaperone --version` prints `chaperone v<version> (local install)`.
- The report is the one from before, or each difference is explained, and fixed or baselined. CI passes.

## Which `chaperone` runs

| How it is called | The project's install is there | It is missing (a fresh clone, a branch switch without an install) |
|---|---|---|
| `./node_modules/.bin/chaperone` | the project's version | fails: `not found` |
| a bare `chaperone` in a package.json script | the project's version | the first `chaperone` on the `PATH` |
| `npx --no -- chaperone`, `pnpm exec chaperone` | the project's version | a `chaperone` installed on the machine |
| a global `chaperone` of 0.13 or later | hands over to the project's version | runs itself |
| a global binary of 0.12 or older | runs itself, or the version a pin or machine default names | the same |

Only a global of 0.13 or later knows about npm. It looks for `node_modules/chaperone-cli` from the working directory up (from `--cwd` when given), and runs that installation when its version is a different one. Older binaries never look: they run the version they are, or the one a `chaperoneVersion` or a machine default names. Machines that ran Chaperone before npm usually still have such a binary, so scripts and hooks name the path, where a missing install is an error rather than a silent run of an old version.

In a terminal, `npx --no -- chaperone` is fine once the project is installed. `--no` refuses to download: without it, a missing install makes npx fetch `chaperone`, an unrelated npm package. `--` passes flags such as `--version` to Chaperone.

`chaperone --version` says which one runs. The project's own install prints `chaperone v0.14.0 (local install)`. Anything else names where it runs from instead: `global`, `npx`, `pnpm dlx`, `yarn dlx`, or `running from <folder>` when it can't tell, followed by `; this repository has no chaperone-cli in node_modules` (or `; local install has the same version`). A binary of 0.12 or older prints none of these.

## pnpm, Yarn and exact versions

- **pnpm workspaces:** add it at the root, `pnpm add -D -w -E chaperone-cli`. `pnpm exec chaperone` finds the root's install from any package in the workspace.
- **pnpm catalogs:** if the root's other devDependencies use `catalog:`, do the same, by hand: add `chaperone-cli: 0.14.0` to the `catalog` in `pnpm-workspace.yaml` and `"chaperone-cli": "catalog:"` to `package.json`, then run `pnpm install`. Don't use `pnpm add --save-catalog`. It doesn't exist before pnpm 10.12, and later versions rewrite `pnpm-workspace.yaml`: 10.20 drops its comments, changes the quotes and re-sorts it, and 10.34 re-sorts it, which leaves comments next to the wrong entries. Check that the lockfile diff changes nothing but chaperone-cli and what it brings. An upgrade then changes the catalog entry, followed by `pnpm install`.
- **Yarn:** `yarn chaperone` runs the project's bin. With Plug'n'Play there is no `node_modules`, so neither the `./node_modules/.bin` path nor a global's handover can find the install: use `yarn chaperone` in scripts and hooks there. This guide has been tried with npm and pnpm, not with Plug'n'Play: compare the reports (step 10) with extra care.
- **An exact version or a range:** the lockfile pins the version that runs either way. `npm i -D chaperone-cli` without `-E` writes `^0.14.0`, which for a 0.x version allows 0.14 patches only, taken when the lockfile is next refreshed. Use an exact version unless the repository's other devDependencies use ranges. With an exact version, `package.json` itself says which version runs, which is what people, rules and tools that read `package.json` see. Either way, an upgrade is a one-line change that CI checks.

## What changed besides the install

- **Node instead of Bun.** The binaries were built with Bun, which runs regexes on JavaScriptCore. The package runs on Node, whose regexes are V8's. Rule patterns are JavaScript regexes in both, and on the repositories compared so far they matched the same text, but the two engines can differ in corner cases. The report comparison in step 10 is what catches that. Timings differ as well: a script that times rules (a regex budget) must time them in Node now, and its old numbers don't carry over. Don't count on the move alone making the check faster: on the first large repository moved, a full check took about as long as before.
- **A second TypeScript.** chaperone-cli depends on `typescript` 5.9, `zod` 4 and `picomatch` 4. Some rules read code with TypeScript's compiler API, which the `typescript` 7 package no longer has, so a repository on TypeScript 6 or 7 gets 5.9 installed next to its own. A check that allows only one TypeScript version in the lockfile has to allow this one.
- **Globs** are matched by picomatch instead of Bun's glob. The two agreed on every pattern from the repositories compared, dot folders such as `.storybook/` included.
- **Retired in 0.13:** `chaperone pin`, `chaperone default` and `chaperone cache` exit with code 2 and say what to do instead. The machine default (`CHAPERONE_DEFAULT_VERSION`, `defaultVersion` in `~/.config/chaperone/config.json`) is no longer read; while one is set to another version, each run prints a note asking you to remove it. `chaperone init` no longer writes `chaperoneVersion`.
- **Removed in 0.14: `chaperone analyze`.** Chaperone no longer calls AI APIs or depends on the AI SDK. If a script or CI job runs `chaperone analyze`, remove it: the command now exits with code 2. To write rules from `CLAUDE.md` or `AGENTS.md`, ask your coding agent (see "Writing rules with a coding agent" in the README). Configs keep loading: `aiInstructions`, `source` and `originalText` are accepted and not read. The `analyze`, `runAnalyze` and `formatAnalyzeResult` exports are gone.

## Ignore the old binaries' update notice

Binaries look for updates among the GitHub releases, and the newest release there is 0.12.1, the last binary. So a 0.12.0 or older binary keeps printing `Update available: … → 0.12.1`, followed by `This repository pins …: chaperone pin 0.12.1`, `The machine default is …: chaperone default 0.12.1`, or a link to the release. Released binaries can't be changed, so the notice never mentions npm. Ignore it: don't upgrade to 0.12.1 on the way, move straight to `chaperone-cli`. `CHAPERONE_NO_UPDATE_CHECK=1` turns the notice off from 0.8 on, and it is already off when `CI` is set. Once a repository runs `chaperone-cli`, the notice comes from npm and says `npm i -D chaperone-cli@latest`.

# Coming from 0.15: what 0.16 changed

## `only-in` replaces three ways to forbid code

`regex`, `forbidden-import`, and `forbiddenPatterns` and `assertions.mustNotImport` in `file-contract` are gone. A config that still has one fails with exit code 2 and says what to write.

A script in this repository converts a config and the local files it extends. Run it from a clone of chaperone-cli, on a clean git tree:

```sh
node scripts/convert-config.ts <path to .chaperone.json>
```

It prints what needs a look. By hand:

| Before | After |
|---|---|
| `regex`: `pattern` | `only-in`: `code` |
| `regex` with `mustMatch: true` (or `forbidden: false`) | [`files`](#files-replaces-file-pairing-file-contract-and-retired-path): `has` |
| `forbidden-import`: a restriction's `source` | `only-in`: `import`. A regex goes between slashes (`"/^@acme\\//"`), a module's name doesn't (`"zod"`) |
| `forbidden-import`: a `checkPatterns` entry's `pattern` | `only-in`: `code`. If it has `^` or `$`, add `"flags": ""` to keep their meaning |
| several entries with their own `message` or `allowedIn` | one rule each |
| `file-contract`: `forbiddenPatterns` | `only-in`: `code`, a list, with `"flags": ""` if one has `^` or `$` |
| `file-contract`: `assertions.mustNotImport` | `only-in`: `import`, a list, with `"includeTypeImports": true` |

**Check these after converting:**

- **More findings in a file that already had one.** Every place is reported, where `checkPatterns` and `forbiddenPatterns` stopped at the first. For one a file, set `"reportOnce": true`.
- **The baseline doesn't match.** Its entries name the rule's type (`regex/no-todo`), which is now `only-in/no-todo`. The same goes for the other new names below. Convert first and fix nothing else, look at what `chaperone check` reports, then rewrite the baseline with `chaperone baseline --allow-growth`. Scripts that read rule names from the report need the new name too.
- **A module's name covers what is under it.** `"react-dom"` now also forbids `react-dom/client`, which `mustNotImport` let pass.

**These fail silently:**

- **`code` doesn't look in comments**, where all the old ones did. See [below](#comments-are-skipped).

## `layers` replaces `import-boundary` and `public-api`

A config that still has one fails with exit code 2 and says what to write. The script above converts both. By hand:

| Before | After |
|---|---|
| `import-boundary`: a layer's `allowImportsFrom` | `layers`: `mayUse` |
| `public-api`: `"modules": "src/features/*"` | `layers`: `"layers": { "features": { "modules": "src/features/*" } }` |
| `public-api`: `barrelFile` | `entry`, in that layer. Leave it out for `index.ts` |
| `public-api`: `files` | `files`, on the rule |
| `public-api`: `allowSameModule: false` | gone: a module may always import its own files |

The findings are the same, but the rule's name in the report and the baseline is now `layers/<id>`. Once converted, you can put `mayUse` and `modules` in one rule. **Then an import that breaks both is reported once**, for the layer.

## `files` replaces `file-pairing`, `file-contract` and `retired-path`

A config that still has one fails with exit code 2 and says what to write. The script above converts all three. By hand:

| Before | After (`files`) |
|---|---|
| `file-pairing`: `"pair": { "from": "\\.ts$", "to": ".test.ts" }`, for `"files": "src/**/*.ts"` | `"needs": "*.test.ts"` |
| `file-pairing`: any other `pair` | `needs`, with the same `from`, `to` and `transform` |
| `retired-path`: a `paths` entry | `gone`: `{ "<pattern>": "<what to do instead>" }` |
| `file-contract`: `requiredPatterns` | `has`. `^` and `$` mean a line's start and end now: add `"flags": ""` to keep the file's |
| `file-contract`: `requiredAnyPatterns` | one pattern in `has`: `(?:a\|b)` |
| `file-contract`: `captureFromPath` and `{{capture}}` | `{{name}}` in `has`: what `*` in `files` matched |
| `file-contract`: `assertions.maxLines` | `maxLines` |
| `mustExportDefault`, `mustExportNamed`, `mustBeModule` | a pattern in `has`, such as `\bexport\s+default\b` |

**Gone, without a replacement:** `minLines`, `maxExports`, `mustHaveJSDoc`, `firstLine`, `mustImport`, `templatedForbiddenPatterns`, `mustExist: false`, and `captureFromPath` for anything but the file's own name. The script leaves such a rule as it is and names it. A pattern in `has` can often say it (`mustImport`: `from ["']zod["']`), and a `command` rule can run your own check.

**Stricter than before, so expect new findings:**

- **An exact file must exist.** A rule for `"files": "src/server.ts"` used to check nothing once that file was gone. Now it's a violation.
- **Comments don't count for `has`** in JavaScript and TypeScript. A file that has the text in a comment only is reported. For a rule about a comment, such as a license header, add `"in": "file"`.
- **Upper and lower case count for `needs`**, also on a Mac.

**These fail silently:**

- **A file that `needs.from` doesn't match is skipped.** `file-pairing` reported it, unless `requireTransformMatch` was `false`. The script names the rules this is about.

The rule's name in the report and the baseline is now `files/<id>`.

## `no-repeats` replaces `duplicate-code`, `repeated-literal` and `unique-capture`

A config that still has one fails with exit code 2 and says what to write. The script above converts all three. By hand:

| Before | After (`no-repeats`) |
|---|---|
| `duplicate-code` | `"of": "code"`. The options are the same |
| `repeated-literal` | `"of": "strings"`. `maxOccurrences` becomes `max`, `literalPattern` `matching`, `contextPattern` `within`, `contextFiles` `withinFiles`, and in `allow`, `literal` becomes `string` |
| `unique-capture`: `"capture": { "pattern": "^(\\d{4})_", "source": "basename" }` | `"of": "names", "key": "^(\\d{4})_"` |

The findings are the same, but the rule's name in the report and the baseline is now `no-repeats/<id>`.

**Gone, without a replacement:** a key from a file's folder (`"source": "path"`, the old default) or from another group than the first. `key` only sees the file's name. The script converts a path pattern that is about the name anyway, and names the ones to write by hand.

## `package-json` replaces `package-fields`

A config that still has it fails with exit code 2 and says what to write. The script above converts it. By hand, the three lists become one map, `fields`:

| Before | After |
|---|---|
| `"requiredFields": ["scripts.build"]` | `"scripts.build": true` |
| `"forbiddenFields": ["resolutions"]` | `"resolutions": false` |
| `"fieldPatterns": { "packageManager": "^pnpm@" }` | `"packageManager": "/^pnpm@/"` |
| `"fieldPatterns": { "main": "^dist/index\\.js$" }` | `"main": "dist/index.js"` |

- **A field in both lists is written once**, with its value.
- **Expect a new finding for a pattern on a value that isn't text**, such as `"private": "^false$"` on `"private": true`. It was never compared. Now it is, as JSON.
- **A message says which field it is about**, in parentheses.

The rule's name in the report and the baseline is now `package-json/<id>`.

## Presets

The built-in presets use the new types, and their rules keep their ids. If you replace one of their rules by its id, your copy stays as you wrote it: convert it like your own rules.

**`chaperone/layered-architecture` and `chaperone/react-layered`: a feature can't import another feature**, not even through its `index.ts`. Expect new findings where one does. Move what both need to a lower layer, or put the features together higher up. To allow it, replace `preset/layer-boundaries` (`preset/fsd-layers` in react-layered) with a copy that has `"features"` in the `mayUse` of `features`.

In both, `preset/feature-public-api` is gone: that rule checks it now. If you switched it off, `check` warns that there's nothing to switch off.

**`chaperone init` suggests presets, and `init --yes` adds every one that fits.** Before, it wrote a config without rules. Only a script that runs `init --yes` in new projects needs a look: what it writes can now find something.

There are new presets that can take the place of rules you copied between projects: `chaperone/cli`, `chaperone/npm-package`, `chaperone/no-comments`, `chaperone/no-any` and `chaperone/no-type-workarounds`. Nothing changes until you add them.

## Comments are skipped

**Rules that look for code (`only-in`, and `has` in `files`) skip comments** in JavaScript and TypeScript files. Before, `// don't call fetch() here` broke a rule against `fetch(`.

- **Fails silently: a rule about comments finds nothing any more**, such as one against `TODO`, `@ts-ignore` or `eslint-disable`. Add `"in": "file"` to it. `chaperone check` warns when the pattern starts with one of these, but not when it comes later in the pattern, so look through your patterns once.
- **You can delete the hand-written "not in a comment" part** of a pattern, usually a lookbehind such as `(?<!^[ \t]*(?:\*|\/\/|\/\*)[^\n]*)`. Leaving it in does no harm, but it's slow and it misses a comment after code.
- **If there is a baseline, run `chaperone baseline`** to remove the entries for matches in comments.

**Rules can have `examples`, and the built-in presets do.** There's nothing to do, but add them to your rules when you move: `chaperone check` then tells you which ones catch nothing. On Chaperone's own repository that was 3 of 16. The report counts the rules without examples, which never fails the check.

## Every problem says what to do next

The rules below have a `suggestion` where they had none, or a clearer one. Nothing to do: the messages are the same, so a baseline still matches.

**Only scripts that read `suggestion` or `context` from `--format json` notice:**

- `layers`, `directive-export-pattern` and `files` (`has`, `maxLines`, `gone`, a file that must exist) now have a `suggestion`.
- `layers`, for two modules that stay apart: the advice moved from `context.expectedValue` to `suggestion`, and `expectedValue` lists the layers that may be used.
- `symbol-reference`: the `suggestion` names the file, and no longer says "Add unit tests".
- `only-in`: `context.expectedValue` says where the code is allowed (`only in src/api/**`), when the rule has `allowedIn`.

## A check remembers the last one

`chaperone check` keeps what it found in `node_modules/.cache/chaperone`, and the next check looks only at the files that changed since. There is nothing to set, and the report is the same. It is off on CI, and `--no-cache` turns it off for one run. The [README](README.md#checking-again) says when a file counts as changed.

What to do: nothing, when git ignores `node_modules`. Give `--no-cache` to a script that measures how long a check takes. For who calls `check()` from code: it remembers nothing, unless `useCache` is true.

## Several threads

A project of 1,000 files or more is checked on two or three threads. There is nothing to set, and the report is the same, in the same order.

- **Rules don't run one after the other any more**, in a project of any size. Fails silently: a `command` rule that writes files for the rules below it. They may read those files before it has written them. Run such a command before `chaperone check` instead. `command` rules still run in their own order, one at a time.
- **`--debug` runs the rules one by one**, on one thread, so it takes longer than a check without it.

# Coming from 0.14: what 0.15 changed

Chaperone is being rebuilt in small releases, and more breaking changes will follow. A repository that works on 0.14 can stay there, and move once at the end. Each release adds its notes here, newest first.

**`chaperone check` no longer runs TypeScript, ESLint and Prettier.** It runs the rules in `.chaperone.json` and nothing else. If one of those tools ran only through Chaperone, upgrading silently drops that check, so look first.

1. **Before you upgrade, see which tools Chaperone runs for you:**

   ```sh
   ./node_modules/.bin/chaperone check --format json | jq -r '.runners[] | "\(.name): \(.status)"'
   ```

2. **For each one that isn't `skipped`, check that CI and your git hooks also run it on its own**, with the same scope: Chaperone ran `tsc --noEmit`, `eslint .` and `prettier --check .` in the project root, with any `rules.<tool>.args`. Add the ones that are missing, next to `chaperone check`.
   - ESLint and Prettier fail differently on their own. Through Chaperone an unformatted file was a warning; `prettier --check .` exits 1.
   - If the baseline covered some of their findings, format or fix those files first, or list them in `.prettierignore` or in ESLint's own suppressions.
3. **Replace `chaperone check --fix`** with the tools themselves, such as `eslint --fix . && prettier --write .`, followed by `chaperone check`. `--fix` now exits with code 2.
4. **Upgrade**, then remove `rules.typescript`, `rules.eslint` and `rules.prettier` from `.chaperone.json` and your own presets.
5. **If there is a baseline, run `chaperone baseline`** to remove the entries those tools left.

Also gone: `runners` in the JSON report, `fixable` on its results, and `runAllTools`, `RunnerSummary` and the `fix` option in the library. A config without rules, or no config at all, now reports `PASSED, but not everything was checked: no rules ran, so nothing was checked`.

**`chaperone init` also detects Biome, oxlint, oxfmt and typescript-eslint.** There's nothing to migrate: it writes them to `project` when it finds them, and it no longer prints a line for each tool it didn't find.

# What changed in the checks before 0.13

The move to npm changes no rule, but a repository also catches up on what changed in the checks since its version. Read the parts for every version after yours.

- **0.12:** a `file-pairing` file that `pair.to` maps to itself is now its own companion, so its "Could not transform" reports stop (and baseline entries for them turn stale). From 0.12.1, a crash exits with code 2 instead of 1.
- **0.11 and the rest of 0.12** added features (baselines, rule types, options) that change nothing until a config uses them. [CHANGELOG.md](./CHANGELOG.md) has the details.
- **0.10** changed nothing in the checks.
- **0.9 and 0.8:** below. Their commands are written as `chaperone`: run them as `./node_modules/.bin/chaperone`.

## Coming from 0.8.x: what 0.9 changed

Skip this part if you are on 0.9 already. 0.9 added four rule types and two fixes. A config that passes on 0.8 keeps working; one fix can turn up violations that were always there (below).

### What's new in 0.9

Four rule types for what review lets through, each one a few lines of config instead of a script:

| Rule type | Fails on | Replaces |
|-----------|----------|----------|
| `comment-integrity` | block comments a merge broke: a doc comment that lost its `/**` or its `*/`, a comment that never closes | a script that scans for comment lines outside comments |
| `unique-capture` | two files that capture the same key from their paths, such as two migrations numbered `0016` | a script that checks migration or ADR numbering |
| `repeated-literal` | a string literal's copies over a limit, such as a Tailwind class string's third copy | a script that counts class strings |
| `duplicate-code` | a copied block of `minTokens` tokens or more, found natively (no jscpd) | jscpd and a wrapper for its allowlist |

They report alike: each finding once, with every place it involves under "Locations" (`context.locations` in `--format json`), and an `allow` list (where there is one) whose entries need a reason and are reported once they excuse nothing. See [Custom Rule Types](./README.md#custom-rule-types) and the [Recipes](./README.md#recipes).

Two fixes:

- **The whole report through a pipe.** The compiled binary could lose everything past the first 64 KB of a report when the reader was slower than the write (`chaperone check --format json | jq` read half a document). The report is now written in full.
- **symbol-reference: a name in a comment is not a reference.** A test that only mentions an export in a comment used to satisfy rules such as "every pure function is tested". Comments in the target files are now ignored; strings still count (`describe("formatPrice", …)`).

### What might newly fail after 0.9

- **symbol-reference rules** can report new "not referenced" violations: an export that a target file only named in a comment (often a test's header comment) was never really referenced. Reference it for real, usually by calling it in the test. Do not add a string or a comment to satisfy the rule. On one 2,000-file project the upgrade found none, so expect few.
- Nothing else changes for existing rules: the four new types run only where a config adds them.

## Coming from 0.7.x: what 0.8 changed

Skip this part if you are on 0.8 already. From 0.7.x (or older), everything below applies on top of 0.9's and 0.10's changes.

Chaperone 0.8 is a "trust first" release. Until 0.7 a lot could go wrong silently: an invalid rule was skipped, a crashed tool counted as a pass, a glob that matched nothing passed, and `--format json` started with terminal escape codes. 0.8 makes all of that loud. Most configs keep working, but some will now fail, and some will find violations that were always there.

Run `chaperone check` once after upgrading. Exit code **2** means the configuration needs fixing (the list of problems is printed, all at once); exit code **1** means real violations.

### What changed in 0.8

- **Config validation.** Every rule, in your config and in every preset, is validated when it loads. Unknown or removed rule types, invalid severities, missing or mistyped fields, invalid regexes and globs are errors (exit 2). Unknown fields are warnings with "did you mean" suggestions.
- **Exit codes.** `0` passed, `1` errors found, `2` configuration, usage or internal error (was `1`). Unknown options and bad `--format` values are usage errors instead of being ignored.
- **Globs and excludes.** Real glob matching (braces everywhere, `**` at any depth, special characters in paths), `.gitignore`-style excludes that are merged with the defaults, and one pruned walk of the tree per run (much faster on big repos).
- **Tool runners fail closed.** A tool that exits with an error but reports nothing parseable is an error, not a pass. Prettier 3 output is read correctly. Skipped tools are always reported with the reason. Runners run concurrently.
- **Regex rules.** `^` and `$` match per line by default (`flags`, default `"m"`), empty matches can no longer hang the check, results include the matched text.
- **Imports.** A real tokenizer replaces the regexes, and import rules resolve tsconfig `paths`/`baseUrl` aliases, directory imports and `.js` → `.ts` specifiers.
- **Visibility.** Rules whose globs match no files, skipped tools and disabled rules appear in every report; `PASSED` is qualified when anything was skipped.
- **Clean machine output.** `--format json` is pure JSON; no ANSI codes when stdout is not a terminal or the format is `json`/`ai`; `--quiet` works in every format.
- **Rule fixes.** public-api accepts directory (barrel) imports, react-component-count skips the parameter list, component-location globs work, file-contract `maxLines` no longer counts a trailing newline, symbol-reference finds more exported functions, `disabled: true` works without `extends`, nested local preset `extends` resolve from the preset's directory.
- **`chaperone analyze`** patches only your own config file (keeps `extends`, never inlines presets) and never writes after a load failure.
- **New:** `check --since <git-ref>`, `CHAPERONE_NO_UPDATE_CHECK=1`.

### What might newly fail after 0.8, and how to fix it

#### 1. Removed rule types (exit 2)

`relationship`, `file-naming`, `file-structure` and `file-suffix-content` were removed in 0.5.0 but were silently skipped until now. They are now errors.

`relationship` → `file-pairing` (companion files) and/or `file-contract` (content):

```jsonc
// before
{
  "id": "pure-files-need-sibling-tests",
  "type": "relationship",
  "severity": "error",
  "when": { "files": "apps/*/src/**/*.pure.ts" },
  "then": [{ "mustHaveCompanion": { "pair": { "from": "\\.pure\\.ts$", "to": ".pure.test.ts" } } }]
}
// after
{
  "id": "pure-files-need-sibling-tests",
  "type": "file-pairing",
  "severity": "error",
  "files": "apps/*/src/**/*.pure.ts",
  "pair": { "from": "\\.pure\\.ts$", "to": ".pure.test.ts" },
  "mustExist": true
}
```

Other `then` actions: `mustNotHaveCompanion` → `file-pairing` with `mustExist: false`; `fileMustContain`/`fileMustNot` → `file-contract` `requiredPatterns`/`forbiddenPatterns`; `maxLines` → `file-contract` `assertions.maxLines`; `mustImport`/`mustNotImport` → `file-contract` `assertions.mustImport`/`mustNotImport`. `companionMustContain`/`companionMustNot`/`companionMaxLines` become a `file-contract` rule whose `files` glob selects the companions.

`file-naming` → `file-pairing`: rename `pattern` to `files` and replace `requireCompanion: { "transform": "$1.test.tsx" }` with `pair: { "from": "\\.tsx$", "to": ".test.tsx" }`.

`file-suffix-content` → `file-contract`: `"files": "src/**/*.presentational.tsx"` (suffix folded into the glob), and `forbiddenPatterns: [{ "pattern": "\\buseEffect", "name": "useEffect" }]` becomes `forbiddenPatterns: ["\\buseEffect"]`.

`file-structure` has no direct replacement: use `file-pairing` (`mustExist: true`) for required companions, `retired-path` for unwanted locations, or a `command` rule that runs a script.

#### 2. Invalid severities (exit 2)

`"severity"` must be `"error"` or `"warning"`. A typo such as `"eror"` used to make the rule's violations count as neither errors nor warnings, so the rule could never fail the check. The error message suggests the closest value.

#### 3. Missing or mistyped fields (exit 2)

Rules that miss a required field used to crash (`undefined is not an object (evaluating '$.match')`) or quietly do nothing. The error now names the rule id and the field, e.g. `rules.custom[3].files (rule "no-console"): missing required field "files"`.

Required fields worth double-checking:

- every rule: `type`, `id`, `severity`;
- `regex`: `files`, `pattern`, `message`;
- `component-location`: `files`, `componentType`, `requiredLocation`, `mustBeIn` (a missing `mustBeIn` used to mean "must NOT be in");
- `file-contract`: `files` plus at least one pattern list or `assertions`;
- `forbidden-import`: `files` plus at least one `restrictions` or `checkPatterns` entry;
- `import-boundary`: every layer needs `files` and `allowImportsFrom`, and may only reference defined layers.

Overriding a preset rule replaces it entirely. If you override a preset rule to change only its severity, copy the whole rule; to switch it off, use `{ "id": "preset/…", "disabled": true }`.

#### 4. `forbidden` on regex rules (warning)

`"forbidden": true` still works as an alias of `"mustMatch": false`, with a deprecation warning. Replace it with `"mustMatch": false` (or just remove it, since that is the default). `"forbidden": true` together with `"mustMatch": true` is an error.

#### 5. Regex rules match `^` and `$` per line

Regex rules now run with the `m` flag by default, so `^\s*export\s+default\b` finds a default export on any line, not only on line 1. This can surface **new violations** for forbidden patterns that use `^` or `$`.

If a rule relied on `^` meaning "start of file" (typically a `mustMatch: true` header check), set `"flags": ""`. To keep per-line anchors and add other flags, include `m`: `"flags": "im"`. Also: a pattern that can match an empty string (for example `TODO|`) used to hang the check; it now only reports non-empty matches, and validation warns about it. Lookahead-only patterns such as `(?=console\.log)` (which also used to hang) now report normally.

#### 6. Excludes are merged with the defaults and follow `.gitignore` rules

- `node_modules` and `.git` (any depth) plus `/dist` and `/build` (project root) are always excluded. Your `exclude` no longer replaces them, so `"exclude": ["data"]` no longer makes Chaperone walk `node_modules`.
- A slash-less pattern matches that name **at any depth**: `"exclude": ["dist"]` now also excludes `packages/x/dist`, and no longer excludes `distribution/` (a prefix match before). Anchor it with a slash to mean only the root: `"/dist"`.
- `**/x` patterns now match at the root too: `"exclude": ["**/*.md"]` now excludes `AGENTS.md`. Globs with braces now work in `exclude` and `allowedIn`: `"**/*.test.{ts,tsx}"` used to match nothing.
- To check something an exclude covers, re-include the directory itself with `!`: `"exclude": ["build", "!src/build"]`. As in `.gitignore`, files below an excluded directory cannot be re-included one by one.

Some rules may now see fewer files (things you excluded now really are excluded) or more files (brace globs in `files` that used to fail now match).

#### 7. Import boundaries and public APIs see aliased imports

`import-boundary` and `public-api` used to look only at relative imports. They now resolve tsconfig `paths`/`baseUrl` aliases (`@/features/auth`), directory imports and `.js` specifiers, so violations hidden behind `@/…` imports **now surface**. Type-only imports (`import type`, `import { type X }`, `export type { X } from`, `typeof import("x")`) are recognised; import-boundary checks them by default (`includeTypeImports: true`), forbidden-import does not.

If a boundary rule now floods with violations you cannot fix yet, lower its `severity` to `"warning"` while you migrate, or (temporarily) set `"integrations": { "useTypescriptPaths": false }` to stop resolving aliases. public-api no longer flags correct barrel imports such as `import { login } from "../features/auth"`; with a custom `barrelFile`, only that file counts as the public API (`index.*` is no longer accepted implicitly).

#### 8. Other behaviour you may notice

- **Tool runners fail closed.** A broken ESLint config (exit 2), `tsc` error TS18003 ("No inputs were found in config file") or a Prettier syntax error now fails the check with the tool's output. Unformatted files reported by Prettier 3 (on stderr) now appear as warnings. Fix the tool configuration, or set `rules.<tool>.enabled: false`.
- **Rules that matched no files** are reported, and `PASSED` becomes `PASSED, but not everything was checked: …`. Check the glob for typos; the exit code is unchanged.
- **`disabled: true` works without `extends`.** Rules you had disabled in a config without `extends` were still running before. A disabled entry whose id nothing defines produces a warning.
- **Nested local presets**: a `./b.json` inside `presets/a.json` now resolves to `presets/b.json` (it used to resolve from the project root).
- **file-contract `maxLines`/`minLines`** count lines, not line breaks: a 3-line file with a trailing newline has 3 lines (it used to count 4). `mustImport`/`mustNotImport` now see side-effect imports, re-exports, dynamic imports and `require()`, and ignore commented-out imports.
- **react-component-count** now counts components with destructured props (`function Card({ title })`) and multi-line `forwardRef<A, B>()` wrappers, which it used to miss: expect new violations in files with several components.
- **component-location**: `requiredLocation: "src/components/ui"` (no trailing slash) means that directory only, no longer any path starting with it (`src/components/ui-kit`); `**` globs work.
- **symbol-reference** recognises more exported functions (`export const f: Fn = …`, generic arrows, nested parentheses in parameters, `let`/`var`): new "not referenced" violations may appear.
- **Exit code 2** replaces `1` for configuration and usage errors. Scripts that tested `$? -eq 1` for "chaperone failed" should treat any non-zero code as failure.
- **Unknown CLI options** (`chaperone check --formatt json`) are errors (exit 2) instead of being ignored.
- **`--format json`** starts with `{`, and adds `status` (`passed`, `passed-with-gaps`, `failed`), `gaps`, `runners`, `rules`, `disabledRules`, `diagnostics` and `since`. Configuration errors are reported as `{ "success": false, "error": "invalid-config", "diagnostics": [...] }` with exit code 2.
- **`chaperone analyze`** only edits your own config file and refuses to run when the config does not load.
- **`chaperone init`** no longer writes `integrations` (`respectEslintIgnore`/`respectPrettierIgnore` never did anything) or the default excludes.

# Moving checks into Chaperone

Optional, and worth it: a check that is config runs in the same pass as the others, honours `--since`, reports in every format, and its config is validated. Replace a script only once the rule finds what the script finds (see [Prove parity before deleting a script](#prove-parity-before-deleting-a-script)).

## From jscpd to `no-repeats`

| `.jscpd.json` | `no-repeats` rule with `"of": "code"` |
|---------------|-----------------------|
| `path` + `pattern` (+ `format`) | `files`: one glob, e.g. `"{apps/*/src,packages/ui/src}/**/*.{ts,tsx}"` |
| `ignore` | `exclude` (`.gitignore`-style, merged with the global `exclude`) |
| `minTokens` | `minTokens` (default 100 instead of jscpd's 50). Tokens are counted the way jscpd 5 counts them, so keep your value. |
| `minLines` | `minLines` (default 5, as in jscpd) |
| a wrapper script's allowlist | `allow: [{ "files": ["a", "b"], "reason": "..." }]`; an entry that no longer matches a copy is reported |
| `// jscpd:ignore-start` ... `// jscpd:ignore-end` | keep them, or write `chaperone-ignore-start` / `chaperone-ignore-end` |
| `threshold` | no equivalent: every copy outside `allow` fails already |
| `mode`, `reporters`, `output`, `exitCode` | not needed: comments are always dropped, and Chaperone reports and exits |

Expect the same copies (on one 1,200-file TypeScript project, the same pairs, line ranges and token counts). The known differences each find more: a copy between a `.ts` and a `.tsx` file counts, re-indented JSX is still a copy, and a copy spanning exactly `minLines` lines counts (jscpd 5 wants one more). A copy's last line is the line of its last token, where jscpd sometimes reports the next one.

## From a class-string script to `no-repeats`

A script that counts copies of class strings in `className`, `cn(...)` and `cva(...)`:

```json
{
  "id": "repeated-classes",
  "type": "no-repeats",
  "severity": "error",
  "files": "{apps,packages}/*/src/**/*.{ts,tsx}",
  "exclude": ["**/*.test.{ts,tsx}", "**/*.stories.tsx"],
  "of": "strings",
  "within": "\\bclassName\\s*=|(?:^|[^\\w$.])(?:cn|cva)\\s*\\(",
  "withinFiles": ["**/*.styles.ts"],
  "ignoreOrder": true,
  "minTokens": 4,
  "max": 2,
  "allow": [{ "string": "flex h-full min-h-0 flex-col", "reason": "A column that fills its pane: layout, not a look" }]
}
```

`attributes` and `functions` become one `within` (an attribute name followed by `=`, a function name followed by `(`), class files become `withinFiles`, "the same utilities in any order" is `ignoreOrder`, and `allowlist: [{ classes, reason }]` becomes `allow: [{ string, reason }]`. Once parity holds (below), delete the script and its `command` rule.

## From a doc-comment script to `comment-integrity`

```json
{
  "id": "merge-broken-comments",
  "type": "comment-integrity",
  "severity": "error",
  "files": "{apps,packages,scripts}/**/*.{ts,tsx,mts,js,mjs,jsx}"
}
```

Point `files` at what the script walked, and exclude what it skipped (build output, generated files). It reports the same three problems at the same lines: a comment line with no comment open (once per run of lines), a comment opening inside another (with the outer comment's line), and a comment that never closes.

## From a migration-numbering script to `no-repeats`

```json
{
  "id": "migration-numbers",
  "type": "no-repeats",
  "severity": "error",
  "files": "db/migrations/*.sql",
  "of": "names",
  "key": "^(\\d{4})_[a-z0-9_]+\\.sql$"
}
```

Copy the script's file-name pattern into `key`, with the number as the first group: files the pattern doesn't match are ignored, as a script that skips them would. This rule only replaces the duplicate-number check. A script that also checks a migration journal (order, dates), a snapshot chain, migrations that run no SQL, or merged migrations that changed keeps doing so: shrink the script to those checks, or keep it whole.

## Prove parity before deleting a script

1. Run the script and the new rule on the current tree, and compare what they report: the same files, lines and groups. Differences need an explanation (the rule's docs list the known ones), not a shrug.
2. Break the tree on purpose, in a scratch copy or a branch you throw away: paste a component into a second file, add a third copy of a class string, delete a doc comment's `/**`, copy a migration under the same number. Run both again: each must report the break.
3. Carry over the script's allowlist entry by entry, with its reason. An entry the rule reports as unused was stale in the script too: remove it, don't keep it quiet.
4. Only then delete the script, its `command` rule and any dependency it alone needed (jscpd).

# History: the binaries (0.10 to 0.12)

> **History. Don't follow these steps.** This part describes the binaries, 0.10 to 0.12: `install.sh`, `chaperoneVersion`, the launcher, `chaperone pin`, `chaperone default`, `chaperone cache` and wrapper scripts. It is here to explain what a repository may have today. From 0.13 on, `pin`, `default` and `cache` exit with code 2, a `chaperoneVersion` that differs from the running version stops the run, and newer versions have no binary to install. To move a repository, follow [Moving to the npm package](#moving-to-the-npm-package-chaperone-cli).

What follows is the 0.10 upgrade guide as it was written then.

0.10 lets every repository pin the Chaperone it runs. Until now `chaperone` was one binary shared by every repository on a machine: upgrading it changed every repository's checks at once, so some repositories wrapped it in a script that downloads a fixed version. Now one field in `.chaperone.json` does that, and the `chaperone` you install runs whatever version each repository pins.

The checks themselves do not change: a config that passes on 0.9 passes on 0.10. Coming from 0.8 or older? Read [Coming from 0.8.x](#coming-from-08x-what-09-changed) and [Coming from 0.7.x](#coming-from-07x-what-08-changed) too: their changes apply to you as well.

## What's new in 0.10

- **`"chaperoneVersion": "0.10.0"`** in `.chaperone.json` pins the version. An exact version (`v0.10.0` is read as `0.10.0`); a range, `latest` or a misspelled field name is an error (exit 2) with a suggestion.
- **The installed `chaperone` is a launcher.** When the pin names another version, it downloads that release once, checks it against the release's `SHA256SUMS.txt`, caches it in `~/.cache/chaperone/<version>/` and runs it with the same arguments, stdio and environment, passing its exit code (and signals) through. It works offline once a version is cached, and it never runs another version in its place: when the pinned one is unavailable, the run fails with exit code 2 and says what to do.
- **`chaperone pin [version]`** writes the field; **`chaperone cache`** lists and clears downloaded versions; **`chaperone --version`** names the version that runs here and the launcher's.
- **`install.sh --version pinned`** (or `CHAPERONE_VERSION=pinned`) installs the version a repository pins: one line in CI.
- **`chaperone init`** pins new configs to the version that wrote them.
- **0.10.1: a machine default.** Where nothing pins a version, `chaperone default <version>` (or `CHAPERONE_DEFAULT_VERSION`) names the version the machine runs, treated exactly like a pin. A machine with many unpinned repositories can then install the launcher without moving all of them at once: see [Upgrading a machine with many unpinned repositories](#upgrading-a-machine-with-many-unpinned-repositories).

The README of those versions described everything else (the cache, the environment variables, what happens offline, the machine default): see its ["Pinning a version" at v0.10.1](https://github.com/marckraw/chaperone-cli/blob/v0.10.1/README.md#pinning-a-version). Today's README describes npm.

## Upgrading to 0.10

1. **Install the launcher once:** `curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | CHAPERONE_VERSION=0.10.1 sh`. This is the last upgrade that changes what every repository runs: a repository that pins keeps its version from now on. Until a repository pins, it runs 0.10.1. **On a machine where repositories do not pin yet, especially if some run Chaperone in a git hook, do not run this line: follow [Upgrading a machine with many unpinned repositories](#upgrading-a-machine-with-many-unpinned-repositories) instead, which keeps them on the version they run today.**
2. **Pin each repository:** `chaperone pin` pins the version you installed; `chaperone pin 0.9.0` keeps the version a repository runs today, to upgrade it later on its own. Commit `.chaperone.json`.
3. **Install the pinned version in CI:** replace `CHAPERONE_VERSION: v0.9.0` (or a hard-coded download) with `curl -fsSL .../install.sh | CHAPERONE_VERSION=pinned sh`. The field is then the only place the version lives. (Outside CI, that is without `CI` set, `pinned` refuses a pin older than 0.10: such a version has no launcher, and as a workstation's `chaperone` it would run in every repository. Workstations keep the launcher.)
4. **Delete wrapper scripts,** once the pinned version demonstrably runs in their place (next section).

Upgrading a repository later is `chaperone pin <version>`: the launcher downloads the version, and the diff is one line that CI checks.

## Upgrading a machine with many unpinned repositories

Until a repository pins, it runs whatever `chaperone` the machine has installed. Replace an old `chaperone` (0.9 or earlier) with the launcher, and every repository that does not pin moves to the new version at once. That includes repositories that run Chaperone in a git hook, where a check that 0.8 made stricter can start refusing commits in a repository you are not even working on. A machine default (0.10.1 or later) prevents that: those repositories keep running the version they run today, the installed `chaperone` becomes the launcher, and each repository moves when it pins.

The order matters: **set the default first, then install the launcher.**

- Not with the old binary: it has no `default` command and answers `Unknown command: default`.
- Not after installing: until the default is set, every unpinned repository, and every hook in it, runs the new version.

So set it with the new binary, run from a temporary directory, while the old `chaperone` is still the one on your PATH:

1. Note the version the machine runs today, and where it is installed:

   ```sh
   chaperone --version     # chaperone v0.7.1
   command -v chaperone    # /Users/you/.local/bin/chaperone
   ```

2. Fetch the launcher into a temporary directory. The `chaperone` on your PATH does not change (the script notes that the directory is not in PATH: that is expected):

   ```sh
   tmp="$(mktemp -d)"
   curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | CHAPERONE_VERSION=0.10.1 CHAPERONE_INSTALL_DIR="$tmp" sh
   ```

3. Set the machine default to the version from step 1, with that launcher:

   ```sh
   "$tmp/chaperone" default 0.7.1
   ```

   It downloads 0.7.1, checks it against the release's `SHA256SUMS.txt` and caches it, and only then writes `"defaultVersion": "0.7.1"` to `~/.config/chaperone/config.json` (`$XDG_CONFIG_HOME/chaperone/config.json` when `XDG_CONFIG_HOME` is set), keeping anything else in the file. If the download or the check fails, nothing is written: fix the cause and run it again. Because the version is then cached, hooks keep working offline from the first run.

   Without the network at hand, write the file by hand instead. This never replaces an existing file; if there is one, add the field to it:

   ```sh
   dir="${XDG_CONFIG_HOME:-$HOME/.config}/chaperone"
   mkdir -p "$dir"
   [ -e "$dir/config.json" ] || printf '{\n  "defaultVersion": "0.7.1"\n}\n' > "$dir/config.json"
   ```

   The first run that needs 0.7.1 then downloads it, and fails (exit code 2, never another version) if it cannot. Running `chaperone default 0.7.1` later, online, downloads it ahead of time.

4. Before installing anything, check what the launcher would run. In a repository that does not pin a version:

   ```sh
   "$tmp/chaperone" default      # Machine default: Chaperone 0.7.1, in ~/.config/chaperone/config.json.
   "$tmp/chaperone" --version    # chaperone v0.7.1 (machine default in ~/.config/chaperone/config.json, launched by v0.10.1)
   ```

   For more certainty, compare a check. `chaperone check --format json > /tmp/old.json; echo $?` and `"$tmp/chaperone" check --format json > /tmp/new.json; echo $?` must exit with the same code, and `diff <(jq -S .results /tmp/old.json) <(jq -S .results /tmp/new.json)` must print nothing. If `--version` does not name the machine default, stop here: the old `chaperone` is still installed, and nothing has changed.

5. Install the launcher over the old binary, in the same directory, and clean up:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | CHAPERONE_VERSION=0.10.1 CHAPERONE_INSTALL_DIR="$(dirname "$(command -v chaperone)")" sh
   rm -rf "$tmp"
   ```

6. Check that `chaperone --version` in an unpinned repository prints the line from step 4, and in a pinned one, its pin. If it prints the old version alone, the old binary is still first on your PATH: the install script falls back to `~/.local/bin` when the directory is not writable.

From then on, repositories move one at a time:

- `chaperone pin 0.10.1` in a repository (then commit `.chaperone.json`) moves that one, and `chaperone pin 0.7.1` records the version it runs today.
- Once no unpinned repository needs the old version, `chaperone default 0.10.1` moves the rest. Or `chaperone default --clear` removes the default, and unpinned repositories run the installed `chaperone`.

0.7.1 and older still print their own "Update available" notice: they predate the switch the launcher uses to turn it off. Installing the latest `chaperone` does not move those repositories: the default and the pins do. A shell, hook or app that sets `CHAPERONE_DEFAULT_VERSION`, or another `XDG_CONFIG_HOME`, sees a different default; `chaperone default` shows the one in effect.

## Replacing a wrapper script

> **History (0.10).** This replaced a wrapper with the 0.10 launcher and `chaperone pin`, which no longer exist. To remove a wrapper today, follow step 6 of [Moving to the npm package](#moving-to-the-npm-package-chaperone-cli).

Some repositories already pinned Chaperone with a script. A typical `scripts/chaperone.mjs` is the model: a `VERSION` constant, a download of the release binary into `node_modules/.cache`, a check against `SHA256SUMS.txt`, and `pnpm chaperone` running `node scripts/chaperone.mjs check`. The launcher does all of that, so the script can go, but only after proving that `chaperone` runs the same version the script did. Replace the mechanism first, at the script's version, and upgrade afterwards, so each step can be checked on its own:

1. Read the version the script pins (for example `const VERSION = "0.8.0"`), and pin the same one: `chaperone pin 0.8.0`.
2. Prove the same version runs:
   - `node scripts/chaperone.mjs --version` and `chaperone --version` must name the same version (`chaperone v0.8.0`, and `chaperone v0.8.0 (pinned in .chaperone.json, launched by v0.10.1)`).
   - `node scripts/chaperone.mjs check --format json > /tmp/script.json; echo $?` and `chaperone check --format json > /tmp/pinned.json; echo $?` must exit with the same code and report the same results: `diff <(jq -S '.results' /tmp/script.json) <(jq -S '.results' /tmp/pinned.json)` prints nothing.
   (Versions before 0.10 report `unknown field "chaperoneVersion" is ignored` among the configuration warnings; that warning is the only expected difference, in `.diagnostics`.)
3. Point everything at `chaperone`: package.json scripts (`"chaperone": "chaperone check"`), git hooks and CI (`CHAPERONE_VERSION=pinned`). Then delete the script and its cache (`node_modules/.cache/chaperone`).
4. Now upgrade: `chaperone pin 0.10.1`, run `chaperone check`, and fix what newly fails (for 0.8 → 0.10, see [Coming from 0.8.x](#coming-from-08x-what-09-changed)).

## What might newly fail in 0.10

- **Nothing in the checks.** Existing rules report exactly what they reported on 0.9.
- A config with an invalid `chaperoneVersion`, a misspelled one (`chaperone_version`), or one in a preset fails with exit code 2. None of these could exist before 0.10, so only a pin you add can trigger them.
- A pin of a version before 0.10 runs that version, which warns `unknown field "chaperoneVersion" is ignored`. Warnings never change the exit code.
- `chaperone --version` adds a note in parentheses, and in a pinned repository its first version is the pinned one: `chaperone v0.9.0 (pinned in .chaperone.json, launched by v0.10.0)`. The output still starts with `chaperone v<version>`.
- `chaperone help` runs in the pinned version, so a repository pinned to 0.9 shows 0.9's help (without `pin` and `cache`, which work anyway).
- A repository that pins a version the machine has not cached yet needs the network on its first run. Offline, the run fails with exit code 2 instead of running another version.
- With a machine default (0.10.1), a repository that does not pin runs the default's version, with the same rules as a pin. An invalid default (a range, a misspelled field, a file that is not JSON) fails every run that would use it with exit code 2, saying where it came from. Without a default, nothing changes.

## Upgrade checklist for 0.10 (history)

> **History.** The checklist for moving to the 0.10 binary. For the npm move, see [Done when](#done-when).

1. Install the 0.10.1 launcher once (`CHAPERONE_VERSION=0.10.1` with the install script). On a machine with repositories that do not pin yet, set the machine default first ([Upgrading a machine with many unpinned repositories](#upgrading-a-machine-with-many-unpinned-repositories)). Repositories that pin keep their version from then on.
2. In each repository: replace a wrapper script, if there is one, at its own version first ([Replacing a wrapper script](#replacing-a-wrapper-script)); then `chaperone pin 0.10.1` and commit `.chaperone.json`.
3. In CI, install with `CHAPERONE_VERSION=pinned`, and remove the version from every other place (CI variables, scripts).
4. Run `chaperone check --format json > /tmp/chaperone.json; echo $?`.
5. Coming from 0.7.x and exit code 2: fix every listed configuration error (see [Coming from 0.7.x](#coming-from-07x-what-08-changed)), then rerun.
6. Read the configuration warnings and the "matched no files" rules and skipped tools; fix them, or accept them knowingly.
7. Fix new violations in the code (symbol-reference after 0.9; regex `^`/`$`, aliased imports, component counts and symbol references after 0.8).
8. Replace scripts that are now config, with parity proven first ([Moving checks into Chaperone](#moving-checks-into-chaperone)).

## Prompt for AI agents moving to 0.10 (history)

> **History. Don't paste this today:** it pins 0.10.1 and installs binaries. An agent moving a repository to npm follows [Moving to the npm package](#moving-to-the-npm-package-chaperone-cli) and its [Done when](#done-when) list.

The prompt, as it was:

```text
This repository uses Chaperone, a CLI that checks repo conventions from .chaperone.json.
Pin it to 0.10.1 in .chaperone.json, make `chaperone check` pass honestly, and then move
checks that this repository runs as scripts into Chaperone's built-in rules. Work in
this order.

Never: delete a rule, lower a severity, widen an exclude, raise a threshold or add an
allowlist entry just to make the check pass; delete a script before proving that what
replaces it does the same; edit generated files to silence a rule; or skip hooks
(--no-verify).

1. Make sure the installed chaperone is a launcher (0.10.0 or later), without changing
   what the other repositories on this machine run.
   - Run `chaperone --version`. The launcher's version is the "launched by" one when the
     line has one, otherwise the first one. If it is 0.10.0 or later, go to step 2.
   - If chaperone is missing, install 0.10.1 (the script verifies the checksum):
     `curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | CHAPERONE_VERSION=0.10.1 sh`
   - If it is older than 0.10.0 (for example `chaperone v0.7.1`), it is one binary that
     every repository on this machine shares, and the ones that do not pin a version
     (some run it in git hooks) would all move to 0.10.1 the moment you replace it.
     Keep them where they are: set a machine default to that old version first, then
     install, as MIGRATION.md's "Upgrading a machine with many unpinned repositories"
     says. With 0.7.1 as the old version:
       tmp="$(mktemp -d)"
       curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | CHAPERONE_VERSION=0.10.1 CHAPERONE_INSTALL_DIR="$tmp" sh
       "$tmp/chaperone" default 0.7.1
       "$tmp/chaperone" default
     The last line must print `Machine default: Chaperone 0.7.1, ...`. If it does not,
     or `default 0.7.1` failed, stop and report it: do not replace the old binary.
     Otherwise install over the old binary, in its own directory, and clean up:
       curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | CHAPERONE_VERSION=0.10.1 CHAPERONE_INSTALL_DIR="$(dirname "$(command -v chaperone)")" sh
       rm -rf "$tmp"
   Mention what you installed, and any machine default you set, in your summary.

2. Find every place this repository decides which Chaperone runs:
   `grep -rn -i chaperone .github package.json scripts .husky lefthook.yml 2>/dev/null`.
   Look for a version in CI (`CHAPERONE_VERSION: v0.8.0`, a download URL with a tag),
   and for a wrapper script: a script that downloads a fixed Chaperone version and runs
   it (for example scripts/chaperone.mjs with `const VERSION = "0.8.0"`). Note each
   version you find.

3. If there is a wrapper script, replace it at its own version first, and prove it:
   - Pin the wrapper's version: `chaperone pin <its version>` (for example 0.8.0).
   - `chaperone --version` must name that version first
     (`chaperone v0.8.0 (pinned in .chaperone.json, launched by v0.10.1)`), as the wrapper
     does (`node scripts/chaperone.mjs --version`).
   - Run both on the current tree:
     `node scripts/chaperone.mjs check --format json > /tmp/wrapper.json; echo "exit=$?"`
     `chaperone check --format json > /tmp/pinned.json; echo "exit=$?"`
     The exit codes must match, and this must print nothing:
     `diff <(jq -S .results /tmp/wrapper.json) <(jq -S .results /tmp/pinned.json)`
     (Versions before 0.10 warn `unknown field "chaperoneVersion" is ignored`: that is
     the one expected difference, in .diagnostics.)
   - Only then point package.json scripts, git hooks and CI at `chaperone` (for example
     `"chaperone": "chaperone check"`), and delete the wrapper script and the cache it
     kept (such as node_modules/.cache/chaperone). Commit this step on its own.
   If the versions or the results differ, stop and report it: do not delete the wrapper.

4. Pin 0.10.1: `chaperone pin 0.10.1`. `chaperone --version` must start with
   `chaperone v0.10.1 (pinned in .chaperone.json`. Then make CI install exactly the
   pinned version, replacing any other install step:
   `curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | CHAPERONE_VERSION=pinned sh`
   Remove every other place that names a Chaperone version (CI variables, scripts):
   "chaperoneVersion" in .chaperone.json is now the only one. Do not run that install line
   on this machine: it is for CI, and outside CI it refuses pins older than 0.10.

5. Fix whatever newly fails, honestly.
   - Run `chaperone check --format json > /tmp/chaperone.json; echo "exit=$?"`.
     Exit 2 = the configuration is invalid (or the pinned version could not be
     installed) and nothing was checked; 1 = violations; 0 = passed.
   - Exit 2 (usually coming from 0.7.x): read `.diagnostics` and fix every error in
     .chaperone.json and in any local preset it extends. Removed rule types
     (`relationship`, `file-naming`, `file-structure`, `file-suffix-content`) become
     `file-pairing` (files, pair: { from, to }, mustExist) or `file-contract`
     (requiredPatterns, forbiddenPatterns, assertions), keeping the same id and intent.
     `severity` must be "error" or "warning". Add the missing fields the errors name.
     An override of a preset rule replaces the whole rule.
   - Fix the warnings: unknown fields (follow the "did you mean" hint), `"forbidden"`
     (use "mustMatch"), regex patterns that can match an empty string.
   - Read `.gaps`, `.rules[] | select(.status == "no-files")` and
     `.runners[] | select(.status != "passed")`: fix globs that match nothing; explain
     any tool that is skipped on purpose.
   - Fix the violations in the code (`chaperone check --format ai`). After 0.9, a
     symbol-reference rule may report an export that a test only names in a comment:
     reference it for real (call it). After 0.8, regex rules match ^ and $ per line
     (add "flags": "" where ^ meant the start of the file), excludes follow
     .gitignore rules, and import rules resolve tsconfig aliases: fix the imports,
     do not weaken the layers. If a rule truly cannot pass yet, set it to "warning"
     and say so in your summary.
   - Scripts or CI steps that treated exit code 1 as "chaperone failed to run" must
     treat any non-zero code as failure (2 = configuration or usage error).

6. Search for checks that are now config. Look in scripts/ (and tools/, bin/), in CI
   workflows, in package.json scripts, in git hooks, and in .chaperone.json `command`
   rules. Candidates:
   - copied code: `.jscpd.json`, a jscpd dependency, a guard around it;
   - repeated class strings, or any "the third copy of a string fails" script;
   - doc comments broken by merges: a script looking for `*` lines outside comments,
     or a `/*` inside a comment;
   - duplicate migration or sequence numbers: a script that checks a folder of
     numbered files.
   For each, read the script and write down exactly what it checks, its files, its
   limits and its allowlist.

7. Replace each with a built-in rule, and prove parity before deleting the script:
   - copied code -> `duplicate-code` (files, exclude, minTokens, minLines, allow);
   - repeated strings -> `repeated-literal` (files, literalPattern, minTokens,
     contextPattern, contextFiles, ignoreOrder, maxOccurrences, allow);
   - broken comments -> `comment-integrity` (files);
   - duplicate numbers -> `unique-capture` (files, capture: { pattern, group, source }).
   Read their documentation in Chaperone's README (Custom Rule Types) and MIGRATION.md.
   Run the script and the rule on the current tree: they must report the same files,
   lines and groups, or you must explain each difference from the documentation.
   Then break a scratch copy of the tree on purpose (paste a block of code into a
   second file, add a third copy of a string, delete a doc comment's opener, give two
   files the same number) and run both again: both must report each break. Throw the
   scratch copy away. If the rule covers only part of the script (a migrations script
   that also checks a journal), replace only that part and keep the rest.
   Delete the script, its `command` rule and any dependency only it used, only after
   parity holds.

8. Every exception needs a reason. Carry the script's allowlist over to the rule's
   `allow`, entry by entry, each with a "reason" that says why the copy is kept. Do not
   add entries for things the script did not allow. An entry the rule reports as no
   longer needed is stale: remove it.

9. If this repository has canaries (fixtures that break each check on purpose, so a
   check that stops firing is noticed), add one per new rule, following how the
   existing canaries are written, and make sure each one fires.

10. Finish with `chaperone check` exiting 0, and summarise: the launcher you installed
   and the machine default you set (if any), the pin (from which version to which),
   each place that named a version
   and what replaced it, the wrapper script you replaced with the parity evidence
   (both versions, both exit codes, the results diff), what newly failed and how you
   fixed it, each script you replaced with a rule (with the parity evidence: what both
   reported, on the tree and on the break), each script you kept or kept in part and
   why, any allow entries and their reasons, and anything still reported as skipped or
   "matched no files".
```
