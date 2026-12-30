# chaperone-cli

## 0.16.0

### Minor Changes

- d8882a2: Add `files`, one rule for what a file needs next to it, what it must have in it, how long it may be, and where nothing belongs any more. It replaces `file-pairing`, `file-contract` and `retired-path`: a config that still has one fails and says what to write, and `scripts/convert-config.ts` converts it. An exact file must exist now. See MIGRATION.md.
- 94d7923: New rule type layers: these parts of the project may use those parts ("mayUse"), and some only through their entry file ("modules"). It replaces import-boundary and public-api, which are removed: a config that uses one fails and says what to write. The findings are the same. See "Coming from 0.15" in MIGRATION.md, which has a script that converts a config.
- 1740907: Rules can have examples: code the rule must flag ("bad") and code it must let pass ("good"), each naming the file it would be in. Every check tries the rule on them, and fails when the rule is wrong, so a rule that catches nothing no longer looks like clean code. A violation shows the first of each. Every rule in the built-in presets has them; in your own rules they are optional, and the report counts the rules without.
- f6b3760: A new preset, `chaperone/no-any`: no `any` in TypeScript, because a type says what a value is and `any` says nothing. Its settings say which files it looks in and where `any` is fine. It uses a new option of `only-in`, `types`: the names of types that belong in some files and nowhere else, such as `"any"`, `"Function"` or `"React.FC"`. It finds them where a type is written, not where the word is.
- 59f12a6: regex rules and checkPatterns in forbidden-import skip comments in JavaScript and TypeScript files, so a comment may name what a rule forbids. For a rule about comments (TODO, @ts-ignore, a license header), set "in": "file": without it such a rule finds nothing, and Chaperone warns when the pattern starts with one of these. See "Coming from 0.15" in MIGRATION.md.
- 7052575: A new preset, `chaperone/no-type-workarounds`, for the ways around the type checker: `x as unknown as Y`, `x as never`, and `@ts-ignore`, `@ts-nocheck` or `@ts-expect-error`. Each is a rule of its own that can be switched off, and a setting says where they are fine, such as in tests. Use it next to `chaperone/no-any`.
- 99a9118: `chaperone init` suggests the presets that fit the project, each with a reason and what it would find today. It adds only what you say yes to; `init --yes` adds them all. Settings are filled in from how the project is now, and rules your linter already has are left out.
- 4b27a22: New preset `chaperone/no-comments`: no comments in the code, except those that tools read. Settings say in which files comments are fine, and which ones are fine anywhere. It is an `only-in` rule with the new `"comments": true`, which works in your own rules too.
- 7c97235: Large projects are checked much faster: from 1,000 files on, a check runs on two or three threads, with the same report. Looking for copied code takes a fraction of the time and memory, and no longer crashes on a project with more than 16.7 million tokens
- 0af0ca4: Presets take settings: `{ "preset": "chaperone/react-layered", "settings": { "root": "apps/web/src" } }` in `extends`, for built-in presets and for your own preset files. A missing or misspelled setting is a configuration error that names it. Plain names keep working.
- 8c0e744: `layers`: the modules of one layer stay apart when the layer has `mayUse`, unless it names itself there. The presets `layered-architecture` and `react-layered` use it, so a feature can no longer import another feature. See MIGRATION.md.
- c1a0345: Every problem says what to do next. `layers`, `files` and `directive-export-pattern` now have a suggestion that names the file, layer or name to act on, `symbol-reference` names the file to use the symbol in, and `only-in` shows where the code is allowed. The messages are the same, so baselines still match.
- 4f58b8c: Add `package-json`, one map for what `package.json` must say: a field is there (`true`), is not (`false`), is exactly a text, or matches a regex between slashes. It replaces the three lists of `package-fields`: a config that still has it fails and says what to write, and `scripts/convert-config.ts` converts it. See MIGRATION.md.
- 42c7b0c: New rule type only-in: this code, or this import, belongs in these files and nowhere else. It replaces regex, forbidden-import, and forbiddenPatterns and mustNotImport in file-contract, which are removed: a config that uses one fails and says what to write. An import can be named ("lodash", "@tauri-apps/*") instead of written as a regex, and every place is reported instead of the first in each file. See "Coming from 0.15" in MIGRATION.md, which has a script that converts a config.
- 95164eb: Add `no-repeats`, one rule for what must not be there twice: copied code (`"of": "code"`), strings (`"strings"`) and keys in file names (`"names"`). It replaces `duplicate-code`, `repeated-literal` and `unique-capture`: a config that still has one fails and says what to write, and `scripts/convert-config.ts` converts it. See MIGRATION.md.
- 5ac1536: Two new presets. `chaperone/cli`: only the files you name print, exit or read the environment, and `bin` points at a built file. `chaperone/npm-package`: the package ships its built files, builds them before packing, and says which Node it needs.

