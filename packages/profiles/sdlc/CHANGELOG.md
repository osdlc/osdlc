# @osdlc/corpus-profile-sdlc

## [Unreleased]

## [0.2.1] - 2026-12-28

### Changed

- 31ebdb2: The corpus README says how a rule reads a property that a value leaves out: by the property's default in the pack.

## [0.2.0] - 2026-12-08

### Minor Changes

- ea5311a: Breaking: the profile's types move to `_schema/`, the layout corpus-schema now asks for, and each says `x-abstract: true`, since a profile holds no records. A corpus that extends the profile needs a validator that reads `_schema/`: `@osdlc/corpus-schema` 0.9 or later. Its own schema files move too, with `corpus-schema migrate`.

## 0.1.0

### Minor Changes

- e54b989: The first release of `@osdlc/corpus-profile-sdlc`: the sdlc profile for corpus-schema, as a corpus
  of types and no records. It holds the fourteen planning record types of sdlc, from principles and
  decisions to tasks, milestones and notes. The types are generated from `@osdlc/pack-intent` and
  `@osdlc/pack-sdlc` by model-schema's corpus emitter. A corpus names the package under `extends` in
  its root file and takes its types through `uses: [sdlc/*]`, and the validator finds the types
  through the package's `"corpus"` field. A record's id is cut from its file name, so
  `P-0002-a-slug.md` has the id `P-0002`, and a decision may be a folder holding `README.md`. It
  needs `@osdlc/corpus-schema` 0.3.0 or later. Licence `MIT OR Apache-2.0`.
