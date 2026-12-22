---
chaperone-cli: minor
---

Add `package-json`, one map for what `package.json` must say: a field is there (`true`), is not (`false`), is exactly a text, or matches a regex between slashes. It replaces the three lists of `package-fields`: a config that still has it fails and says what to write, and `scripts/convert-config.ts` converts it. See MIGRATION.md.