### Patch Changes

- 7ee7d29: Faster checks on large projects: line breaks are found only when a rule has something to report
- 94ca202: Faster checks, most of all the first one after a while: files are read at the same time, not one by one
- 915f24d: Faster checks on large projects: speed up repeated code and string scans, comment integrity, glob/pattern filtering, shared comment/import caching, and the tokenizer
- b381fb6: JSX in an attribute after another attribute (`<Row open={false} icon={<b>Hi</b>} />`) no longer throws off the rules that read code: what followed could be read as text.
- f22e9d1: Faster checks for projects with many patterns: one pass over a file tells which patterns can match in it, and only those run

## 0.15.0

### Minor Changes

- 027e4a0: chaperone check runs the rules in .chaperone.json and nothing else: it no longer runs TypeScript, ESLint and Prettier. Before upgrading, make sure your own scripts and CI run them (see "Coming from 0.14" in MIGRATION.md). `check --fix` only fixed through ESLint and Prettier: it now exits with code 2 and says what to run. `rules.typescript`, `rules.eslint` and `rules.prettier` still load, with a warning unless they are disabled. `chaperone baseline` removes the entries those tools left. The JSON report no longer has `runners` and `fixable`, and the library no longer exports `runAllTools`. A check without rules now says that nothing was checked.
- 1dc50e0: chaperone init also detects Biome, oxlint, oxfmt and typescript-eslint, by their config file or their package in package.json. It lists only the tools it found.

## 0.14.3

### Patch Changes

- 54abefb: A baselined file that gets worse now fails when its count rule has a custom message: file-contract maxLines, minLines and maxExports, and react-component-count. The baseline fingerprints the rule's own message, which has the count, and check still shows the custom message. Entries written by 0.14.2 or older still match, so an unchanged file keeps passing, but check reports them as not recording the count; run `chaperone baseline` to record it.

## 0.14.2

### Patch Changes

- 13e24dc: Prettier's results are read the same in CI as locally. With `CI=true` Prettier colours its output, which Chaperone couldn't read, so a repository with unformatted files failed with "Prettier exited with code 1 without reporting any file" instead of getting its warnings.

## 0.14.1

### Patch Changes

- c8c241f: Chaperone now stops when the process that started it exits without stopping it, such as a package manager sent SIGTERM on its own: it ends the tools it is running and exits with code 2. Windows is unchanged.
- 144f597: The note and errors for a legacy `chaperoneVersion` no longer say the version lives in package.json: they say it comes from the chaperone-cli devDependency (package.json or your workspace catalog), which is also true with a pnpm catalog.
- 9628352: Move the config schema to zod 4. Repositories on zod 4 no longer install a second copy of zod for Chaperone. Config diagnostics are unchanged.
- f2f1466: chaperone --version says where Chaperone runs from: npx, pnpm dlx or yarn dlx when it runs from a package-manager cache, global only for a global install, and the folder otherwise. It used to say "global" for all of them.

## 0.14.0

### Minor Changes

- 76d6c38: Remove `chaperone analyze` and the AI SDK. Chaperone no longer calls AI APIs: ask your coding agent to write rules from CLAUDE.md or AGENTS.md instead. `chaperone analyze` now exits with code 2 and says so; the `analyze`, `runAnalyze` and `formatAnalyzeResult` exports are gone. The package no longer depends on `ai` and `@ai-sdk/anthropic`, so installing it no longer brings in `@opentelemetry/api`, `swr` or a `react` peer. Configs with `aiInstructions`, `source` or `originalText` still load; those fields are not read.

## 0.13.0

### Minor Changes

- c5907c7: Chaperone ships on npm as chaperone-cli (the command is still `chaperone`), for Node 24 or later. Breaking for anyone installing it: versions from 0.13.0 on are npm-only; the GitHub-release binaries and install.sh stay for 0.12 and older. Install it per repository with `npm i -D chaperone-cli` (the lockfile pins the version) or globally with `npm i -g chaperone-cli`. See MIGRATION.md, "Moving to the npm package".
- dd1c295: The version a repository runs is the one its package.json and lockfile install. A global `chaperone` hands over to the repository's own node_modules/chaperone-cli when that is another version (CHAPERONE_IGNORE_PIN=1 runs the invoked one instead). A legacy `chaperoneVersion` in .chaperone.json that names another version stops the run with exit code 2 (`pinned-version-unavailable`); one that matches only asks to remove the field. `chaperone pin`, `chaperone default` and `chaperone cache` are retired (exit code 2, saying what to do instead), the machine default is no longer read, and `chaperone init` no longer writes `chaperoneVersion`.

