# Chaperone

**Don't let your AI ship unsupervised.**

Chaperone is a deterministic CLI that enforces project-specific rules that TypeScript and ESLint don't cover — things like file structure, naming conventions, required exports, file pairing, allowed patterns, architectural boundaries and repo "invariants".

It's one more layer of checks **alongside** the ones you have (types, lint, format, tests): it doesn't replace them, and it doesn't run them. Initialize once, define your rules in a config file, and run it locally, in CI, or from your AI coding agent.

## Why Chaperone?

In AI-assisted workflows, code gets generated fast — but it doesn't always follow your project's conventions. Chaperone acts as your repo's "adult supervision", verifying changes comply with your rules before they're committed or merged.

**TypeScript** catches type errors. **ESLint** catches style issues. **Chaperone** catches everything else:

- 📁 Directory structure requirements and retired locations
- 📛 File and export naming conventions
- 🔗 File pairing rules (e.g., every `.pure.ts` needs a `.pure.test.ts`)
- 🧱 Architectural layer boundaries and public APIs (aliases like `@/…` included)
- 🚫 Forbidden patterns and imports
- ✅ Custom repo invariants

Chaperone is built to be trusted: an invalid configuration fails loudly (exit code 2) instead of being ignored, a rule that crashes is reported as an error instead of a pass, and a report never says a bare `PASSED` when something was skipped.

## Installation

Chaperone is the npm package `chaperone-cli`; the command it installs is `chaperone`. It needs Node 24 or later.

```bash
npm i -D chaperone-cli        # or: pnpm add -D chaperone-cli · yarn add -D chaperone-cli
npx --no -- chaperone check
```

As a devDependency, the version belongs to the project: the lockfile pins it, every clone and CI job runs the same one, and an upgrade is a one-line change (`npm i -D chaperone-cli@latest`). The commands in this README are written as `chaperone`; in a project, run them with `npx --no -- chaperone …` (or from a `package.json` script). `--no` runs the project's own install and never downloads: without it, a missing install makes npx look for `chaperone`, an unrelated npm package. `--` passes everything after it to Chaperone (npx would take `--version` or `--help` as its own). For a one-off run outside a project, name the package: `npx chaperone-cli check`. In `package.json` scripts and git hooks, call `./node_modules/.bin/chaperone` instead: when the install is missing, npx and a bare `chaperone` fall back to a `chaperone` installed on the machine, often an old binary, while the path fails (see [Which chaperone runs](MIGRATION.md#which-chaperone-runs)).

The package also has a programmatic API (`import { check } from "chaperone-cli"`). Its type definitions use Node's own modules (`node:…`), so a TypeScript project that imports it needs `@types/node`.

To have `chaperone` on the `PATH` everywhere on the machine instead:

```bash
npm i -g chaperone-cli
```

### Verify Installation

```bash
npx --no -- chaperone --version
```

### From Source

```bash
git clone https://github.com/marckraw/chaperone-cli.git
cd chaperone-cli
npm install                    # Node 24 or later

node src/cli.ts --help         # Run the TypeScript source directly
npm run build                  # Or compile to dist/, as the package ships it
node dist/cli.js --help
```

### Older versions (binaries)

