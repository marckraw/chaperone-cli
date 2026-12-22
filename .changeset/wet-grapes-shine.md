---
chaperone-cli: minor
---

Add `no-repeats`, one rule for what must not be there twice: copied code (`"of": "code"`), strings (`"strings"`) and keys in file names (`"names"`). It replaces `duplicate-code`, `repeated-literal` and `unique-capture`: a config that still has one fails and says what to write, and `scripts/convert-config.ts` converts it. See MIGRATION.md.
