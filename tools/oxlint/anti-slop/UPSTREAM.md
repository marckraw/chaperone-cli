# Upstream

- Source: https://github.com/dmmulroy/anti-slop
- Commit: `63dbb09f73438e550a6991dc6d778f979ffbf183` (2026-11-20)
- Copied: `src/rules/require-safety-comment-for-type-assertion.ts`, unchanged. `index.ts` is ours: it registers only that rule.
- License: MIT, in `LICENSE` beside this file.

Only this rule is taken. The other rules our oxlint config runs come from `@nkzw/oxlint-config` (pinned in `package.json`), which is what `@cloudflare/oxlint-config` 0.2.0 builds on.

To update: diff the upstream file at a newer commit against `rules/`, take the change, and update the commit above. Keep `@oxlint/plugins` at exactly the same version as `oxlint`.