Up to 0.12, Chaperone shipped as self-contained executables on [GitHub Releases](https://github.com/marckraw/chaperone-cli/releases). Those releases stay, and `scripts/install.sh` still installs them (`curl -fsSL https://raw.githubusercontent.com/marckraw/chaperone-cli/master/scripts/install.sh | sh`, with `CHAPERONE_VERSION=0.11.0` for a given version), but newer versions are on npm only. To move a repository from the binary to the package, see [Moving to the npm package](MIGRATION.md#moving-to-the-npm-package-chaperone-cli).

## Quick Start

```bash
# Add Chaperone to your project
npm i -D chaperone-cli

# Initialize Chaperone in your project
npx --no -- chaperone init

# Check your codebase against the rules
npx --no -- chaperone check
```

`init` looks at your project and suggests the [presets](#presets) that fit, each with a reason and what it would say today:

```text
Presets that fit this project:
  chaperone/cli: A command-line tool: only the files you name print, exit or read the environment, and the command is built
    Why: package.json has a "bin", and src/cli.ts runs it
    Today: finds nothing
? Use chaperone/cli [Y/n]:
```

It adds only what you say yes to. `init --yes` takes them all, for scripts. Settings are filled in from how the project is today: the files that print now are the ones that may, and the list is yours to shorten. A rule your linter config already switches on by name is left out. It reads the `package.json` in the folder it runs in, so in a monorepo run it in a package.

It also detects the tools it has (TypeScript, ESLint, typescript-eslint, Prettier, Biome, oxlint, oxfmt and the package manager), and creates a `.chaperone.json` config file with both. It looks for each tool's config file, or its package in `package.json`, and runs none of them.

`chaperone check` runs the rules in that file and nothing else, so run it next to your other checks, for example in `package.json`:

```json
"scripts": {
  "check": "tsc --noEmit && eslint . && chaperone check"
}
```

## Versions

Install the version your project uses as a dev dependency and commit `package.json` and the lockfile
(and the workspace catalog, such as `pnpm-workspace.yaml`, when that is where the version is set):

```bash
npm i -D chaperone-cli@<version>
```

A global `chaperone` looks for a local `node_modules/chaperone-cli`, starting in the working
directory (`--cwd` if provided) and walking up. If it finds a different version, it runs
that installation with the original arguments. Use
`chaperone --version` to see which version runs.

### Existing `chaperoneVersion` pins

- A matching pin in `.chaperone.json` allows the command to run and prints a note to remove the field:
  the version comes from the chaperone-cli devDependency (package.json or your workspace catalog).
- A different pin exits with code `2` before checks run. Install the requested version with
  `npm i -D chaperone-cli@<version>`, then remove the field. A pin older than 0.13 names a binary
  that npm never had: remove the field (see [Moving to the npm package](MIGRATION.md#moving-to-the-npm-package-chaperone-cli)).
  For `check --format json`, the error is `pinned-version-unavailable`.
- An invalid pin is a configuration error. Set `CHAPERONE_IGNORE_PIN=1` to run the invoked
  Chaperone directly, bypassing both the repository's local npm install and any valid legacy pin.

Use `npm i -g chaperone-cli@<version>` to choose the version used globally. The old machine
default settings and the `pin`, `default`, and `cache` commands are retired.

### In CI

Run `npm ci` and then `npx --no -- chaperone check` to use the version in the lockfile.

## Usage

```bash
chaperone init                 # Create .chaperone.json (interactive)
chaperone init --yes           # Non-interactive: every preset that fits, and the defaults
chaperone init --dry-run       # Preview the config without writing it

chaperone check                # Check the codebase
chaperone check --format ai    # Markdown report for AI agents
chaperone check --format json  # Machine-readable report
chaperone check --since origin/master   # Custom rules only look at changed files
chaperone baseline             # Record legacy violations, so check fails only on new ones

chaperone help
chaperone version              # The version that runs here
```

### `check` options

| Option | Description |
|--------|-------------|
| `--config, -c <path>` | Config file path (default: `.chaperone.json`) |
| `--cwd <path>` | Working directory (default: current directory) |
| `--format, -f <type>` | `text` (default), `json` or `ai` |
| `--quiet, -q` | List only errors, in every format (counts still include warnings) |
| `--no-warnings` | Drop warnings entirely |
| `--copy` | Copy the remaining problems to the clipboard (ai format) |
| `--no-progress` | Disable the progress spinner |
| `--debug` | Print rule execution details (to stderr). The rules then run one by one, on one thread, so the last line names the one that is slow or stuck |
| `--no-baseline` | Ignore `.chaperone-baseline.json` and report every violation (see [Baselines](#baselines)) |
| `--no-cache` | Look at every file, not only at those that changed since the last check (see [Checking again](#checking-again)) |
| `--since <git-ref>` | Custom rules only check files changed since the merge base of `<git-ref>` and `HEAD`, plus uncommitted and untracked files. Layer membership, module discovery and symbol targets still use every file, as do `unique-capture`, `repeated-literal` and `duplicate-code`, which count and compare every file but report only what involves a changed one; `registered-in-map` always checks all schemas, since a map edit can remove registrations for unchanged files; `package-json` and `command` rules always run. The report says the run was limited. |

Unknown options, missing option values and unknown `--format` values are usage errors (exit code 2).

### Exit codes

| Code | Meaning |
|------|---------|
| `0` | The check passed (warnings do not fail it) |
| `1` | The check ran and found at least one error |
| `2` | Chaperone could not do its job: invalid configuration, an invalid `.chaperone-baseline.json`, usage error (unknown option, bad value, unknown command, bad `--since` ref), a legacy version pin that differs from the running version, or internal error. Nothing is reported as passed. |

### Output and environment

- Results go to **stdout**; progress, debug output and notices go to **stderr**.
- `--format json` and `--format ai` never contain ANSI escape codes; `json` output is always a single JSON document (also for configuration errors), so `chaperone check --format json | jq` works.
- Text output is coloured only on an interactive terminal. `NO_COLOR` disables colours, `FORCE_COLOR=1` forces them.
- A project of 1,000 files or more is checked on two or three threads. The report is the same as on one, in the same order.
- The progress spinner only appears for text output on an interactive terminal.
- Chaperone asks the npm registry for a newer `chaperone-cli` once a day, and says how to upgrade (`npm i -D chaperone-cli@latest`, or `npm i -g chaperone-cli@latest` for a global install). Set `CHAPERONE_NO_UPDATE_CHECK=1` to switch this off (it is also off when `CI` is set).

### Checking again

A check remembers what it found, and the next one looks only at the files that changed since. The report is the same as without it.

- **Where.** In `node_modules/.cache/chaperone`, in the nearest `node_modules` up to the root of the repository. Without one, nothing is remembered. Deleting it is always fine.
- **When a file counts as changed.** When its size, its times or its number on the disk are different, as in git: it isn't read to find out. A rule whose config changed looks at every file again, and another version of Chaperone or Node remembers nothing of the last one.
- **What always runs.** `command`, `package-json`, `layers`, `registered-in-map`, `reserved-names` and `no-repeats` of names, as they need more than one file at a time. `layers` does remember which imports a file has.
- **When it is off.** On CI (when `CI` is set), with `--debug`, with `--no-cache`, and for `chaperone baseline`. With `--since` it is used, but not written.

## Baselines

A project that adopts Chaperone, or a new rule, usually already breaks it in places. A baseline records those violations so the check fails only on new ones: legacy code may stay as it is, anything new still fails, and the baseline can only shrink.

```bash
chaperone baseline                 # Write .chaperone-baseline.json; commit it
chaperone check                    # Fails only on violations that are not in it
chaperone baseline                 # Later: removes the entries that no longer occur
chaperone baseline --allow-growth  # Adds new violations too, on purpose, and lists them
```

- **What is recorded.** One entry per violation: the rule id, the file and a fingerprint. The fingerprint is a hash of the offending text (the regex match and the source line the result points at) and the message, with whitespace collapsed and line references (`line 12`, `lines 3-10`, `src/a.ts:4`) left out. A [command rule with `"output": "results"`](#command) lists its violations one by one, and each is recorded like a native rule's. A result's own `fingerprint` replaces the hash. Line numbers are not part of it, so a violation that moves stays baselined. Edit the offending line and it is new: replacing a baselined `console.log(a)` with `console.log(secretToken)` fails. Identical violations in one file share an entry with a `count`: one more than recorded is new. Each entry also keeps the message, so the file reads well in review. Creating a baseline prints every entry it records.
- **Counts are part of the message.** "has 312 lines" turning into "has 340 lines", or "4 components" into "6", is a new violation. So is a count that got better but still breaks the rule: run `chaperone baseline --allow-growth` to record the new count, and the diff shows the old entry replaced. Strict on purpose: a legacy violation that gets worse must not pass silently.
- **A custom `message` does not hide the count.** For the rules whose own message has a count (`files` with `maxLines`, and `react-component-count`), the fingerprint is computed from that message, with the count, even when the rule has its own `message`. `check` still shows the custom message, and the entry keeps both: `"Split this file (File exceeds maximum of 300 lines (has 312))"`. Rewording the custom message does not change the fingerprint. The rules that add what they found to a custom message (`no-repeats`, `comment-integrity`) keep the count in it already.
- **Baselines from Chaperone 0.14.2 or older.** There, an entry for one of those rules with a custom message recorded the message without the count, so it covered the violation at any size. Such an entry still matches, so an unchanged file does not start failing after an upgrade, but it is reported as not recording its count (`baseline.unsized` in JSON), with the advice to run `chaperone baseline`. That replaces it with an entry that records today's count: it narrows the baseline, so it needs no `--allow-growth`, and it lists each entry it rewrote. From then on, a file that gets worse fails. Chaperone 0.14.2 and older do not recognise the entries it writes, so upgrade it wherever the check runs (CI, hooks) before committing them.
- **`check` with a baseline.** When `.chaperone-baseline.json` exists in the project root, only the violations it does not cover count: they are the results, the error and warning counts, and the exit code. Every format reports the rest apart. Text and ai output give a "Baselined" count and a count per rule, never the list, so an agent works on what it introduced. `--format json` puts them under `baseline.baselined` (counts and the full `results`), and keeps `results` and `summary` to the new ones. `--no-baseline` shows everything.
- **Stale entries.** An entry that no longer occurs is reported as stale (`baseline.stale` in JSON). It never fails the check. Run `chaperone baseline` to remove it.
- **It only shrinks.** `chaperone baseline` with a baseline already there removes stale entries and adds nothing. New violations are listed instead, and it exits 1 when one of them is an error. `--allow-growth` adds them and prints every entry it added, so the growth shows up in review as well as in the diff. Deleting the file does not get around this: when it is missing from the working tree but committed, `chaperone baseline` starts from the version at `HEAD`.
- **What is not checked is not removed.** An entry in a file that could not be read, or in a file outside `--since`, is kept and reported as not verified, not as stale.
- **Baselines from before 0.15.0** can hold TypeScript, ESLint and Prettier entries, which Chaperone no longer runs. They are stale: `check` counts them, and `chaperone baseline` removes them.
- **A rule that cannot check is not a violation.** An invalid pattern, a crash, a `package.json` that does not parse, a command that cannot run: these are rule-level errors. They fail `check` like any error, but they are never baselined, and while one is reported, that rule's entries are not verified rather than stale. `chaperone baseline` exits 2 and writes nothing until it is fixed, so a broken rule can neither drop its entries nor record its own error.

**When to use one:** an existing codebase, or a new rule or stricter preset rolled out over code written before it; an agent's Stop hook that must hold the session to its own changes without blocking it over everything that came before.

**When not to:** a new project, or a rule you can fix everywhere today. Fix those instead. Don't use a baseline to quiet a rule you disagree with (change the rule), or to get a failing branch through: `--allow-growth` is for deliberate decisions, and the reviewer sees each one in the diff of `.chaperone-baseline.json`.

## Configuration

`.chaperone.json`:

```json
{
  "version": "1.0.0",
  "extends": ["chaperone/pure-functions", "./tools/chaperone/team-preset.json"],
  "include": ["src/**/*"],
  "exclude": ["generated", "src/legacy/**"],
  "rules": {
    "custom": []
  }
}
```

| Field | Description |
|-------|-------------|
| `chaperoneVersion` | Legacy `.chaperone.json` version pin. See [Versions](#versions). |
| `version` | Config format version (`"1.0.0"`). |
| `extends` | Presets to build on, in order: `"chaperone/<name>"` for built-in presets, `"./path.json"` / `"../path.json"` for local files (a local preset's own `extends` resolve relative to that preset's file). |
| `include` | Globs used for the "Files checked" count. Rules use their own `files` globs. |
| `exclude` | Extra exclude patterns, **added to** the defaults (see below). Excluded directories are never read. |
| `rules.typescript` / `rules.eslint` / `rules.prettier` | Not read since 0.15.0. Accepted so old configs load, with a warning unless `"enabled": false`. |
| `rules.custom` | Custom rules (see [Custom rule types](#custom-rule-types)). |
| `integrations.useTypescriptPaths` | Resolve tsconfig `paths`/`baseUrl` aliases in import rules (default `true`). `respectEslintIgnore` and `respectPrettierIgnore` are accepted for compatibility but have no effect; `chaperone init` no longer writes them. |
| `aiInstructions` | Accepted for compatibility and not read: `chaperone analyze`, which read it, was removed in 0.14. |
| `project` | Informational tool detection written by `chaperone init`. |

### Excludes

Exclude patterns (global `exclude` and each rule's `exclude`) follow `.gitignore` conventions:

- `node_modules` and `.git` (at any depth) plus `/dist` and `/build` (at the project root) are **always** excluded. Your `exclude` list, and those of your presets, are added to these.
- A pattern without a slash matches a file or directory name at any depth: `dist` matches `dist/` and `packages/x/dist/`, but not `distribution/`.
- A pattern with a slash, or a leading `/`, is anchored to the project root: `src/generated`, `/build`.
- Excluding a directory excludes everything below it; `src/generated`, `src/generated/` and `src/generated/**` are equivalent.
- For each file or directory the last matching pattern wins, so `!pattern` re-includes something an earlier pattern (including a default) excluded, e.g. `"exclude": ["build", "!src/build"]`. As in `.gitignore`, nothing below an excluded directory can be re-included: re-include the directory itself.
- Directories and files that cannot be read (for example because of permissions) are listed in the report as not checked, and `check --cwd` with a missing directory exits 2.

### Globs

Globs (`files`, `allowedIn`, layer `files`, ...) are matched against paths relative to the project root:

- `*` matches within one path segment (dotfiles included), `**` matches any number of directories, `src/**` matches everything below `src`.
- Braces work everywhere: `src/**/*.{ts,tsx}`, `**/*.test.{ts,tsx}`, even nested `{a,{b,c}}`.
- `+`, `(` and `)` are literal (`src/routes/+page.svelte`, `src/app/(marketing)/**`). `[abc]` is a character class; a literal path such as `src/app/[id]/page.tsx` also matches itself, and brackets can be escaped with a backslash (written `"src/app/\\[id\\]/**"` in JSON).

### Validation

Every config source — your file, local presets and built-in presets — is validated when it loads, and every problem is reported at once.

**Errors** stop the run with exit code 2 and nothing is checked:

- unknown rule types (with a suggestion, e.g. `unknown rule type "only-inn" (did you mean "only-in"?)`);
- removed rule types, with what to use instead (see [Removed rule types](#removed-rule-types));
- invalid severities (`"severity" must be one of "error", "warning" (got "eror") (did you mean "error"?)`);
- missing or mistyped fields, named with the rule id (`.chaperone.json › rules.custom[3].files (rule "no-console"): missing required field "files"`);
- invalid regular expressions (compiled with the rule's flags) and invalid globs (unbalanced braces or brackets);
- rules that define nothing to check, and layers that may use a layer that doesn't exist;
- unknown built-in presets, missing preset files and circular `extends`;
- a `chaperoneVersion` that is not an exact version (with a suggestion), a misspelled `chaperoneVersion` field, and a `chaperoneVersion` in a preset.

**Warnings** are shown with the results and never change the exit code:

- unknown fields, with "did you mean" suggestions (`unknown field "reportonce" is ignored (did you mean "reportOnce"?)`);
- regex patterns that can match an empty string (e.g. a trailing `|`);
- duplicate rule ids in one file, and `disabled` entries that do not switch anything off.

### Removed rule types

A config that uses one of these fails with exit code 2:

| Removed type | Use instead |
|--------------|-------------|
| `regex` (0.16) | [`only-in`](#only-in): rename `pattern` to `code`. With `mustMatch: true`, [`files`](#files) with the pattern in `has` |
| `file-pairing` (0.16) | [`files`](#files): `pair` becomes `needs`, usually as short as `"*.test.ts"` |
| `file-contract` (0.16) | [`files`](#files): `requiredPatterns` becomes `has`, and `assertions.maxLines` becomes `maxLines`. What a file must not have goes in [`only-in`](#only-in) |
| `retired-path` (0.16) | [`files`](#files): each path goes in `gone`, with what to do instead |
| `forbidden-import` (0.16) | [`only-in`](#only-in): `source` becomes `import`, a `checkPatterns` entry's `pattern` becomes `code`, and each `allowedIn` with its message is a rule of its own |
| `import-boundary` (0.16) | [`layers`](#layers): rename `allowImportsFrom` to `mayUse` |
| `public-api` (0.16) | [`layers`](#layers): `modules` goes in a layer, and `barrelFile` is its `entry` |
| `package-fields` (0.16) | [`package-json`](#package-json): one map, `fields`, instead of three lists |
| `duplicate-code` (0.16) | [`no-repeats`](#no-repeats) with `"of": "code"`: the options are the same |
| `repeated-literal` (0.16) | [`no-repeats`](#no-repeats) with `"of": "strings"` |
| `unique-capture` (0.16) | [`no-repeats`](#no-repeats) with `"of": "names"`: `capture` becomes `key` |
| `relationship` | [`files`](#files): `needs` for companion files, `has` and `maxLines` for content. [`only-in`](#only-in) for what a file must not hold |
| `file-naming` | [`files`](#files): rename `pattern` to `files`, and say what must be next to it in `needs` |
| `file-suffix-content` | [`files`](#files): put the suffix in `files` (`"src/**/*.presentational.tsx"`) and the patterns in `has` |
| `file-structure` | [`files`](#files): `needs` for required companions, `gone` for unwanted locations. Or a `command` rule |

See [MIGRATION.md](./MIGRATION.md) for before/after examples.

## Custom Rule Types

Six types cover most rules. Start with what you want to say:

| You want to say | Type |
|---|---|
| This code, or this import, only belongs here | [`only-in`](#only-in) |
| These parts may use those parts | [`layers`](#layers) |
| This file needs that one, must have this in it, or can't be here | [`files`](#files) |
| This must not be there twice | [`no-repeats`](#no-repeats) |
| `package.json` must say this | [`package-json`](#package-json) |
| Run my own check | [`command`](#command) |

The others are for one special case each: [`component-location`](#component-location), [`react-component-count`](#react-component-count), [`symbol-reference`](#symbol-reference), [`directive-export-pattern`](#directive-export-pattern), [`reserved-names`](#reserved-names), [`registered-in-map`](#registered-in-map) and [`comment-integrity`](#comment-integrity).

Custom rules live in `rules.custom`. Every rule has these common fields:

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `string` | Yes | One of the 13 types below. |
| `id` | `string` | Yes | Unique identifier. A rule with the same id as a preset rule replaces it. |
| `severity` | `"error" \| "warning"` | Yes | Errors make `check` exit with 1; warnings are only reported. |
| `exclude` | `string[]` | No | Extra exclude patterns for this rule (same semantics as the global `exclude`). |
| `disabled` | `boolean` | No | `true` switches the rule off (also rules inherited from presets). A disabled entry only needs `id`. |
| `message` | `string` | No* | Custom violation message (*required for `only-in`). For `comment-integrity`, `no-repeats` and `package-json`, the finding follows in parentheses. |
| `examples` | `object` | No | Code the rule must flag and code it must let pass. See [Examples](#examples). |
| `source`, `originalText` | `string` | No | Where a rule came from. Not read; `chaperone analyze` wrote them before 0.14. |

A rule whose file globs match no files at all is reported as **"matched no files, so it checked nothing"** in every output format, and the status line says `PASSED, but not everything was checked`. That usually means a typo in the glob.

### Examples

A rule that catches nothing looks just like code without mistakes. Examples tell them apart:

```json
{
  "type": "only-in",
  "id": "no-console",
  "severity": "error",
  "files": "src/**/*.ts",
  "code": "\\bconsole\\.",
  "allowedIn": ["src/cli.ts"],
  "message": "Return the text and let src/cli.ts print it",
  "examples": {
    "bad": [{ "file": "src/query.ts", "code": "console.log(name);" }],
    "good": [
      { "file": "src/query.ts", "code": "return name;" },
      { "file": "src/cli.ts", "code": "console.log(name);" }
    ]
  }
}
```

- **They prove the rule.** Every `check` tries the rule on them. A `bad` example it misses, or a `good` one it flags, is an error in the rule, and the check fails. A baseline can't cover it.
- **They teach.** A violation is shown with the rule's first `bad` and first `good` example, so put the clearest ones first.
- `file` is where the code would be, so an example also proves the rule's globs. The config's own `exclude` doesn't apply.
- An example is a small project of its own. When the rule needs more than one file, add the others in `with`, by path: `{ "file": "src/tax.pure.ts", "code": "…", "with": { "src/tax.pure.test.ts": "" } }`. For `package-json`, `file` is `package.json`.
- `bad` needs at least one example, and `good` is optional. The report says how many rules have none.
- `command`, `reserved-names` and `registered-in-map` rules can't have examples: they run a program, or read installed packages or a whole TypeScript project.
- A rule that reads `.json` files also reads the examples in `.chaperone.json`: exclude that file from it.

### `only-in`

This code, this import, or comments, belong in these files and nowhere else.

```json
{
  "type": "only-in",
  "id": "network-only-in-github",
  "severity": "error",
  "files": "src/**/*.ts",
  "code": "\\bfetch\\s*\\(",
  "allowedIn": ["src/github.ts"],
  "message": "Use createGitHub: it waits for rate limits and times out"
}
```

For an import, name the module. To forbid something everywhere, leave out `allowedIn`:

```json
{
  "type": "only-in",
  "id": "no-moment",
  "severity": "error",
  "files": "src/**/*.{ts,tsx}",
  "import": "moment",
  "message": "Use date-fns"
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `files` | Yes | Glob for the files to look in. |
| `code` | One of the four | A JavaScript regular expression, or a list of them. |
| `import` | One of the four | A module, or a list of them. See below. |
| `types` | One of the four | The name of a type, or a list of them: `"any"`, `"React.FC"`. See below. |
| `comments` | One of the four | `true`: every comment. See below. |
| `allowedComments` | No | Regexes for comments that are fine anywhere. |
| `message` | Yes | What to do instead. |
| `allowedIn` | No | Globs for the files it belongs in. Default: none. |
| `includeTypeImports` | No | `true` counts type-only imports too (`import type`, `export type { X } from`, `import { type X }` when every specifier is a type, `typeof import("x")`). Default `false`. |
| `in` | No | `"code"` (default): matches of `code` in comments don't count. `"file"`: they do. See below. |
| `flags` | No | RegExp flags for `code`. **Default `"m"`**, so `^` and `$` match at every line start and end. Setting `flags` replaces the default: `""` makes `^`/`$` match only the start/end of the file, `"im"` adds case-insensitive matching. `g` is always added; supported: `d`, `i`, `m`, `s`, `u`, `v`. |
| `reportOnce` | No | Report only the first place in each file. |

Every place is reported, in the order of the file, with the matched text and the lines around it. A pattern that can match an empty string, such as `TODO|`, would match everywhere: validation warns about it and its zero-length matches are ignored, so only real `TODO`s are reported. Lookaheads such as `(?=console\.log)` work normally.

**How `import` matches:**

- A name is that module and everything under it: `"lodash"` covers `lodash/fp`, but not `lodash-es`. `*` is any text: `"@tauri-apps/*"`.
- A Node module is the same with and without `node:`, so `"node:child_process"` also covers `child_process`.
- Between slashes it's a regex on the import as written: `"/\\.api(\\.ts)?$/"`.
- Relative imports are compared as written, not resolved: use [`layers`](#layers) for which folder may import which.
- Static imports, side-effect imports (`import "x"`), re-exports, dynamic `import("x")` and `require("x")` all count. Imports in comments and strings don't.

**How `types` matches:**

```json
{
  "type": "only-in",
  "id": "no-function-type",
  "severity": "error",
  "files": "src/**/*.ts",
  "types": ["any", "Function"],
  "message": "Say what it takes and returns"
}
```

- Everywhere a type is written: `(a: any)`, `b as any`, `any[]`, `Record<string, any>`, `<T extends any>`. TypeScript's own parser decides, so the word in a text, a comment, a name or `Promise.any()` isn't a match.
- A name is written as in the code, with its dots: `"React.FC"` doesn't cover `FC`.
- Only what is written: a parameter without a type is `any` too, and TypeScript's `strict` reports that one.
- TypeScript files only. A notice says when `files` matches others.
- The preset [`chaperone/no-any`](#no-any) is this rule for `any`.

**How `comments` matches:**

```json
{
  "type": "only-in",
  "id": "comments-only-in-the-public-api",
  "severity": "error",
  "files": "src/**/*.ts",
  "comments": true,
  "allowedIn": ["src/index.ts"],
  "allowedComments": ["^SAFETY:", "^@ts-expect-error"],
  "message": "Let the code say it"
}
```

- Lines of `//` under each other are one comment, and so is a whole `/* ... */`. `//` in a text, a URL or a regex isn't a comment.
- `allowedComments` is tested on the comment's first line, without `//`, `/*` or `*`.
- JavaScript and TypeScript only. A notice says when `files` matches others.
- The preset [`chaperone/no-comments`](#no-comments) is this rule, with the comments that tools read already allowed.

**`code` skips comments**, so a comment may name what the rule forbids:

```ts
// Don't call fetch() here.           not reported
const user = load(id); // no fetch()  not reported
const user = fetch(url);              reported
```

- For a rule *about* comments (`TODO`, `@ts-ignore`, a license header), set `"in": "file"`. Validation warns when a pattern starts with one of these and `in` isn't set.
- What counts is where the match starts, so start the pattern at what you look for: `^.*fetch\(` starts at the line, not at `fetch`. The pattern still sees the whole file, so a lookbehind can ask for a comment.
- A match that starts in a block comment and runs past its end is reported.
- Text in quotes counts as code.
- This works in JavaScript and TypeScript files (JSX included). In any other file, such as CSS or YAML, the pattern sees everything.

### `files`

What a file needs next to it, what it must have in it, how long it may be, and where nothing belongs any more. Each is an option, and one rule can have several.

```json
{ "type": "files", "id": "pure-code-has-tests", "severity": "error",
  "files": "src/**/*.pure.ts", "needs": "*.pure.test.ts" }
```

```json
{ "type": "files", "id": "old-folders", "severity": "error",
  "gone": { "src/hooks/**": "Put it in src/features/<feature>/model/" } }
```

```json
{ "type": "files", "id": "ci-runs-the-checks", "severity": "error",
  "files": ".github/workflows/ci.yml", "has": "npm run check" }
```

```json
{ "type": "files", "id": "server-stays-small", "severity": "error",
  "files": "src/server.ts", "maxLines": 500 }
```

| Field | Description |
|-------|-------------|
| `files` | Glob for the files to check. Required, unless the rule only has `gone`. |
| `needs` | What must be next to each file, or a list. See below. |
| `has` | A regex each file must match, or a list: all of them must. For "one of these", write `a\|b`. |
| `maxLines` | The most lines a file may have. A trailing newline is not an extra line. |
| `gone` | Globs for places where nothing belongs any more, each with what to do instead (`""` for nothing). |
| `in` | Where `has` looks: `"code"` (default) skips comments, as in [`only-in`](#only-in). `"file"` counts them. |
| `flags` | RegExp flags for `has`, as in [`only-in`](#only-in). Default `"m"`: `^` and `$` match at every line. |

**An exact file must exist.** A rule whose `files` has no `*`, `?` or `[…]` is about that very file, so deleting or renaming it is a violation too. `"files": "LICENSE"` alone is a rule. With `{a,b}`, each of them must exist.

**In `needs`, `*` is the file's name**: what `*` matched in the last part of `files`. For `src/cart.pure.ts` and `*.pure.ts` that is `cart`, so `*.pure.test.ts` is `src/cart.pure.test.ts`. The path starts at the file's own folder: `"README.md"`, `"__tests__/*.test.ts"`, `"../index.ts"`. Upper and lower case must match, also on a Mac or on Windows, so that a check that passes there passes on Linux.

**In `has`, `{{name}}` is that same name**, for a file that must say its own: `"files": "src/**/*.rule.ts", "has": "id: \"{{name}}\""`.

**For a name that `*` can't say**, `needs` takes a regex on the file's path and its replacement. Here `fan-stack.sb.ts` must sit in `FanStack/`:

```json
{
  "type": "files",
  "id": "schema-folder",
  "severity": "error",
  "files": "src/components/**/*.sb.ts",
  "needs": {
    "from": "^src/components/(?:.+/)?((?<base>[a-z0-9-]+))\\.sb\\.ts$",
    "to": "src/components/$1/$<base>.sb.ts",
    "transform": { "1": "pascal" }
  },
  "message": "A schema sits in the folder of its PascalCase name"
}
```

- `to` uses the syntax of JavaScript's `String.prototype.replace`: `$1`, `$<name>`, `$&`, `$$`.
- A file that `from` doesn't match needs nothing. The report says so when it matches none.
- `transform` writes captures in another case: `"pascal"`, `"camel"`, `"kebab"` or `"snake"`, for all of them or by number or name. Words are split at `-`, `_`, spaces and case changes, so `fan-stack`, `fan_stack` and `fanStack` all become `FanStack`. Digits stay in their word (`sb-2col-grid` becomes `Sb2colGrid`), and an acronym is one word (`HTMLParser` becomes `HtmlParser`).

### `package-json`

What `package.json` must say, field by field.

```json
{
  "type": "package-json",
  "id": "scripts-and-tools",
  "severity": "error",
  "fields": {
    "scripts.build": true,
    "scripts.test": "node --test",
    "packageManager": "/^pnpm@/",
    "resolutions": false
  }
}
```

| Value | The field |
|-------|-----------|
| `true` | is there, whatever it says |
| `false` | is not there |
| a text | is exactly this |
| a regex between slashes | matches it |

- A dot goes one level down: `scripts.build`, `dependencies.zod`, `workspaces.0`. Names with a dot of their own work too: `dependencies.socket.io`.
- A value that isn't text is compared as JSON: `"private": "true"`, `"files": "[\"dist\"]"`.
- With a `message`, the field follows in parentheses, so a rule can hold many fields and still say which one is wrong.

### `component-location`

Keep presentational (no hooks/state/effects/fetching) or stateful components in the expected folders.

```json
{
  "type": "component-location",
  "id": "presentational-in-ui",
  "severity": "error",
  "files": "src/**/*.tsx",
  "componentType": "presentational",
  "requiredLocation": "src/components/ui/**",
  "mustBeIn": true
}
```

- `componentType` (`"presentational"` or `"stateful"`), `requiredLocation` and `mustBeIn` are required.
- `requiredLocation` is a directory (`src/components/ui` or `src/components/ui/`: files inside it, not `src/components/ui-kit`) or a glob matching the file or one of its parent directories (`src/components/ui/**`, `src/features/*/ui`).

### `react-component-count`

Cap how many top-level React components a file may define.

```json
{
  "type": "react-component-count",
  "id": "single-react-component",
  "severity": "error",
  "files": "src/**/*.{tsx,jsx}",
  "exclude": ["**/*.test.{tsx,jsx}", "**/*.stories.{tsx,jsx}"],
  "maxComponents": 1,
  "ignoreNames": ["Provider"]
}
```

A component is a top-level PascalCase declaration that renders JSX (or calls `createElement`): function declarations (also default-exported), class components extending `Component`/`PureComponent`, arrow and function expressions, and `memo(...)`/`forwardRef<...>(...)` wrappers. Destructured props, return type annotations, generics and JSX text are handled; nested helpers do not count.

### `command`

Run a command and check its exit code and output.

```json
{
  "type": "command",
  "id": "unit-tests-pass",
  "severity": "error",
  "command": "npm",
  "args": ["test"],
  "expectedExitCode": 0,
  "timeoutMs": 60000,
  "message": "Unit tests must pass"
}
```

Optional: `args`, `cwd` (relative to the project), `timeoutMs` (default 30000), `expectedExitCode` (default 0), `stdoutPattern`, `stderrPattern`, `output`. A command that cannot be started or times out is always reported with the reason.

Without `output`, a failing command is one violation at `.chaperone.json`. A baseline records the whole rule, so once the rule fails, a second problem inside the same command passes unnoticed. Set `"output": "results"` and the command lists its violations instead. Each one is reported and [baselined](#baselines) like a native rule's:

```json
{
  "type": "command",
  "id": "placeable",
  "severity": "error",
  "command": "bb",
  "args": ["check", "placeable", "--json"],
  "output": "results"
}
```

The command prints one JSON object to stdout, and nothing else. Logs, progress and warnings go to stderr: any other text on stdout makes the list unreadable, which is a rule-level error (see below).

```json
{
  "results": [
    {
      "file": "src/components/FanStack/fan-stack.sb.ts",
      "message": "FanStack is not placeable in any slot",
      "fingerprint": "placeable:FanStack",
      "line": 3
    }
  ]
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `file` | Yes | The file the violation is in, relative to the project root. Paths are normalized, so `./src/a.ts`, `src//a.ts` and the absolute path are one file. A path outside the project is a rule-level error. |
| `message` | Yes | What is wrong. With the rule's own `message`, it is reported as `message (this message)`. |
| `fingerprint` | No | The violation's identity for the baseline, such as the component name. With it, the entry survives the message being reworded or the line moving. Without it, the fingerprint is computed from the message and the line's text, as for native rules. |
| `line` / `column` | No | 1-based position. |
| `suggestion` | No | How to fix it. Defaults to running the command directly. |

Other fields are ignored. Every result takes the rule's `severity`. `stdoutPattern` and `stderrPattern` cannot be combined with `"output": "results"`, since the list is the verdict. An empty list passes. The exit code does not change what is reported, so a command may exit 1 when it lists violations. A command that cannot check cannot list results, and that is a rule-level error, not a violation: the error is reported, the rule's baseline entries are kept as unverified, and `chaperone baseline` exits 2 without writing. This covers stdout that is not such an object, a result without `file` or `message`, and a different exit code with an empty list.

### `symbol-reference`

Ensure exported functions are referenced in target files (for example, pure functions in their unit tests).

```json
{
  "type": "symbol-reference",
  "id": "pure-functions-tested",
  "severity": "error",
  "sourceFiles": "src/**/*.pure.ts",
  "targetFiles": "src/**/*.pure.test.ts",
  "targetPair": { "from": "\\.pure\\.ts$", "to": ".pure.test.ts" },
  "symbolKinds": ["function-declaration", "function-variable"],
  "message": "Exported pure functions must be referenced in sibling unit tests"
}
```

- `function-declaration`: `export function f`, `export async function f`, `export function* f`, `export function f<T>()`.
- `function-variable`: `export const f = (...) => ...`, `export const f = function ...`, typed variables (`export const f: Fn = ...`), generic arrows (`<T,>(x: T) => ...`) and parameters with nested parentheses (`(x = g(1)) => ...`).
- Default exports are not checked. Options: `targetPair`, `symbolPattern` (regex filter), `ignoreSymbols`.

### `layers`

These parts of the project may use those parts, and some only through their front door.

```json
{
  "type": "layers",
  "id": "architecture",
  "severity": "error",
  "layers": {
    "shared":   { "files": "src/shared/**/*.{ts,tsx}", "mayUse": [] },
    "features": { "modules": "src/features/*",         "mayUse": ["shared"] },
    "app":      { "files": "src/app/**/*.{ts,tsx}",    "mayUse": ["shared", "features"] }
  }
}
```

Here `shared` uses nothing else, and `app` may use a feature, but only what its `index.ts` exports: `from "@/features/cart"` passes, `from "@/features/cart/model/total"` doesn't.

| Field of a layer | Description |
|------------------|-------------|
| `files` | Glob for the layer's files. Default: everything in its `modules`. A layer needs one of the two. |
| `mayUse` | The layers it may import from. `[]` is none. Without it, the layer isn't limited. A layer may use itself, but [its modules stay apart](#modules-stay-apart). |
| `modules` | Glob for folders that others import only through their `entry`. `**` works too: `src/**/features/*`. |
| `entry` | A module's front door. Default `index.ts`, with any extension (`index.tsx`, `index.js`). |

| Field of the rule | Description |
|-------------------|-------------|
| `files` | Glob for the files whose imports are checked. Default: the files of the layers, or every JavaScript and TypeScript file when a layer has `modules`. |
| `includeTypeImports` | `false` leaves type-only imports out. Default `true`. |
| `includeDynamicImports` | `false` leaves `import("x")` out. Default `true`. |

- Every import that resolves to a project file is checked: relative paths, directory imports (`../features/auth` → `index.ts`), `.js` specifiers for `.ts`/`.tsx` sources, and **tsconfig `paths`/`baseUrl` aliases** such as `@/features/auth` (from the nearest `tsconfig.json`/`jsconfig.json` above the importing file, following `extends` and project `references`). Packages are ignored. Set `integrations.useTypescriptPaths: false` to stop resolving aliases.
- When a file matches several layers, the layer listed **last** wins.
- A notice names what isn't checked: layers without files, layers whose files all belong to a later layer, `modules` that match no folder, and alias-like imports (`@/…`, `~/…`, `#…`) that no tsconfig `paths` entry resolves.
- A module may import its own files.
- A `message` replaces the text for both kinds of mistake. For a message each, write two rules.

#### Modules stay apart

`mayUse` lists everything a module may use. In the example, `features` may use `shared`, so `src/features/cart` can't import `src/features/auth`, not even through its `index.ts`. To allow that, name the layer in its own list:

```json
"features": { "modules": "src/features/*", "mayUse": ["shared", "features"] }
```

A layer without `mayUse` isn't limited, so its modules may use each other through their entry.

### `directive-export-pattern`

In files that start with a directive (such as `"use client"`), every runtime named export must match one of the allowed name patterns.

```json
{
  "type": "directive-export-pattern",
  "id": "use-client-exports",
  "severity": "error",
  "files": "src/**/*.{ts,tsx}",
  "directive": "use client",
  "allowedExportNamePatterns": ["^[A-Z][A-Za-z0-9]*$", "^use[A-Z][A-Za-z0-9]*$"],
  "message": "Files marked \"use client\" should export only components or hooks"
}
```

Type-only exports and default exports are not checked; `export { a as b }`, `export * as ns from` and enums are.

### `reserved-names`

Reserve the names exported by an installed package, so custom components cannot shadow the design system. Package code is never executed. Chaperone reads explicit subpaths and wildcard targets from the package's `exports` map, reads named exports from its entry points (including declaration barrels and aliases), and falls back to `types`, `typings` or `index.d.ts` for older packages. The package is resolved from the checked project's `node_modules`, including ancestor directories; it is read even though dependency folders are excluded from the project scan. Missing packages, unreadable local exports and invalid declarations produce errors. A re-export from an uninstalled peer produces a warning naming the peer while available names are still checked. If no names can be read, the rule reports an error instead of passing.

```json
{
  "type": "reserved-names",
  "id": "no-backpack-shadowing",
  "severity": "error",
  "package": "@ef-global/backpack",
  "files": "src/components/**/*.{ts,tsx}",
  "compare": ["file-name", "folder-name", "exported-identifier", "component-name"],
  "caseSensitive": true,
  "includeTypes": false,
  "allow": ["Link"]
}
```

`package` and `files` are required. `compare` defaults to all four modes: the file basename without its extension, its immediate folder name, its exported identifiers, and its React component declarations (including non-exported ones, using the same detection as `react-component-count`). Select any nonempty subset. `caseSensitive` defaults to `true`; the allow list uses the same comparison. Only value exports are reserved by default. Set `includeTypes: true` to include type-only exports too (from both the package and matching project files). Actual value utilities such as `cn` remain value exports; add them to `allow` if reuse is intentional. Metadata, styles and asset subpaths are skipped. A code subpath contributes its own name only when it is a PascalCase component name or an actual exported identifier; a `./utils` module alone does not reserve `utils`. `exclude` filters the matched project files. Each reserved name is reported once per file, even when several modes find it. For example, `src/components/Button/Button.tsx` fails if Backpack exports `Button`. An allow list contains intentional exceptions, rather than a hand-maintained list of Backpack names.

### `registered-in-map`

Require each matched schema's `name` to appear as a key in a component map. Both files are read with the TypeScript compiler API, without executing project code. Keys from local and imported object spreads count, including re-exports and TypeScript path aliases. Finite object keys declared by installed packages also count; open dictionaries such as `Record<string, Component>` cannot prove registration and produce an error. String literals, references to initialized constants, computed literal keys, shorthand properties, parentheses, `as const` and `satisfies` are supported. Only the map's top-level keys count; comments, nested keys and component values do not register a schema.

```json
{
  "type": "registered-in-map",
  "id": "schema-is-registered",
  "severity": "error",
  "files": "src/**/*.sb.ts",
  "mapFile": "src/components/component-list.ts"
}
```

For example, `export default { name: "custom_hero", schema: {} }` requires a map such as:

```ts
import { LocalComponents } from "./local-components";
export default { ...LocalComponents, custom_hero: CustomHero };
```

`exceptionsFile` (optional) names a JSON file that maps each schema name deliberately left out of the map to the reason, for example the boilerplate's `component-map.exceptions.json`:

```json
{ "settings": "Site settings, rendered by the layout and never placed" }
```

Schemas it lists pass. A missing file, invalid JSON, or a reason that is not a string is a “Cannot check registration” error at the file. Names that no schema uses are ignored.

`files` and `mapFile` are required. Each file uses its default export, or its sole named value export. Set `mapExport` and/or `schemaExport` when the file has several named exports, for example `"mapExport": "ComponentList"`. `exclude` filters schema files. Every schema must expose a nonempty static `name`; malformed TypeScript, missing files/exports, circular references, dynamic names, function-generated objects and unresolved spreads produce errors even when the rule's severity is `warning`. Map values are not evaluated. Keep registration objects declarative so their keys can be checked. Enum-member keys and namespace-import spreads (`import * as`) currently produce explicit errors. The real boilerplate at `d9be2a3` uses neither: both of its custom schemas pass against its full map. Copies of those schemas and a trimmed map are preserved in the regression fixtures.

Both rules support the normal `message`, JSON and `--format ai` output and committed baselines. A “Cannot check…” error is never baselined: existing entries stay unverified, and `baseline` exits 2 without writing, including with `--allow-growth`. Under `--since`, `reserved-names` reports changed project files; `registered-in-map` checks all matching schemas because a changed map or imported spread can remove a registration for an unchanged schema.

The next two types catch what review lets through: comments a merge broke, and copies. They report each finding once, with every place it involves under "Locations" (`context.locations` in JSON). A `message` comes first, with the finding in parentheses after it.

### `comment-integrity`

Block comments a merge broke, in JavaScript and TypeScript files: a doc comment that lost its `/**` (its remaining lines now sit in code, and the compiler stops far from the cause), one that lost its `*/` (the next comment opens inside it, and whatever lay between them disappears into one comment with no error at all), and a comment that never closes.

```json
{
  "type": "comment-integrity",
  "id": "merge-broken-comments",
  "severity": "error",
  "files": "{apps,packages,scripts}/**/*.{ts,tsx,mts,js,mjs,jsx}",
  "message": "A merge broke a comment"
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `files` | Yes | Glob for JavaScript and TypeScript files to scan. |

- **What counts:** a line that reads like a comment's middle or end (`* text`, `*/`) with no comment open, reported once per run of such lines; a line inside a comment that opens another (`/*` at its start), reported with both lines under "Locations"; and a comment that never closes. Strings, template literals, regular expressions and JSX text may hold `/*` or lines starting with `*` without counting.
- **Reports:** each problem at its line (`A comment opens inside the comment from line 4: a merge may have dropped that one's */`). Under `--since`, only changed files are read.
- **Limits:** it reads the file as a tokenizer does, not as a compiler: it finds comments a merge broke, not every syntax error.

### `no-repeats`

This must not be there twice. `of` says what:

| `of` | What must not repeat | Such as |
|------|----------------------|---------|
| [`"code"`](#of-code) | A copied block of code | A component pasted into another folder |
| [`"strings"`](#of-strings) | The same text, more than `max` times | A class string's third copy |
| [`"names"`](#of-names) | A key in the names of files | Two migrations numbered `0016` |

`files` says where to look. The other options depend on `of`, and one that belongs to another kind is an error.

#### `"of": "code"`

Copied code: a block of at least `minTokens` tokens that appears twice across the matched files. Renaming a variable breaks a copy where the name changes; reformatting, re-indenting and re-commenting do not hide one.

```json
{
  "type": "no-repeats",
  "id": "copied-code",
  "severity": "error",
  "files": "{apps/*/src,packages/ui/src}/**/*.{ts,tsx}",
  "exclude": ["**/*.test.{ts,tsx}", "**/*.stories.tsx"],
  "of": "code",
  "minTokens": 100,
  "minLines": 5,
  "allow": [
    {
      "files": ["src/widgets/message-list.container.tsx", "src/widgets/thread-list.container.tsx"],
      "reason": "The same parts around the viewport, but different data; one part for both is a measured change of its own"
    }
  ]
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `minTokens` | No | Fewest tokens a copy has (default `100`). A pasted 30-line component is about 120 tokens; a few props or an import list stay under. |
| `minLines` | No | Fewest lines a copy spans, in either place (default `5`), so long one-line data does not count. |
| `allow` | No | `[{ "files": ["a", "b"], "reason": "..." }]`: copies kept on purpose between two files (paths or globs, in either order; the same file twice for a copy inside one file). The reason is required, and an entry that matches no copy is reported. |

- **Tokens:** identifiers, literals and punctuation are kept as they are; whitespace, line breaks and comments are dropped. Token counts follow jscpd (`===` is one token, `</` two, a template literal's text parts count), so a `minTokens` tuned for jscpd means the same here. Whitespace between JSX tags counts as one token, whatever its width.
- **Reports:** each copy is reported once, at the copy, with both places and their line ranges (`src/b.tsx:12-32` and `src/a.tsx:12-32`). Files are read in path order and every copy is reported against the block's first place, so a block in three files gives a–b and a–c, never b–c, and the same tree always gives the same report.
- **Ignore comments:** code between `chaperone-ignore-start` and `chaperone-ignore-end` comments is left out, and so is code between jscpd's `jscpd:ignore-start` and `jscpd:ignore-end`, so a jscpd setup moves over unchanged. Say why in the comment.
- Under `--since`, a copy is reported when either of its files changed; every file is still compared, and an unused allow entry is reported either way.
- **Speed:** a rolling hash (Rabin–Karp) over the tokens, with no dependency: about 0.2 s of work for 1,200 TypeScript files.
- **Unlike jscpd:** a copy between a `.ts` and a `.tsx` file counts (jscpd compares files of one format only); re-indented JSX is still a copy; a copy's last line is the line of its last token; and there is no `threshold` on the overall share of copied lines.

#### `"of": "strings"`

The same string literal may appear at most `max` times across the matched files: "duplicate on purpose up to twice; extract on the third use". Made for Tailwind class strings, and as useful for error messages, route paths or any magic string.

```json
{
  "type": "no-repeats",
  "id": "repeated-classes",
  "severity": "error",
  "files": "{apps,packages}/*/src/**/*.{ts,tsx}",
  "exclude": ["**/*.test.{ts,tsx}", "**/*.stories.tsx"],
  "of": "strings",
  "minTokens": 4,
  "within": "\\bclassName\\s*=|(?:^|[^\\w$.])(?:cn|cva)\\s*\\(",
  "withinFiles": ["**/*.styles.ts"],
  "ignoreOrder": true,
  "max": 2,
  "allow": [
    { "string": "flex min-w-0 flex-1 flex-col", "reason": "A text column in four unrelated parts: layout, not a look" }
  ],
  "message": "A class string of 4+ utilities appears more than twice: make it a part, a variant or a shared constant"
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `matching` | No | Regex the whole literal must match (it is anchored for you), after whitespace is normalized. Default: every literal. |
| `minTokens` | No | Fewest whitespace-separated tokens a literal needs to count (default `1`). With `4`, `"flex items-center"` repeats freely. |
| `within` | No | Where literals count (default: everywhere). See below. |
| `withinFiles` | No | Globs for files where every literal counts, whatever `within` says (e.g. `**/*.styles.ts`). |
| `ignoreOrder` | No | `true`: literals with the same tokens in any order are the same (`"b a"` is `"a b"`), and a token repeated inside a literal counts once. Default `false`. |
| `max` | No | Most occurrences allowed (default `2`): the third fails. |
| `allow` | No | `[{ "string": "...", "reason": "..." }]`: literals kept on purpose. The reason is required. Entries are compared like the literals (normalized, and in any order with `ignoreOrder`); an entry that no longer excuses anything is reported, so the list can't outlive its reasons. |

- **What counts:** quoted strings, JSX attribute strings (`className="..."`) and template literals without `${...}`, compared after trimming and collapsing whitespace. **Never:** comments, templates with `${...}` (what they hold is known only when they run), module specifiers (`from "x"`, `import("x")`, `require("x")`, `declare module "x"`), directives (`"use client"`), and anything between `chaperone-ignore-start` and `chaperone-ignore-end` comments.
- **`within`** is a regex (flags `m`) matched against the code with comments, the text of every literal and JSX text blanked out, so it only ever finds code. A match that ends with `(`, `[` or `{`, or is followed by one, opens a context up to the matching bracket, and every literal inside counts (`cn(...)`, `cva(...)`, `className={...}`, with their ternaries and objects). Any other match counts the literal right after it (`className="..."`). Only where a match ends matters, so consume a character rather than use a lookbehind, which is slower: `(?:^|[^\w$.])cn\s*\(` rather than `(?<![\w$.])cn\s*\(`. A `within` that matches nowhere is reported as a notice.
- Each literal over the limit is reported once, at its first place, with every place as `path:line:column` (listed under "Locations"). Under `--since`, a literal is reported when one of its copies is in a changed file; every file is still counted, and an unused allow entry is reported either way.
- **Limits:** literals are read with Chaperone's JavaScript/TypeScript tokenizer (JSX included). Other C-family files work (`"..."`, `'...'`, `` `...` ``, `//` and `/* */` comments), but not syntaxes with other strings or comments (Python's `#` and triple quotes, for one). It compares text, not values: `"a b" + " c d"` is two literals, and a string built at runtime is none.

#### `"of": "names"`

No two files may have the same key in their names: numbered files that two branches add at once, such as migrations (two `0016_*.sql` after a merge) or ADRs.

```json
{
  "type": "no-repeats",
  "id": "migration-numbers",
  "severity": "error",
  "files": "packages/db/drizzle/*.sql",
  "of": "names",
  "key": "^\\d{4}",
  "message": "Two migrations share a number: generate yours again after the other branch's"
}
```

- **`key`** (required) is a regex on the file's name, without its folder. The key is its first group, or all it matched when it has none. Files it doesn't match are ignored.
- **Reports:** each shared key once, at its first file in path order (`2 files share the key "0016"`). Under `--since`, a key is reported when one of its files changed; every file still counts.
- **Limits:** it compares names, not contents. A migration tool's other invariants (a journal's order, a snapshot chain, a migration that lost its statements) need their own checks.

## Recipes

Rule types work best together. These are examples to adapt, not presets: the globs, the names and the limits are one project's.

### Keeping a design system's boundary

accent., a team chat, keeps its features from building by hand what its design system (`packages/ui`) already has. Its UI audit found that most of 146 findings had one cause: parts missing from the design system, so each feature built its own search field, empty state or header, and the copies drifted apart. Three kinds of rules now hold the line between the design system and the features:

1. **`only-in`: a pattern that means "built by hand"**, with a message that names the part to use instead. One rule per job the design system owns:

   ```json
   {
     "id": "use-spinner",
     "type": "only-in",
     "severity": "error",
     "files": "apps/*/src/**/*.{ts,tsx}",
     "exclude": ["**/*.test.{ts,tsx}"],
     "code": "\\banimate-spin\\b",
     "message": "A spinner built by hand: give the Button pending (with pendingLabel), or use Spinner from @accent/ui."
   }
   ```

2. **`no-repeats` of `strings`: a class string's third copy** is a part, a variant or a shared constant (the [example above](#of-strings)). A pattern sees only what is written where it looks, so a look kept in a `*.styles.ts` constant passes the `only-in` rules; `withinFiles` is what catches that constant's third copy.
3. **`no-repeats` of `code`: a pasted component** fails on its second copy (the [example above](#of-code)): a hundred identical tokens are never a coincidence of style, where two short class strings may be.

Roll each rule out as a `"warning"`, fix what it finds, put what stays on purpose in `allow` with a reason, and make it an `"error"` once it passes. The allow lists stay honest on their own: an entry that no longer excuses anything fails the check.

### Surviving merges

Agents resolving merge conflicts in accent. broke doc comments twice in one day (a `/**` lost, so the comment's lines became code; a `*/` lost, so a declaration vanished into the next comment), and two branches' migrations collided three times (two `0016`s, two `0017`s, two `0020`s). Neither fails a build where it happens, so two rules check for them:

```json
[
  {
    "id": "merge-broken-comments",
    "type": "comment-integrity",
    "severity": "error",
    "files": "{apps,packages,scripts}/**/*.{ts,tsx,mts,js,mjs,jsx}"
  },
  {
    "id": "migration-numbers",
    "type": "no-repeats",
    "severity": "error",
    "files": "packages/db/drizzle/*.sql",
    "of": "names",
    "key": "^\\d{4}",
    "message": "Two migrations share a number: the branch that merged later generates its migration again"
  }
]
```

Run them in the pre-push hook as well as CI: a merge resolution is the moment they catch, and the sooner the better.

## Presets

Presets are shareable rule bundles used through `extends`:

```json
{
  "version": "1.0.0",
  "extends": ["chaperone/react-layered", "./tools/chaperone/team.json"],
  "rules": {
    "custom": [
      { "id": "preset/no-legacy-dirs", "disabled": true }
    ]
  }
}
```

- `"chaperone/<name>"` — a built-in preset; `"./path.json"` / `"../path.json"` — a local JSON file (same shape as `.chaperone.json`, optionally with `name` and `description`).
- Presets apply in order, then your own config. Rules with the same `id` replace earlier ones **entirely** (copy every field you want to keep); `{ "id": "...", "disabled": true }` switches an inherited rule off. `exclude` lists accumulate.

### Presets with settings

Some rules are the same in many projects, and only the file names differ. Such a preset takes settings, and you fill in your own names:

```json
{
  "extends": [
    "chaperone/package-essentials",
    { "preset": "chaperone/react-layered", "settings": { "root": "apps/web/src" } }
  ]
}
```

A missing or misspelled setting is a configuration error that says which one. A preset can be used once per project, with one set of settings.

Your own preset files can take settings too. Declare them, and write `{{name}}` where the value goes:

```json
{
  "name": "prints",
  "settings": {
    "printsIn": { "description": "The files that may print", "example": ["src/cli.ts"] },
    "code": { "description": "The folder with the code", "default": "src" }
  },
  "rules": {
    "custom": [
      {
        "id": "terminal",
        "type": "only-in",
        "severity": "error",
        "files": "{{code}}/**/*.ts",
        "code": "\\bconsole\\.",
        "allowedIn": ["{{printsIn}}"],
        "message": "Return the text. Only {{printsIn}} may print."
      }
    ]
  }
}
```

- A setting has a `description` and a `default`. Leave `default` out when each project has to choose, and give an `example` instead.
- A list (`["{{printsIn}}"]`) puts all its items there. Inside a longer text a list only works in a `message`.
- The rules' own [`examples`](#examples) are tried with the `example` (or `default`) values, so they hold in every project.
- A preset can pass a setting on: `"extends": [{ "preset": "./base.json", "settings": { "root": "{{code}}" } }]`.

### Built-in presets

| Preset | What it enforces |
|--------|------------------|
| `chaperone/pure-functions` | Every `*.pure.ts` has a sibling `*.pure.test.ts` and vice versa; pure files have no side effects (`fetch`, timers, `console`, storage, `XMLHttpRequest`, `WebSocket`) and do not import `*.api` modules. |
| `chaperone/presentational-components` | `*.presentational.tsx` files use no effects (`useEffect`, `useLayoutEffect`, `useInsertionEffect`, `fetch`, `XMLHttpRequest`) and no stateful hooks (`useState`, `useReducer`, `useContext`, `useImperativeHandle`). |
| `chaperone/single-react-component-per-file` | At most one top-level React component per `*.tsx`/`*.jsx` file; test, spec, stories and story files are excluded. |
| `chaperone/package-essentials` | `package.json` has `dev`, `build`, `test` and `lint` scripts. |
| `chaperone/cli` | A command-line tool: only the files you name print, exit or read the environment, and `bin` points at a built file. [Settings below](#command-line-tools-and-npm-packages). |
| `chaperone/npm-package` | `package.json` ships the built files, builds them in `prepack`, and has `engines.node`. [Settings below](#command-line-tools-and-npm-packages). |
| `chaperone/no-comments` | No comments in the code, except those that tools read. [Settings below](#no-comments). |
| `chaperone/no-any` | No `any` in TypeScript. [Settings below](#no-any). |
| `chaperone/no-type-workarounds` | No `as unknown as X`, no `as never` and no `@ts-ignore`. [Settings below](#no-way-around-the-types). |
| `chaperone/layered-architecture` | Feature-Sliced layers (`shared` → `entities` → `features` → `widgets` → `app`) under `src/`, public APIs for `src/features/*` and `src/entities/*`, no feature that uses another feature, and no files in `src/components`, `src/hooks` or `src/lib`. Setting: `root`, the folder that holds the layers (default `src`). |
| `chaperone/react-layered` | The same layers plus presentational purity, pure-file purity, `.pure.test.ts` pairing (warning), feature public APIs, and no feature that uses another feature. Setting: `root` (default `src`). |
| `chaperone/react-native-expo` | Files containing JSX use `.tsx`, no `console.log` (warning) and no inline style objects (warning) under `src/`; includes `src/**` and `app/**`, excludes `.expo` and the root `android` and `ios` projects. |
| `chaperone/react-server-components` | Files starting with `"use client"` export only components (`PascalCase`) and hooks (`useX`). |

#### Command-line tools and npm packages

```json
{
  "extends": [
    {
      "preset": "chaperone/cli",
      "settings": { "entry": ["src/cli.ts"], "readsEnvIn": ["src/config.ts"] }
    },
    { "preset": "chaperone/npm-package", "settings": { "node": ">=24" } }
  ]
}
```

| Setting of `chaperone/cli` | Default | |
|---------|---------|---|
| `entry` | you choose | The files that run the command. They may print, exit and read the environment. |
| `printsIn`, `exitsIn`, `readsEnvIn` | none | Other files that may do that one thing. |
| `files` | `src/**/*.{ts,mts,cts,js,mjs,cjs}` | The code to look in. Tests are always left out. |
| `dist` | `dist` | The folder with the built files, which `bin` has to point into. |

| Setting of `chaperone/npm-package` | Default | |
|---------|---------|---|
| `dist` | `dist` | The folder with the built files, which has to be in `files`. |
| `prepack` | has `build` or `tsc` in it | What `scripts.prepack` must say: a text, or a regex between slashes. |
| `node` | has a version in it | What `engines.node` must say: a text, or a regex between slashes. |

Chaperone checks itself with both.

#### No any

An agent reads a type to learn what a value is. `any` says nothing, and switches the compiler off for everything it touches. `chaperone/no-any` flags every one that is written:

```json
{
  "extends": [
    { "preset": "chaperone/no-any", "settings": { "allowedIn": ["src/generated/**"] } }
  ]
}
```

| Setting | Default | |
|---------|---------|---|
| `files` | every TypeScript file | The files to look in. |
| `allowedIn` | none | Files where `any` is fine, such as generated ones. |

- A project with many can start from a [baseline](#baselines), so that only new ones fail.
- Keep `"strict": true` in `tsconfig.json`: it reports the `any` nobody wrote, such as a parameter without a type.
- If your linter already has the rule (`no-explicit-any`, `noExplicitAny`), one of the two is enough.

#### No way around the types

An agent that may not write `any` can still silence the compiler, and leave a type that isn't true. `chaperone/no-type-workarounds` flags the ways to do that. Use it next to `chaperone/no-any`:

```json
{
  "extends": [
    "chaperone/no-any",
    { "preset": "chaperone/no-type-workarounds", "settings": { "allowedIn": ["**/*.test.ts"] } }
  ]
}
```

| Rule | Flags | Write instead |
|---|---|---|
| `preset/no-double-cast` | `row as unknown as Order` | The right type where the value comes from, or `unknown` and a check: a type guard or a schema. |
| `preset/no-cast-to-never` | `save(order as never)` | A value of the type `save` asks for. |
| `preset/no-ts-ignore` | `// @ts-ignore`, `@ts-nocheck`, `@ts-expect-error` | The right type. For a package with wrong types, a `.d.ts` file. |

- **Settings:** `files` (default: every TypeScript file) and `allowedIn` (default: none).
- **Tests** often make half an object with a double cast. Put them in `allowedIn`, or start from a [baseline](#baselines).
- **To switch one off:** `{ "id": "preset/no-ts-ignore", "disabled": true }` in `rules.custom`.
- **A single cast passes:** `row as Order`. The compiler refuses that one when the two types have nothing in common.

#### No comments

Agents write many comments, and later agents believe them, also when the code has moved on. `chaperone/no-comments` flags every one:

```json
{
  "extends": [
    {
      "preset": "chaperone/no-comments",
      "settings": {
        "allowedIn": ["src/generated/**", "src/index.ts"],
        "allowed": ["^SAFETY:", "^WHY:"]
      }
    }
  ]
}
```

| Setting | Default | |
|---------|---------|---|
| `files` | every JavaScript and TypeScript file | The files to look in. |
| `allowedIn` | none | Files where any comment is fine. |
| `allowed` | none | Comments that are fine anywhere, as regexes on their first line. A marker such as `WHY:` lets one comment through, and shows that someone meant it. |
| `forTools` | see below | Comments that tools read. `[]` forbids those too. |

Comments that change what a tool does pass by default: `@ts-expect-error`, `eslint-disable`, `prettier-ignore`, coverage and bundler hints, `/// <reference>`, `@type {...}` in JavaScript, licenses (`/*! ... */`).

Does the project have many comments already? `chaperone baseline` records them, so only new ones fail.

## Other tools

Chaperone starts no other tool on its own: not `tsc`, not a linter, not a formatter. A project has more checks than Chaperone, and its own scripts and CI decide which of them run. (Until 0.15.0 `check` ran TypeScript, ESLint and Prettier; see [Coming from 0.14](MIGRATION.md#coming-from-014-what-015-changed).)

To run a check of your own through Chaperone, in its report and its baseline, write a [`command` rule](#command).

## Reports

All three formats contain the same facts:

- status: `PASSED`, `PASSED, but not everything was checked: ...` (no rules, rules that matched no files, `--since`), or `FAILED`;
- rules that matched no files, rule notices (empty or shadowed layers, modules globs without modules) and disabled rules;
- configuration warnings;
- the results, with context: matched text or offending import, expected vs actual, suggestions, command output, and every place a finding involves ("Locations": a copy and its original, a repeated literal's copies, the files that share a key, a comment opened inside another).

`--format json` adds machine-readable fields: `status` (`passed`, `passed-with-gaps`, `failed`), `gaps`, `rules` (per-rule `status`, `filesChecked`, counts, notices), `disabledRules`, `diagnostics` and `since`, next to the existing `success`, `summary`, `results` and `bySource`.

Every problem says what to do next: the `suggestion` names the file, layer or name to act on (`Create src/price.pure.test.ts and use "addTax" in it`). With `only-in` that is your own `message`, next to where the code is allowed (`Expected: only in src/api/**`). A rule's `message` doesn't replace the suggestion, so let it say why the rule is there.

`--format ai` is Markdown written for coding agents: results are grouped by rule with their context, capped at 20 per rule (with an "… and N more" line), and a "Not Fully Checked" section lists skipped rules.

With a [baseline](#baselines), every format separates the new violations (the results) from the baselined ones, and lists stale entries; JSON adds a `baseline` object.

## Writing rules with a coding agent

Chaperone does not call AI APIs. To turn the instructions in `CLAUDE.md`, `AGENTS.md` or `.cursorrules` into rules, ask the coding agent you already use (Claude Code, Codex, ...) to read them and this README's [custom rule types](#custom-rule-types), add rules to `.chaperone.json`, each with [examples](#examples), and run `chaperone check` until it passes. The examples show that a rule works, also when the code has no mistake for it to find. `--format ai` is the report written for that loop.

`chaperone analyze`, which sent those files to the Anthropic API, was removed in 0.14.0; it now exits with code 2.

## CI Integration

```yaml
# GitHub Actions example: chaperone-cli is a devDependency, so npm ci installs the version the lockfile pins
- uses: actions/setup-node@v4
  with:
    node-version: 24
    cache: npm
- run: npm ci
- name: Run Chaperone
  run: npx --no -- chaperone check --format ai
```

Exit code 1 fails the job on errors; exit code 2 fails it on a broken configuration, or when a legacy version pin differs from the running version.

## Release Process

This repository uses **Changesets** for versions and **GitHub Actions** to publish `chaperone-cli` to npm.

Target branch: `master`

### 1) Feature PRs

For user-facing/code changes, include a changeset:

```bash
npx changeset
```

The PR check (`Changeset Check`) enforces this for changes under `src/`, `tsconfig.build.json`, or `package.json` (`npx changeset --empty` for a change that releases nothing). The `CI` workflow runs, on the first Node 24, the newest 24 and the newest Node: the tests, oxlint, Chaperone's own `check`, `npm run build`, and `npm run smoke:pack`, which packs the package, installs the tarball into a fresh folder and runs its `chaperone` there.

### 2) Version PRs

On pushes to `master` with changesets waiting, `Release` (`.github/workflows/release.yml`) opens or updates the "Version Packages" pull request. GitHub starts no `pull_request` runs for a pull request that its own token opened or updated, so `Release` then starts `CI` and `Changeset Check` on the pull request's branch with `workflow_dispatch`, and their checks show on the pull request as on any other.

### 3) Publishing

When the merged "Version Packages" pull request leaves no changesets and npm does not have the version in `package.json` yet, `Release` runs the checks again, packs the package, and publishes it to npm with [trusted publishing](https://docs.npmjs.com/trusted-publishers) (no token; npm trusts `release.yml` and the GitHub environment `npm`, which only `master` can use), and pushes the `v<version>` tag. It creates no GitHub release: the latest GitHub release stays the last one with binaries (0.12), which `scripts/install.sh` installs.

### 4) The first release (once, by a maintainer)

npm can only trust a workflow for a package that exists, so the first version of `chaperone-cli` is published by hand. The GitHub environment `npm` (restricted to `master`) already exists.

1. Merge the "Version Packages" pull request.
2. From a clean checkout of `master`, signed in to npm (`npm login`):

   ```bash
   npm ci
   npm publish --access public          # prepack builds dist/ first
   ```

3. Push the tag Changesets would have made. This repository is a single package, so Changesets 3 tags `v<version>` (as an annotated tag whose message is its name), not `chaperone-cli@<version>`:

   ```bash
   VERSION=$(node -p "require('./package.json').version")
   git tag "v$VERSION" -m "v$VERSION"
   git push origin "v$VERSION"
   ```

4. Trust the release workflow (npm 11; the account needs two-factor authentication, and npm requires a permission flag, here `--allow-publish`):

   ```bash
   npm trust github chaperone-cli --repo marckraw/chaperone-cli --file release.yml --env npm --allow-publish
   npm trust list chaperone-cli         # shows the configuration
   ```

From then on, merging a "Version Packages" pull request publishes the new version from `release.yml`, with provenance. That first version has none, being published from a machine.

## Development

Node 24 or later, and npm:

```bash
npm install          # Install dependencies
npm test             # Run the tests (node --test)
npm run typecheck    # tsc --noEmit
npm run check        # Chaperone checks itself
npm run dev          # Run the CLI from source
npm run build        # Compile src/ to dist/ (tsconfig.build.json)
npm run smoke:pack   # Pack, install the tarball into a fresh folder, run its chaperone
```

When running this checkout in another repository, set `CHAPERONE_IGNORE_PIN=1` to use the checkout directly.

## Bugs and ideas

Open an [issue](https://github.com/marckraw/chaperone-cli/issues). For a bug, the smallest `.chaperone.json` and files that show it help the most.

## License

MIT
