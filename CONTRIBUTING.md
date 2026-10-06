# Contributing

## Releases

CI checks and optional Claude review/fix workflows are documented in [`.github/actions.md`](.github/actions.md).

Package releases are handled by maintainers via Changesets and CI on `main`. Contributors should not need npm publish credentials for day-to-day work.

1. Add a changeset next to the package change: `yarn changeset`
2. Merge to `main`. CI opens a Version Packages PR or publishes when that PR lands.
