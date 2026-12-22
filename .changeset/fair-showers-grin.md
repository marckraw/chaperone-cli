---
chaperone-cli: minor
---

regex rules and checkPatterns in forbidden-import skip comments in JavaScript and TypeScript files, so a comment may name what a rule forbids. For a rule about comments (TODO, @ts-ignore, a license header), set "in": "file": without it such a rule finds nothing, and Chaperone warns when the pattern starts with one of these. See "Coming from 0.15" in MIGRATION.md.
