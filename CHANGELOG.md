# chaperone-cli

## 0.13.0

### Minor Changes

- c5907c7: Chaperone ships on npm as chaperone-cli (the command is still `chaperone`), for Node 24 or later. Breaking for anyone installing it: versions from 0.13.0 on are npm-only; the GitHub-release binaries and install.sh stay for 0.12 and older. Install it per repository with `npm i -D chaperone-cli` (the lockfile pins the version) or globally with `npm i -g chaperone-cli`. See MIGRATION.md, "Moving to the npm package".
- dd1c295: The version a repository runs is the one its package.json and lockfile install. A global `chaperone` hands over to the repository's own node_modules/chaperone-cli when that is another version (CHAPERONE_IGNORE_PIN=1 runs the invoked one instead). A legacy `chaperoneVersion` in .chaperone.json that names another version stops the run with exit code 2 (`pinned-version-unavailable`); one that matches only asks to remove the field. `chaperone pin`, `chaperone default` and `chaperone cache` are retired (exit code 2, saying what to do instead), the machine default is no longer read, and `chaperone init` no longer writes `chaperoneVersion`.
