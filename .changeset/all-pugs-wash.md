---
chaperone-cli: minor
---

A check remembers what it found, in node_modules/.cache/chaperone, and the next one looks only at the files that changed since. The report is the same. It is off on CI, and --no-cache turns it off. See MIGRATION.md.
