# Changesets

This folder stores release notes and semver intent for `chaperone-cli`.

## Workflow

1. Add a changeset in feature PRs:
   - `npx changeset`
2. Merge PRs to `master`.
3. The Changesets GitHub Action (`.github/workflows/release.yml`) opens/updates a version PR.
4. Merge the version PR.
5. The same workflow publishes the new version to npm with trusted publishing, and pushes its `v<version>` tag.
