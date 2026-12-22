# The first public version is 0.1.2, and every export is experimental

## Decision

The first published version is 0.1.2. Every export is marked `@experimental`.

## Why

Two earlier versions, 0.1.0 and 0.1.1, were never published under any name. The package was private
as `model-schema`, and neither name was on npm. The version history of the source gives 0.1.2 as the
next version after those two, so the public version continues the line. The history is eight days
old and the format has changed in that time, so 1.0 would promise more than the package can keep.

One change in 0.1.1 narrowed the `Relation` and `Relations` types that a build emits. It is counted
as a feature. If it were counted as breaking, the first version would be 0.2.1.

## Consequences

- A minor release may break any export while the version is 0.x. The CHANGELOG lists each break.
- A test compares the README's list of experimental exports with the `@experimental` tags.
- To promote an export to stable, remove its tag and its name in the README, and add a CHANGELOG
  entry.
