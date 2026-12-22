---
chaperone-cli: minor
---

`layers`: the modules of one layer stay apart when the layer has `mayUse`, unless it names itself there. The presets `layered-architecture` and `react-layered` use it, so a feature can no longer import another feature. See MIGRATION.md.
