# @osdlc/package-checks

## [Unreleased]

## [0.12.0] - 2026-12-28

### Added

- 49bcdf2: `package-checks rust` checks that the stability markers in a crate's docs (`**Experimental.**`, `**Stability:** unstable` and `**Stability:** stable in 0.x`) and the `## Stability` section of its README name the same items. A crate without markers is not checked, unless that section still lists items. From code: `stabilityRs.stabilityProblems`, and `shapeRs.crateProblems` takes the crate's `sources`.
- 864f4e6: `package-checks ts-api [<package dir> ...]` checks that a breaking change to the API of a TypeScript package on npm comes with a breaking changeset. It compares the built type declarations of each entry point with the package's latest release on npm, through the TypeScript compiler API, and fails when an entry point, an export, a property, a method or an enum member is removed, an optional property becomes required, a function needs more arguments or takes fewer, or a type that callers pass in gains a required property, unless a changeset gives the package the breaking bump (minor before 1.0, major from 1.0) and has a `**Breaking:**` line. A private package, and one with no release on npm, is skipped. `apiBreaks`, `tsApiCheck` and the changeset helpers are exported too. `typescript` is now a dependency.

## [0.11.0] - 2026-12-25

### Added

- bb7e385: `package-checks affected-crates` picks the Rust crates a pull request changed and the crates that depend on them, and prints `any`, `all`, `crates` and cargo's `packages` flags. The new settings `rustShared`, `rustTooling` and `rustReads` say which files check every crate and which files outside a crate its tests read. From code: `pickCrates`, `readCrates`, `crateOutputs`, `changedLockedCrates` and `changedWorkspaceDependencies`.

  Changed: `affected` no longer checks every package when `pnpm-lock.yaml` changes. It compares the two lockfiles and picks the packages whose installed dependencies differ, and every package only when those of the root or of a package a `shared` pattern covers differ, or when the lockfiles cannot be compared, as when an entry is missing. `pick` takes them as `lockfileImporters`; `changedImporters` and `readLockfileImporters` compute them. `yaml` is a new dependency.

## [0.10.0] - 2026-12-25

### Changed

- ca3a531: Add `package-checks publish`, which finds every npm package and crate that needs a first release, shows the plan, checks the logins, asks, and publishes them. Add `package-checks logins`, which checks the npm, crates.io and GitHub logins and says how to fix a missing one.

  `first-release` waits when crates.io takes no more new crates and then goes on, and checks before it publishes that crates.io accepts the token and that `gh` is an admin of the repository. It makes the release tag only once the trusted publisher is added. `unpublished` lists crates that only need their release hold removed apart from those that need a first release.
- 37a53ad: A `## ` line inside a fenced code block no longer cuts the release notes `first-release` takes from the CHANGELOG, or stands in for the notes of another version.

  `unpublished` and `publish` leave out a crate whose `publish` list names only other registries, and `first-release` refuses it before it publishes. Before, `first-release` could send such a crate to the other registry.

  `first-release` always publishes to crates.io. It no longer follows a default registry set in cargo's configuration, and it takes a crate whose `publish` list has `crates-io` and another registry.
- 3e48f86: `package-checks ts` skips a private package. It is never published, so the published shape does not apply to it.
- Updated dependencies:
  - @osdlc/command-seam@0.16.3
  - @osdlc/typed-git@0.25.3

## [0.9.0] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.2
  - @osdlc/typed-git@0.25.2

### Fixed

- 1fc5ee4: checks that passed or failed a package wrongly, a `stage` re-run that failed, and wrong statements in the docs. Some packages that passed can fail now; those checks are marked.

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

## [0.8.0] - 2026-12-23

### Changed

- f529836: `package-checks layer-smoke` installs a layer's workspace dependencies, and theirs, from local tarballs, as `package-checks ts` does. It took them from npm, so it failed on a release that bumps a layer and its dependency together, before the new version of the dependency was published. Build the dependencies first. `appWorkspace` and `workspaceDependencies` are exported.

## [0.7.0] - 2026-12-23

### Changed

- 62450ce: Add `package-checks first-release <crate> ...`. It publishes the first version of a new crate from `origin/main`, adds its trusted publisher on crates.io, and creates its tag and GitHub release. `--dry-run` uploads nothing.
- 0379447: Add `package-checks unpublished`. It lists the npm packages and crates that still need their first release, and prints the `stage` and `first-release` commands for them. The new `unreleasedCrates` setting names crates that are never released.
- Updated dependencies:
  - @osdlc/command-seam@0.16.1
  - @osdlc/typed-git@0.25.1

## 0.6.0

### Minor Changes

