# S-package-shape-rs: Package shape, Rust

## Purpose

Every Rust crate under `packages/rust/` has the same shape, so the crates
publish to crates.io the same way and a shared change reaches all of them from
the workspace. This standard says what that shape is.

## Rule

A crate is a member of the Cargo workspace in `packages/rust/Cargo.toml`, and
only crates listed in its `members` are checked. A
published crate (the default) keeps all of these:

- **Shared fields from the workspace.** `edition`, `rust-version`, `license`
  and `repository` are written `<key>.workspace = true`, and the crate sets
  `[lints] workspace = true`. The workspace holds the values, so the MSRV and
  the lints change in one place.
- **Name and description.** `name` is the directory name. `description` is not
  empty.
- **Discoverable on crates.io.** `readme = "README.md"`, and `keywords` (at
  most five, the crates.io limit) and `categories` are not empty.
- **A package list that ships the docs.** `include` has an entry under `src/`
  (such as `src/**/*.rs`), and lists `README.md`, `CHANGELOG.md`, `LICENSE-MIT`
  and `LICENSE-APACHE`. It may list more, such as tests and fixtures. `cargo
package` in CI builds the crate from that list.
- **The same files.** The crate directory holds `README.md`, `CHANGELOG.md`,
  `LICENSE-MIT`, `LICENSE-APACHE`, `src/` and `examples/`.
- **The same README and CHANGELOG.** `README.md` starts `# <name>`, has an
  `## Install` section that shows `cargo add <name>`, and a `## License`
  section that names MIT and Apache. `CHANGELOG.md` starts `# Changelog`, as
  release-plz writes it.
- **Stability markers that match the README.** Markers are optional. A crate
  that uses them keeps them in step with the `## Stability` section of its
  `README.md`:
  - An item that may change outside a breaking release says
    `**Experimental.**` or `**Stability:** unstable` in its docs. The section
    lists exactly those items as bullets, under a line that says
    "experimental" or "unstable" and ends with a colon.
  - An item that is stable says `**Stability:** stable in 0.x`. When one item
    does, every public item carries a marker, and the section names each
    stable one. A `**Stability:**` line in other words, such as `follows
    serde_json 1.x`, is a marker too, and the section names that item as well.

A crate with `publish = false`, or with a `publish` list that leaves out
`crates-io`, does not go to crates.io. It keeps the code-health
subset: the workspace fields and `[lints]`, `name`, `description`, the two
licence files and `src/`. It needs no README, CHANGELOG, examples, keywords,
categories or `include`.

## Enforcement

[`@osdlc/package-checks`](../../../packages/ts/package-checks/README.md)
holds the checks, as functions over data that `package-checks rust` reads
from `packages/rust/`. It takes the crate list from `members` in
`packages/rust/Cargo.toml`. Its tests check the rules and run them over every
crate in this repository.

```sh
pnpm run check:crates
```

CI runs the check in the `lint` job of `.github/workflows/rust-ci.yml`. The
job also runs when a change touches `packages/ts/package-checks/`.

## Exemptions

A crate that `publish` keeps off crates.io is checked against the code-health
subset above only. Most such crates are held until their first release and then
keep the whole shape. `yaml-splice/compare`, a comparison tool that is never
released, is not a member of the workspace, so it is not checked.

No other crate is exempt.
