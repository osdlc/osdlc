# Changelog

## Unreleased

- First version: `ts-packages-ci.yml` (the package pick, the conformance
  check and the `verify` matrix) and `ts-packages-release.yml` (the Version
  Packages pull request and the trusted-publishing release), moved out of
  osdlc/osdlc's `packages-ci.yml` and `packages-publish.yml`, which now call
  them.
- `ts-packages-release.yml` takes `ts-checks` (default `true`) and
  `package-globs` (default empty), so a workspace of packages with no code,
  such as osdlc/models, can call it. `ts-checks: false` skips the build and
  `package-checks ts`; `package-globs` names the package folders the pack job
  checks are on npm, in place of the `tsDir` of package-checks.json.
- The `verify` leg on `main-node` and the first OS also runs each package's
  `coverage` script, so the log shows its coverage summary. It only reports:
  a failure there does not fail the job.
- On a pull request, the same leg runs `package-checks ts-api` on the picked
  packages: a package on npm whose public API breaks fails unless a
  changeset gives it the breaking bump and has a `**Breaking:**` line. With
  an @osdlc/package-checks of 0.11.0 or before the step only warns;
  `ts-api: false` turns it off.
- `test.sh` checks the release workflow's "not on npm yet" step, and
  `ts-packages-test.yml` runs it on pull requests that touch it.
- `ts-packages-release.yml` publishes the versions not on npm yet on every
  push, also while changesets are pending, and opens or updates the Version
  Packages pull request only after that publish succeeded. Before, it
  published only when no changeset was pending, so a Version Packages merge
  that landed with newer changesets had its versions replaced by the next
  Version Packages pull request before they reached npm.
- A new `tag` job tags each published version on the commit that set it,
  not on the commit the publish ran on, unless the package changed between
  the two, and makes its GitHub release. The `publish` job no longer takes
  `contents: write`.
- The release notes and the Version Packages pull request body find an
  entry under a Keep a Changelog heading, `## [1.2.3] - <date>`, as well as
  under `## 1.2.3`.
- `test.sh` also checks the publish plan step, the tag step, the pull
  request body step and the CHANGELOG entry reader.