- 1252556: Add the Nuxt layer shape. A package named in the new `nuxtLayers` setting is
  checked as a layer that ships source, with `nuxt`, `vue` and `@nuxt/ui` as
  peers, a `files` allow-list and `nuxt.config.ts` as `main`. The new
  `package-checks layer-smoke` command packs a layer and builds it in a scratch
  Nuxt app. Packages not in `nuxtLayers` are checked as before.

## 0.5.0

### Minor Changes

- 0e9386e: package-checks runs git through `@osdlc/typed-git`, a new dependency: the changed files `affected` reads, the paths `semver` checks for changes, the release tag it fetches as a baseline, and the `version.generated.ts` status check in `ts`. Paths with characters git quotes now read as they are. A tag fetch that fails prints one line saying why, in place of git's own output, and its progress is no longer shown. `engines.node` narrows to typed-git's `^22.22.2 || ^24.15.0 || >=26.0.0`.

### Patch Changes

- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/typed-git@0.25.0

## 0.4.1

### Patch Changes

- Updated dependencies [9c11a22]
  - @osdlc/command-seam@0.16.0

## 0.4.0

### Minor Changes

- 290a7c1: `package-checks ts` accepts a package's JSON Schemas, as S-package-shape-ts now allows. A schema export is any `exports` key or target under `./schemas/`, and it must be the plain `"./schemas/<name>.json": "./schemas/<name>.json"`: a target in another folder, a key outside `schemas/`, a target that is not the key, a pattern, a nested path or a conditions object fails the check. Every file the tarball ships under `schemas/` must be a `<name>.json` with that export, and every schema export must name a file the tarball ships. `shapeTs.schemaProblems` holds the check.

## 0.3.0

### Minor Changes

- 1a9e22a: `package-checks ts` accepts a library with Vue single-file components. When a package has a `.vue` file under `src/`, its `typecheck` script must be `vue-tsc --noEmit && vue-tsc -p tsconfig.build.json --noEmit`, because `tsc` cannot read a `.vue` file and would pass without checking the components. Every other package keeps `tsc --noEmit && tsc -p tsconfig.build.json --noEmit`. `shapeTs.TYPECHECK_VUE` holds the new script, and `shapeTs.scriptProblems` picks between the two from the file list it is given.

## 0.2.1

### Patch Changes

- 72ef5b8: `stage` runs `pnpm install` when `node_modules` is missing at the root or in the package and builds the package and its workspace dependencies before the placeholder publish, so a fresh clone stages in one command. A failure names the step that failed.
- Updated dependencies [6d37030]
  - @osdlc/command-seam@0.15.1

## 0.2.0

### Minor Changes

- 258384e: The exported `Families` type is now `Map<string, { implementations: string[]; readers: string[] }>`, where it was `Map<string, string[]>`. This changes what `readFamilies` returns and the `families` option of `pick`. A caller that builds a `Families` map by hand wraps each list as `{ implementations, readers: [] }`. `readers` are the libraries whose tests read a family's suite without being twins of the reference: a change under a suite or any implementation still runs them, but a change under one reader runs no other.

## 0.1.1

### Patch Changes

- Updated dependencies [e1a5941]
  - @osdlc/command-seam@0.15.0

## 0.1.0

### Minor Changes

- 1208616: The first release of `@osdlc/package-checks`: the package checks that osdlc/osdlc ran from `scripts/`, as a package any repository with the same layout can use.
  
  - The `package-checks` command: `ts` (pack each TypeScript package and check its shape, publint, Are The Types Wrong and a clean consumer), `rust` (the shape of every crate in the Cargo workspace), `semver` (a breaking change to a crate on crates.io sets its version), `affected` (the packages a pull request changed, and their dependents) and `stage` (a new package's placeholder on npm and its trusted publisher).
  - The defaults are osdlc's rules (`OSDLC`). `package-checks.json` at a repository's root changes the licence, licence files, author, base engine, folders, config packages, the catalog rule, the root lint config, extra shared paths for `affected`, crate twins with another name, and the npm scope `stage` accepts.
  - `stage` takes the trusted publisher's repository from the package's `repository.url`, so it works for any GitHub repository.
  - publint and Are The Types Wrong are dependencies, so a repository needs neither installed. Cargo manifests are read with `smol-toml`.
  - The checks are exported as functions over data (`shapeTs`, `shapeRs`, `pick`, `nextBreaking` and others), with `checkTsPackages`, `checkWorkspace` and `semverCheck` over a repository on disk.
  - ESM only, compiled JavaScript with `.d.ts`, Node 22 or newer. Licence `MIT OR Apache-2.0`.
