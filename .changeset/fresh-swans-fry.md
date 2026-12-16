---
chaperone-cli: minor
---

Chaperone ships on npm as chaperone-cli (the command is still `chaperone`), for Node 24 or later. Breaking for anyone installing it: versions from 0.13.0 on are npm-only; the GitHub-release binaries and install.sh stay for 0.12 and older. Install it per repository with `npm i -D chaperone-cli` (the lockfile pins the version) or globally with `npm i -g chaperone-cli`. See MIGRATION.md, "Moving to the npm package".
