# @osdlc/package-checks

Checks for a repository of TypeScript packages and Rust crates, as
osdlc/osdlc keeps them:

- **`ts`** packs each TypeScript package the way it will be published and
  checks the tarball: the package shape, publint, Are The Types Wrong, and a
  clean consumer that installs the tarball, loads every entry point and runs
  the package's smoke check.
- **`rust`** checks the shape of every crate in the Cargo workspace.
- **`semver`** checks that a breaking change to a crate on crates.io also sets
  its new version.
- **`affected`** picks the packages a pull request changed, plus the ones that
  depend on them, for CI.
- **`affected-crates`** picks the crates a pull request changed, plus the ones
  that depend on them, for CI.
- **`stage`** publishes a new package's placeholder to npm and adds its
  trusted publisher, which CI needs before it can publish the package.
- **`first-release`** publishes a new crate's first version to crates.io and
  adds its trusted publisher, which CI needs before it can publish the crate.
- **`unpublished`** lists the libraries that still need `stage` or
  `first-release`, and prints the two commands with every one of them named.
- **`config <key>`** prints one setting from `package-checks.json`, with the
  default filled in, for a workflow step that needs it.

The rules are the standards
[S-package-shape-ts](https://github.com/osdlc/osdlc/blob/main/docs/planning/standards/S-package-shape-ts.md)
and
[S-package-shape-rs](https://github.com/osdlc/osdlc/blob/main/docs/planning/standards/S-package-shape-rs.md).
A repository changes the parts that differ in `package-checks.json`.

## Install

```sh
npm install --save-dev @osdlc/package-checks
# or
pnpm add -D @osdlc/package-checks
```

Node `^22.22.2`, `^24.15.0` or `>=26.0.0`. ESM only. publint and Are The Types
Wrong come with the package. `ts` needs pnpm, npm and tar on the PATH, and git
for a package with a `stamp-version` script; `layer-smoke` needs pnpm; `rust`
needs nothing else; `affected` needs git; `semver` needs git, cargo and
[cargo-semver-checks](https://github.com/obi1kenobi/cargo-semver-checks);
`stage` needs pnpm, npm (it runs a pinned npm through `npx`) and an npm
login; `first-release` needs git, cargo, tar, the `gh` CLI logged in, and a
crates.io token.

## The layout it reads

```
package.json, pnpm-workspace.yaml   a pnpm workspace; its catalog is read
package-checks.json                 optional settings (below)
.oxlintrc.json                      the one lint config every package uses
packages/ts/<name>/                 one TypeScript package each
packages/rust/Cargo.toml            the Cargo workspace; its members are checked
packages/conformance/families.json  library families, read by `affected`
```

## The command

Run each command at the repository root. `layer-smoke` runs anywhere: it takes
the layer's folder, or uses the one it runs in.

```sh
pnpm run build                              # ts packs dist/, so build first
package-checks ts                           # every package
package-checks ts packages/ts/a packages/ts/b
package-checks layer-smoke packages/ts/a-layer
package-checks rust
package-checks semver packages/rust/Cargo.toml HEAD^1
EVENT=pull_request package-checks affected HEAD^1 HEAD
EVENT=pull_request package-checks affected-crates HEAD^1 HEAD
package-checks unpublished                  # which libraries need the next two
package-checks stage --dry-run packages/ts/new-lib
package-checks first-release --dry-run new-crate
```

- `ts` checks the packages named, or all of them. It packs every package
  first, so a package's workspace dependencies install from local tarballs in
  the clean consumer, not from npm.
- `layer-smoke` packs a Nuxt layer, installs the tarball in a scratch Nuxt app
  that `extends` it, and runs `nuxt build`. The layer's workspace dependencies,
  and theirs, install from local tarballs too, so build them first. A layer's
  `smoke` script is this command. A package in `nuxtLayers` is checked against
  the layer shape: source ships, `nuxt`, `vue` and `@nuxt/ui` are peers, `files`
  is an allow-list that lists `nuxt.config.ts`, and the tarball has no tests or
  stories.
- `semver` runs `cargo semver-checks` on each crate that is on crates.io and
  changed since the base revision, and fails naming the version to set. It
  writes a table to `$GITHUB_STEP_SUMMARY` when that is set.
- `affected` reads `EVENT`. On `pull_request` it picks from the diff;
  otherwise, when a shared file changed, or when the diff fails, it picks every
  package. It prints `packages`, `filter`, `build`
  and `dirs`, and appends them to `$GITHUB_OUTPUT` when that is set.
- `affected-crates` does the same for the Cargo workspace, and prints `any`,
  `all`, `crates` and `packages`. [What a change picks](#what-a-change-picks)
  has the rules of both.
- `stage` runs `pnpm install` when `node_modules` is missing at the root or in the package, builds the
  package and its workspace dependencies, then publishes `0.0.1-stage` under the `stage` tag and runs
  `npm trust github` with the repository from the package's `repository.url`
  and `--workflow` (default `packages-publish.yml`). A step already done is
  skipped. npm can refuse to list a trusted publisher without a one-time password; then `stage` tries to
  add it, and looks again when that fails.
- `first-release` releases the named crates from `origin/main`, in a temporary
  worktree, so the checkout is not read or changed. It drops `publish = false`
  there, checks each crate's shape, asks, and runs one `cargo publish` for all
  of them. Then it adds each crate's trusted publisher (`--workflow`, default
  `release-plz.yml`; `--environment`, default `crates-io`) and creates the tag
  and GitHub release `<crate>/v<version>` with the CHANGELOG section as its
  notes. A step already done is skipped. crates.io takes five new crates at
  once, then one every ten minutes: with more, the publish stops partway, and
  the same command run again after about an hour goes on. `--yes` does not ask. The token is
  `CARGO_REGISTRY_TOKEN` or the one `cargo login` stored, with the scopes
  `publish-new` and `trusted-publishing`. A dry run needs neither the token
  nor `gh`.
- `unpublished` compares the checkout with npm and crates.io, with no login,
  and publishes nothing. A package needs `stage` when npm lacks it or has only
  its placeholder. A crate needs `first-release` when crates.io lacks it, or has
  it while it is still held back from CI. New versions of other libraries are
  listed as left to CI. It needs pnpm and cargo.

The exit code is 0 when everything passes, 1 on a problem, and 2 on a bad
command line.

## Settings

`package-checks.json` at the repository root is optional. Every key is
optional; the defaults are osdlc's rules (`OSDLC`).

```json
{
  "configPackages": ["tsconfig", "prettier-config"],
  "shared": ["^\\.github/workflows/packages-ci\\.yml$"],
  "rustTwinNames": { "gfm-pipe-table": "gfm-table" }
}
```

| Key              | Default                              | What it sets                                                          |
| ---------------- | ------------------------------------ | --------------------------------------------------------------------- |
| `license`        | `MIT OR Apache-2.0`                  | The licence every package declares and its README names               |
| `licenseFiles`   | `["LICENSE-MIT", "LICENSE-APACHE"]`  | The licence files every package keeps and its README links            |
| `author`         | `sksizer`                            | The `author` every package.json names; `null` for no rule             |
| `baseEngine`     | `>=22`                               | The widest `engines.node` a package may declare                       |
| `tsDir`          | `packages/ts`                        | The TypeScript packages' folder                                       |
| `configPackages` | `[]`                                 | Packages that ship config and no code, by folder name                 |
| `nuxtLayers`     | `[]`                                 | Packages that are Nuxt layers, by folder name                         |
| `catalog`        | `true`                               | A dependency the pnpm catalog pins must be written `catalog:`         |
| `rootLintConfig` | `.oxlintrc.json`                     | The root lint config; a package may not keep its own. `null`: no rule |
| `rustWorkspace`  | `packages/rust`                      | The Cargo workspace folder                                            |
| `families`       | `packages/conformance/families.json` | The conformance registry `affected` reads                             |
| `shared`         | `[]`                                 | More path patterns that make `affected` pick every package            |
| `rustTwinNames`  | `{}`                                 | A crate whose TypeScript twin has another folder name                 |
| `rustShared`     | `[]`                                 | Path patterns that make `affected-crates` pick every crate            |
| `rustTooling`    | `[]`                                 | Packages the crate checks run, by folder name                         |
| `rustReads`      | `{}`                                 | A path prefix to the crates whose tests read files under it           |
| `unreleasedCrates` | `[]` | Crates that are never released; `unpublished` and `first-release` leave them out |
| `scope`          | `@osdlc`                             | The npm scope `stage` accepts and `unpublished` lists; `null` for any |

## What a change picks

Both picks start from the files a pull request changed, add what depends on
them, and fall back to everything when they cannot tell.

`affected` picks a package when a file under it changed, under its Rust twin
(`packages/rust/<name>/`, or the crate `rustTwinNames` maps to it), or under
the suites or another implementation of its conformance family. It then adds
every package that depends on a picked one. A change to a shared file picks
every package: the root `package.json`, `pnpm-workspace.yaml`, `.npmrc`,
`.oxlintrc.json`, `.changeset/config.json`, `package-checks.json`, the family
registry, and the `shared` patterns.

`affected-crates` picks a crate when a file under it changed, under the suites
of a family it implements or reads, or under a `rustReads` prefix that names
it. It then adds every crate of the workspace that depends on a picked one.
A change picks every crate when it is to a file of the Cargo workspace folder
outside every crate, to the family registry, to a file a `rustShared` pattern
matches, or to a `rustTooling` package or a workspace package it depends on
at run time.

```json
{
  "rustShared": ["^\\.github/workflows/rust-ci\\.yml$", "^package\\.json$"],
  "rustTooling": ["package-checks", "conformance-suites"],
  "rustReads": { "packages/ts/typed-gh/tests/gh-releases/": ["typed-gh"] }
}
```

Three files that every package or crate builds from are compared at the two
ends of the diff, so a change to one picks only what it reaches:

- `pnpm-lock.yaml` picks the packages whose importer entry differs, or a
  snapshot their dependencies reach. It picks every package and every crate
  when the root's do, every package when those of a package a `shared` pattern
  covers do, and every crate when a `rustTooling` package's do.
- `Cargo.lock` picks the crates whose own entry differs, or a package they
  reach.
- The workspace `Cargo.toml` picks the crates that take a
  `[workspace.dependencies]` entry that differs. A new member picks nothing
  more than its own folder does.

Each falls back to everything when the two ends cannot be compared that way:
a lockfile that is not pnpm's version 9 or has an entry missing, a change to
the lockfile's settings or overrides, another Cargo.lock version, a member
taken out of the workspace, or a change to `[workspace.package]`, the lints or a profile.

On any event but `pull_request`, `affected` picks every package.
`affected-crates` picks every crate, or none: none when it is given a base and
the diff from it picks no crate, so a push that touches no crate can skip the
Rust jobs.

Neither pick sees a file a test reads from outside its package or crate,
unless a rule above names it. List such a folder in `rustReads`, or in
`shared` to check every package.

## From code

```ts
import {
  checkTsPackages,
  loadConfig,
  pick,
  pickCrates,
  readCrates,
  readWorkspace,
  shapeTs,
} from '@osdlc/package-checks'

const root = process.cwd()
const settings = loadConfig(root)
process.exitCode = checkTsPackages(root, [], settings)

// The checks are functions over data.
shapeTs.readmeProblems('@acme/lib', '# @acme/lib\n')

// The packages a change touches, and their dependents.
pick({ event: 'pull_request', files: ['packages/ts/lib/a.ts'], manifests: readWorkspace(root, settings), settings })

// The crates a change touches, and their dependents.
pickCrates({ event: 'pull_request', files: ['packages/rust/lib/src/lib.rs'], crates: readCrates(root, settings), settings })
```

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
