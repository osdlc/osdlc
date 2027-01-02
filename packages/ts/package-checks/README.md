# @osdlc/package-checks

Checks for a repository of TypeScript packages and Rust crates, as
osdlc/osdlc keeps them:

- **`ts`** packs each TypeScript package the way it will be published and
  checks the tarball: the package shape, publint, Are The Types Wrong, and a
  clean consumer that installs the tarball, loads every entry point and runs
  the package's smoke check.
- **`rust`** checks the shape of every crate in the Cargo workspace, and that a
  crate's stability markers and its README agree.
- **`semver`** checks that a breaking change to a crate on crates.io also sets
  its new version.
- **`ts-api`** checks that a breaking change to the API of a TypeScript
  package on npm comes with a breaking changeset.
- **`affected`** picks the packages a pull request changed, plus the ones that
  depend on them, for CI.
- **`affected-crates`** picks the crates a pull request changed, plus the ones
  that depend on them, for CI.
- **`stage`** publishes a new package's placeholder to npm and adds its
  trusted publisher, which CI needs before it can publish the package.
- **`first-release`** publishes a new crate's first version to crates.io and
  adds its trusted publisher, which CI needs before it can publish the crate.
- **`publish`** finds every library that needs a first release, on npm and
  crates.io, and publishes it.
- **`logins`** checks the npm, crates.io and GitHub logins that `stage` and
  `first-release` need. Both also check their own before they publish.
- **`unpublished`** lists what `publish` would find, and publishes nothing.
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
`ts-api` needs npm and tar;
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
package-checks ts-api packages/ts/a          # built packages; every one with no arguments
EVENT=pull_request package-checks affected HEAD^1 HEAD
EVENT=pull_request package-checks affected-crates HEAD^1 HEAD
package-checks logins                       # are you logged in to all three
package-checks unpublished                  # which libraries need a first release
package-checks publish --dry-run            # show the plan and build it
package-checks publish                      # publish them all
package-checks stage --dry-run packages/ts/new-lib
package-checks first-release --dry-run new-crate
```

- `ts` checks the packages named, or all of them. It packs every package
  first, so a package's workspace dependencies install from local tarballs in
  the clean consumer, not from npm. Each page in a package's `docs/guide/`
  must have a `title` in its frontmatter.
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
- `ts-api` checks each package named, or all of them, against its highest
  release on npm (pre-releases such as `0.0.1-stage` do not count). A
  private package, or one with no release, is skipped. A package passes at
  once when its version is already the breaking bump over that release, or
  when a changeset in `.changeset/` gives it the breaking bump (minor before
  1.0, major from 1.0) and has a line that starts with `**Breaking:**`.
  Otherwise it downloads the release and compares its type declarations
  with the built package's, entry point by entry point, and fails listing
  each breaking change. It writes a table to `$GITHUB_STEP_SUMMARY` when
  that is set. See [What `ts-api` counts as breaking](#what-ts-api-counts-as-breaking).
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
  worktree, so the checkout is not read or changed. It refuses a crate whose
  `publish` list names only other registries. It drops `publish = false`
  there, checks each crate's shape, asks, and runs one `cargo publish` for all
  of them, always to crates.io. Then it adds each crate's trusted publisher (`--workflow`, default
  `release-plz.yml`; `--environment`, default `crates-io`) and creates the tag
  and GitHub release `<crate>/v<version>` with the CHANGELOG section as its
  notes. A step already done is skipped. crates.io takes five new crates at
  once, then one every ten minutes: with more, it waits and goes on by itself.
  `--yes` does not ask. The token is
  `CARGO_REGISTRY_TOKEN` or the one `cargo login` stored, with the scopes
  `publish-new` and `trusted-publishing`. A dry run needs neither the token
  nor `gh`.
- `logins` prints one line for each login and exits 1 when one is missing, with
  the fix. npm: `npm whoami` works. crates.io: the token is accepted and has the
  `trusted-publishing` scope; the `publish-new` scope cannot be checked without
  publishing. GitHub: `gh` is an admin of the `origin` repository, which the
  release tag needs. `stage` checks npm and `first-release` checks the other two
  before they publish; with `--dry-run` they only say what is missing.
- `unpublished` compares the checkout with npm and crates.io, with no login,
  and publishes nothing. A package needs a first release when npm lacks it or
  has only its placeholder. A crate needs one when crates.io lacks it, or has it
  while it is held back from CI and has no release tag, which means its setup is
  not finished. Crates that only need their hold removed, and versions that CI
  publishes, are listed apart. A crate whose `publish` list names only
  other registries is left out. It needs pnpm, cargo and git.
- `publish` shows the plan, checks the logins the plan needs, asks once, and runs
  `stage` and `first-release` for everything `unpublished` finds. The real
  version of an npm package comes only from the publish workflow, with
  provenance, so after `stage` it looks at the last run of
  `packages-publish.yml` on `main` and starts it again when it failed or was
  cancelled. `--yes` does not ask. What is done is skipped, so it can be stopped
  and run again.

The exit code is 0 when everything passes, 1 on a problem, and 2 on a bad
command line.

### What `ts-api` counts as breaking

It compares names, optional marks and argument counts, with the TypeScript
compiler API:

- an entry point or an export removed;
- an export that is no longer a value, or no longer a type;
- a property, method, static member or enum member removed (private members
  do not count);
- an optional property made required;
- a function, method or constructor that needs more arguments, or takes
  fewer;
- a public member made private or protected;
- a new required property on an interface or type alias that an exported
  function, constructor or method takes as a parameter, or that such a type
  holds. A type the library only returns may gain properties, and so may one
  a caller's own callback or interface receives.

It does not compare the types themselves, so a narrowed parameter, return
or union type, or a changed property type, passes. A new required property
behind `Partial`, `Omit` or `Pick` passes too, and so does the removal of a
module that only a `*` pattern of `exports` exposed. When the library takes
an interface as a parameter, a caller may implement it, so what its methods
take is not checked, even if the library also returns it. A function field
of a class counts as taking its parameters. A package whose `exports` has
only patterns is skipped. Reviewers still check those.

```
@osdlc/lib (packages/ts/lib) has breaking changes against 0.4.2 on npm:
  - @osdlc/lib: Options.retries is now required
  - @osdlc/lib/plugin: definePlugin is removed
