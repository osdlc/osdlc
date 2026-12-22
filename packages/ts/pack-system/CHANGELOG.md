# @osdlc/pack-system

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.0]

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
