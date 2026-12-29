# @osdlc/pack-intent

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.2] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/pack-schema@0.4.0
  - @osdlc/pack-document@0.1.2

## [0.1.1] - 2026-12-25

### Changed

- 1e37de9: each generated type carries its own `@experimental` tag, so an editor shows it. The types are the same.
- Updated dependencies:
  - @osdlc/pack-schema@0.3.0
  - @osdlc/pack-document@0.1.1

## [0.1.0] - 2026-12-23

Initial release.

- The intent pack for `@osdlc/pack-schema`: the kinds that say why a project builds what it builds
  and the rules it holds itself to. Each kind is a markdown document whose YAML frontmatter the
  pack describes.
- Eight kinds: `principle`, `standard`, `decision`, `driver`, `product`, `capability`, `term` and
  `reference`. Each extends `Document` from `@osdlc/pack-document`, is strict, and has its own id
  shape, states and `document` binding.
- The `EntityWikilink` and `DocWikilink` aliases, the `AppliesTo` record and one state enum per kind.
- Generated TypeScript types, one JSON Schema per kind, the pack as JSON and a validator.
