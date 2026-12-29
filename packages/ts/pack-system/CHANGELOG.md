# @osdlc/pack-system

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.3] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/pack-schema@0.4.0

## [0.1.2] - 2026-12-25

### Changed

- 1e37de9: each generated type carries its own `@experimental` tag, so an editor shows it. The types are the same.
- Updated dependencies:
  - @osdlc/pack-schema@0.3.0

## [0.1.1] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/pack-schema@0.2.0

### Fixed

- 8d48755: descriptions and one `meta` list in the pack, which `pack.json`, the types and the JSON Schemas carry, and the README. The kinds, relations, properties and patterns are unchanged.

  - `AspectCategory`: the `lang` value's `meta.on` lists `repo`, where the engine that fills the model already puts language aspects.
  - `Concern`: principles belong to `business`, not `architecture`, as the `principle` kind's layer says.
  - `Loc` and `LocStats.byRole`: `byRole` counts every file group, not source and test files only. The description no longer promises the `FILE_GROUPS` order of `@osdlc/code-stats`, which producers do not follow.
  - `calls` rolls up from a package or a repo. `contained_by` can also be written as `contains` edges.
  - `library`: versions are on the edges to it, the range on `depends_on` and the resolved version on `calls`. `tool`: the node holds no version. `module.language` no longer names a package that is not published.
  - `Aspect`: the pattern does not check that the category is an `AspectCategory`.
  - README: which keys a strict kind lets through, which kinds are roots, what `./types` holds, the id of a `capability`, and what `validate` checks of a reference whose target kind declares no `id` pattern.

## [0.1.0] - 2026-12-22

Initial release.

- The system pack for `@osdlc/pack-schema`: the vocabulary of a system model, from why a system
  exists down to what is built, deployed and operated.
- 48 kinds in four concerns (business, architecture, built, operational) and twelve layers. Each
  extends the `Node` envelope and declares the props today's producers emit.
- 30 relations, including `contained_by` (stored as each kind's `parent` ref), `depends_on`,
  `imports`, `calls`, `realizes`, `provides` and `consumes`.
- Enums for concerns, layers, aspect categories and evidence kinds.
- Each kind and relation records how it aligns with the standards it borrows from (ArchiMate, SCIP,
  purl, OpenTelemetry, CycloneDX and others).
- Generated TypeScript types, one JSON Schema per kind, the pack as JSON and a validator.
- Tests keep `generated/` in step with the pack and check an engine-produced instance against it,
  with two known producer gaps pinned.
