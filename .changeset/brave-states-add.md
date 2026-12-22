---
chaperone-cli: minor
---

New rule type layers: these parts of the project may use those parts ("mayUse"), and some only through their entry file ("modules"). It replaces import-boundary and public-api, which are removed: a config that uses one fails and says what to write. The findings are the same. See "Coming from 0.15" in MIGRATION.md, which has a script that converts a config.
