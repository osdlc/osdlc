---
"@osdlc/package-checks": minor
---

Fixed: checks that passed or failed a package wrongly, a `stage` re-run that failed, and wrong statements in the docs. Some packages that passed can fail now; those checks are marked.

- `stage` leaves a package that already has a trusted publisher as it is. It read npm's answer as a list, so it tried to add the publisher again and failed. When npm cannot list the publishers, which can need a one-time password, `stage` says so and looks again after a failed add.
- The README of `@x/ui` must show the install of `@x/ui`. That of `@x/ui-kit` passed too. The same holds for `cargo add`. (Can newly fail.)
- `@types/bun` fails in every dependency field, not only `devDependencies`. A script that runs bun in `sh -c "bun …"` or before a `;`, the `bun-types` name in a tsconfig, and a `paths` target that is absolute or leaves the package through `${configDir}` fail too. (Can newly fail.)
- `ts` no longer imports a subpath that `exports` closes with `null`.
- A `## ` line inside a fenced block that holds another fence no longer ends, hides or stands in for a README section. (Can newly fail.) READMEs and changelogs with CRLF line ends are read.
- A comment after `catalog:` in `pnpm-workspace.yaml` no longer hides the catalog. (Can newly fail.)
- A config package whose `exports` is `null` fails, as one without `exports` does. (Can newly fail.)
- `ts` names a package that did not pack and is not among the checked ones. A package that depends on it installs it from npm.
- `rust` reads globs in the workspace `members`, names a nested crate by its own folder, and takes a `publish` list without `crates-io` as it takes `publish = false`.
- `tsDir`, `rustWorkspace` and `families` may start with `./` or end with `/`. With either, `affected` picked no package.
- `githubRepository` reads a URL with a trailing slash, a `/tree/<branch>` path or a user name, and a shorthand with `#<ref>`.
- `semver` says when a crate is skipped because crates.io has only yanked versions and pre-releases.
- `ts`, `layer-smoke`, `semver` and `affected` exit 2 on an option. They read it as a folder or a revision.