Add a changeset that gives @osdlc/lib a minor bump, with a `**Breaking:**` line that says what changed and what replaces it.
```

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

## Stability markers

`rust` compares the stability markers in a published crate's `src/` with the
`## Stability` section of its README. A crate without markers is not checked,
unless that section still lists items: a `Stable in 0.x:` paragraph, or
experimental items that no source file calls experimental or unstable.

```rust
/// **Stability:** stable in 0.x.
pub struct Tokens;

impl Tokens {
    /// **Experimental.** The label is not read yet.
    pub fn with_label() {}
}
```

```md
## Stability

Stable in 0.x: `Tokens`.

These items are experimental and may change in a patch release:

- `Tokens::with_label`
```

- `**Experimental.**` and `**Stability:** unstable` mean the same. As
  `//! **Stability:** unstable` it covers a module and its sub-modules, listed by its file name.
  `**Experimental**:` and `**Stability:** experimental` are reported as misspelt.
- The experimental items are the names that open the bullets of a list whose
  introduction says "experimental" or "unstable" and ends with a colon. They
  and the marked items must be the same.
- Once one item is marked `**Stability:** stable in 0.x`, every public item
  needs a marker, and the section names each stable one. A `**Stability:**` line
  in other words, such as `follows serde_json 1.x`, is a marker too, and the
  section names that item as well. A paragraph that
  starts `Stable in 0.x:` must name exactly those, in its text or in the bullets
  under it. A re-export of one marked item needs no marker of its own.
- Items match by their last path segment, and a macro is written `name!`.

From code it is `stabilityRs.stabilityProblems(readme, sources)`.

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
at run time. A `rustReads` crate or a `rustTooling` package that does not
exist is an error.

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
  apiBreaks,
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

// The breaking changes between two built packages, one line each.
apiBreaks('/tmp/lib-0.4.2/package', 'packages/ts/lib')

// The packages a change touches, and their dependents.
pick({ event: 'pull_request', files: ['packages/ts/lib/a.ts'], manifests: readWorkspace(root, settings), settings })

// The crates a change touches, and their dependents.
pickCrates({ event: 'pull_request', files: ['packages/rust/lib/src/lib.rs'], crates: readCrates(root, settings), settings })
```

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
