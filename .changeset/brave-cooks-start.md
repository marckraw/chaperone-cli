---
chaperone-cli: minor
---

Add `files`, one rule for what a file needs next to it, what it must have in it, how long it may be, and where nothing belongs any more. It replaces `file-pairing`, `file-contract` and `retired-path`: a config that still has one fails and says what to write, and `scripts/convert-config.ts` converts it. An exact file must exist now. See MIGRATION.md.
