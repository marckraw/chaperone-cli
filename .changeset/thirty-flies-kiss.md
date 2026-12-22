---
chaperone-cli: minor
---

New rule type only-in: this code, or this import, belongs in these files and nowhere else. It replaces regex, forbidden-import, and forbiddenPatterns and mustNotImport in file-contract, which are removed: a config that uses one fails and says what to write. An import can be named ("lodash", "@tauri-apps/*") instead of written as a regex, and every place is reported instead of the first in each file. See "Coming from 0.15" in MIGRATION.md, which has a script that converts a config.