## 0.12.1

### Patch Changes

- 883e4d7: An unexpected crash now exits with code 2 and prints `chaperone: <error>`. It used to be an unhandled rejection with exit code 1, which means "the check found errors", so a script that reads exit code 1 as a failed check no longer gets crashes there. `chaperone init` now reads a tsconfig.json with comments or trailing commas; before, such a file gave no settings. The repository is now linted with oxlint; apart from these two fixes, Chaperone behaves as in 0.12.0.

## 0.12.0

### Minor Changes

- 81bb2e1: Can change results: `file-pairing` now treats a file that `pair.from` matches as transformed even when `pair.to` maps it to itself, so a file can be its own companion. Before, such a file was reported as "Could not transform" (or with the rule's `message`). Those reports stop and the file is checked as its own companion; a baseline that recorded them now reports those entries as stale, and `chaperone baseline` removes them. Configs without self-mapping are unaffected, and existing baseline fingerprints are unchanged. The rest is new options, which change nothing until you use them:

  - `registered-in-map` reads an `exceptionsFile`: a JSON object mapping schema names to the reason they are not in the map. Listed names pass. A missing exceptions file, one that is not JSON or not an object, or a reason that is not a string, is a "Cannot check registration" rule-level error.
  - `file-contract` (`captureFromPath.transform`) and `file-pairing` (`pair.transform`) convert captures to pascal, camel, kebab or snake case, so a folder check can require `fan-stack.sb.ts` to sit in `FanStack/`. With `pair.transform`, the companion must exist with exactly that case, even on a filesystem that ignores case such as macOS's, so a wrong-case folder fails locally as it does on Linux CI. A `pair.transform` key naming a group that `pair.from` does not have is a configuration error.
  - A `command` rule with `"output": "results"` prints a JSON result list (`file`, `message`, optional `fingerprint`, `line`, `column`, `suggestion`). `check` and `baseline` treat each result like a native violation, so baselining one no longer hides the next, and a result's own `fingerprint` replaces the computed hash. Result paths are normalized relative to the project. A result list the command cannot produce, or a result outside the project, is a rule-level error, which keeps the rule's baseline entries unverified. `stdoutPattern`/`stderrPattern` cannot be combined with `"output": "results"`.

## 0.11.0

### Minor Changes

- 7538f8a: Baselines: legacy violations go in a committed `.chaperone-baseline.json` that only shrinks, so a project that adopts a rule fails only on what is new. Opt-in, and nothing has to migrate: `check` applies a baseline only when the file exists.

  - `chaperone baseline` records each violation by rule id, file and a fingerprint: a hash of the offending text (the regex match and the source line) and the message, with whitespace collapsed and line references left out, so a violation that moves stays baselined and one whose line is edited is new. Counts in messages are kept, so a count that changes is a new violation. Identical violations in a file share an entry with a `count`.
  - `chaperone check` applies the baseline when the file exists: only the violations it does not cover are results, counts and the exit code. Text and ai output show a `Baselined:` count, JSON a `baseline` object with `baselined`, `stale` and `unverified`. Entries that no longer occur are reported as stale. `--no-baseline` ignores the file.
  - Run again, `chaperone baseline` removes stale entries and adds nothing: it lists the new violations and exits 1 if one is an error. `--allow-growth` adds them and prints every entry it added. When the file is missing from the working tree but committed, it starts from the version at `HEAD`.
  - An entry whose tool was skipped, or a custom rule's entry in a file outside `--since`, is kept as "not verified" rather than stale. An invalid baseline file is exit code 2 (`"error": "invalid-baseline"` with `--format json`).
  - Rule-level errors (`ruleError: true`; `ruleError()` and `isRuleError()` are exported) are never baselined. While a rule reports one, its entries are not verified, and `chaperone baseline` exits 2 without writing.

- a43c43b: Two native rule types. `reserved-names` reads installed packages' export maps and declaration barrels and reports project file names, folder names, exported identifiers and React component declarations that reuse an exported name. Value exports are reserved by default (`includeTypes: true` adds types), with case sensitivity, exclusions and an allow list. `registered-in-map` reads schema names and map keys with the TypeScript compiler API, following local and imported object spreads, re-exports and path aliases; under `--since` it checks every schema, since a map change can break unchanged ones. Neither runs project or package code. Each "Cannot check…" result is a rule-level error, so it is never baselined. Existing rule types are unchanged, and TypeScript is loaded only when one of these rules runs.
