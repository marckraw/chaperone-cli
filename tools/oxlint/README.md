# oxlint

A short list of mostly type-aware rules, run beside the repo's other checks. Built to be copied to other repos as is.

| File | What it is |
| --- | --- |
| `../../.oxlintrc.json` | The config: every rule it runs is listed there, nothing comes from a preset or category. |
| `anti-slop/` | anti-slop's `require-safety-comment-for-type-assertion`, vendored (it has no npm package). See `anti-slop/UPSTREAM.md`. |
| `chaperone-results.ts` | Runs the project's oxlint (`node_modules/.bin/oxlint` in the working directory, the project root when Chaperone runs it) and prints its findings as a Chaperone `command` rule's results, so they are reported and baselined like native findings. Exits 2 when oxlint cannot lint, or exits non-zero without reporting a finding, so a crash is never a pass. |

**Limit of the SAFETY rule:** One `// SAFETY:` comment before a statement satisfies the rule for every assertion in that statement (it looks for a comment before the assertion, the statement holding it, or an `export` of that statement). It can't tell which assertion a comment explains, so a comment covering several must state what makes each of them true.

The rules and their options come from `@cloudflare/oxlint-config` 0.2.0; two of them (`no-chained-type-assertions`, `no-unknown-returns`) are loaded from `@nkzw/oxlint-config` 4.1.0, the config Cloudflare's builds on. Type information comes from `tsrs`: oxlint uses it in place of `oxlint-tsgolint` when it is installed.

## Copying it to another repo

1. Install, at exact versions: `oxlint`, `@oxlint/plugins` (same version as oxlint), `tsrs`, `@nkzw/oxlint-config`.
2. Copy `.oxlintrc.json` and `tools/oxlint/`. Fix the paths in `ignorePatterns` and `overrides.files` if tests or build output live elsewhere.
3. Add `"lint": "oxlint"` to `package.json`, and to `.chaperone.json` a rule like this one:

   ```json
   {
     "id": "oxlint",
     "type": "command",
     "severity": "error",
     "command": "node",
     "args": ["tools/oxlint/chaperone-results.ts"],
     "output": "results",
     "timeoutMs": 120000,
     "message": "oxlint"
   }
   ```

   With existing findings, `chaperone baseline` records them, and only new ones fail.
4. Have Node 22.18 or later on the PATH (CI: `actions/setup-node` with `node-version: 24`). tsrs starts with Node, and the vendored plugin is TypeScript.
