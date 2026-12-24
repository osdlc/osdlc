# `Evidence` is declared here and compared with system-model's

## Decision

This package keeps its own `Evidence` interface. `@osdlc/system-model` is a dev dependency, and a
type test, `tests/evidence.test.ts`, fails the typecheck when the two shapes differ.

## Why

A tool that reads both models passes evidence from one to the other, so the two types must stay the
same. Two ways would do that: re-export the type from `@osdlc/system-model`, or compare the two in a
test.

A re-export adds no runtime code, but the published types would then need `@osdlc/system-model` to
resolve, so it would have to be a regular dependency. That costs more than four fields are worth:

- Everyone who installs this package would also install the detection library and its dependencies,
  which include a git client, a YAML parser and a TOML parser. `@osdlc/system-model-views` uses this
  package and runs in a browser.
- This package would have to narrow its Node range from `>=22` to the range of
  `@osdlc/system-model`.
- While `@osdlc/system-model` is 0.x, each of its minor releases would bring a release of this
  package with no change of its own.

## Consequences

- A change to `Evidence` in either package changes the other in the same pull request. CI also checks
  this package, and the packages that depend on it, when only `@osdlc/system-model` changes, because
  it counts dev dependencies.
- The test compares shapes, not doc comments.
- A change to `Evidence` reaches npm in two releases, one for each package. Until both are out, the
  published types differ.
- Reopen this if this package needs more than one type from `@osdlc/system-model`.
