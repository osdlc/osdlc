# @osdlc/pack-intent

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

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
