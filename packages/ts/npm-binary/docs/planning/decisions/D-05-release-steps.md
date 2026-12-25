---
id: D-05
type: decision
state: accepted
created: 2026-12-25
---

# D-05: The release steps around the npm packages live here

## Decision

- The steps a release script repeats beside the npm layout are exports of this
  package: the version and tag check, the build matrix, the release assets and
  checksums, the licence notices, packing, the install check and the Homebrew
  formula.
- They stay functions, as [D-01](D-01-launcher-and-platform-packages.md) says.
  No verb, command line or folder layout is imposed, and each works without the
  others.
- What they write is what osdlc/skillwright's release scripts write, byte for
  byte, except where a caller passes another value (`generatedBy` in the
  formula) and in the build matrix, which also has `binary`.
- The `cargo build` itself, install scripts, release notes and the choice of
  dist-tag stay in the product.
- The first publish is not here. `package-checks stage` in
  `@osdlc/package-checks` publishes placeholders and adds trusted publishers.
  It takes packages of a pnpm workspace only, so support for packages a script
  writes belongs there, not in a second copy of the npm calls.

## Why

- Three products had their own copy of these steps: skillwright, custom-house
  and agent-pants. A fix to one did not reach the others.
- They need the same `BinaryProduct` and platform list the npm packages do, so
  a second package would depend on this one for both. A new package would also
  need its own first publish.
- The parts left out differ between the three: compiler flags, what the notes
  say, and which releases go to which tag.

## Alternatives weighed

- A separate `@osdlc/release` package: see above.
- [dist](https://github.com/axodotdev/cargo-dist), which writes installers and
  formulas: it owns the whole release, as D-01 says of orchestrators.

## Consequences

- The package's name now says less than it does. The npm layout is still its
  centre, and the README lists the release steps apart.
- `RUST_PLATFORMS` names GitHub-hosted runners. A runner label that GitHub
  retires is a release of this package, or a product's own list.
