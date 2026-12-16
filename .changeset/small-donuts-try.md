---
chaperone-cli: minor
---

The version a repository runs is the one its package.json and lockfile install. A global `chaperone` hands over to the repository's own node_modules/chaperone-cli when that is another version (CHAPERONE_IGNORE_PIN=1 runs the invoked one instead). A legacy `chaperoneVersion` in .chaperone.json that names another version stops the run with exit code 2 (`pinned-version-unavailable`); one that matches only asks to remove the field. `chaperone pin`, `chaperone default` and `chaperone cache` are retired (exit code 2, saying what to do instead), the machine default is no longer read, and `chaperone init` no longer writes `chaperoneVersion`.
