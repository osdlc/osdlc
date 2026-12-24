# The first public version is 0.1.0, every export is experimental, and the version is the schema

## Decision

The first published version is 0.1.0. Every export is marked `@experimental`. The version is the
version of the schema: `package.json`, `src/pack.yaml` and `src/generated/pack.json` carry the same
one, and a test checks it.

## Why

The package was private in the source repository, with version 0.1.0 and no earlier public name.
The history is eight days old, so 1.0 would promise more than the pack can keep. A pack that
`requires` this one checks the version in `pack.json`, so the three files must not drift.

## Consequences

- A minor release may break any export while the version is 0.x. The CHANGELOG lists each break.
  The README lists what counts as breaking.
- The generated `./types` module is tagged `@experimental` in its module comment. The `pack-schema`
  emitter does not tag each generated interface. Tagging them is a follow-up there.
- `pnpm run check:release` compares `pack.json` with the published one through `pack-schema diff`.
  CI runs it, so a release whose bump is too small for the schema change fails.
