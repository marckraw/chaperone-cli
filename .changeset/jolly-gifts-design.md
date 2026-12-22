---
chaperone-cli: minor
---

chaperone check runs the rules in .chaperone.json and nothing else: it no longer runs TypeScript, ESLint and Prettier. Before upgrading, make sure your own scripts and CI run them (see "Coming from 0.14" in MIGRATION.md). `check --fix` only fixed through ESLint and Prettier: it now exits with code 2 and says what to run. `rules.typescript`, `rules.eslint` and `rules.prettier` still load, with a warning unless they are disabled. `chaperone baseline` removes the entries those tools left. The JSON report no longer has `runners` and `fixable`, and the library no longer exports `runAllTools`. A check without rules now says that nothing was checked.
