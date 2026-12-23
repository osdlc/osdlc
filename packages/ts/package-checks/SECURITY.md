# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository: open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose
"Report a vulnerability".

Include the version, a short description, and steps to reproduce.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that
is the latest minor release.

## What to expect

This is a small project. We aim to reply within a week, tell you whether we
accept the report, and credit you in the release notes if you want that.

## What this library does that matters for security

- It runs other programs (`pnpm`, `npm`, `npx`, `node`, `tar`, `git`, `cargo`, `gh`) with argument
  arrays, not through a shell. On Windows a `.cmd` file, such as `npm` or `pnpm`, runs through
  `cmd.exe`, with each argument escaped. File names, versions and revisions are passed as arguments.
- Most commands run the repository's code. `ts` and `layer-smoke` run a package's own `pnpm pack`
  scripts, its built entry points, its smoke check or `nuxt build`, and what npm installs for it. `ts`
  installs with `--ignore-scripts`. `stage` runs the install and the build. `semver` and
  `first-release` compile crates, build scripts included. Run them only on a repository you trust.
- `stage` and `first-release` publish under the logins of the person who runs them. `first-release`
  reads the crates.io token from `CARGO_REGISTRY_TOKEN` or from cargo's credentials file, and sends it
  only to crates.io. It prints and stores no token. `stage` leaves the npm login to npm.
- It works in temporary folders and removes them. In the checkout, `stage` installs and builds the
  package, writes the placeholder version to `package.json` and puts the file back after packing.
  `first-release` fetches `main` and builds in the checkout's `target` folder, and `semver` can fetch a
  release tag.
