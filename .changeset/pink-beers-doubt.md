---
"chaperone": patch
---

Lint the repo with oxlint (a short list of type-aware rules, in bun run check and CI), and fix what it found: an unexpected crash now exits 2 instead of 1 (which means "the check found errors"), and chaperone init now reads tsconfig.json with comments and trailing commas.
