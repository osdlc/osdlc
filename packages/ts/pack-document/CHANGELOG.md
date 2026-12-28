# @osdlc/pack-document

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.2] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/pack-schema@0.4.0

## [0.1.1] - 2026-12-25

### Changed

- 1e37de9: each generated type carries its own `@experimental` tag, so an editor shows it. The types are the same.
- Updated dependencies:
  - @osdlc/pack-schema@0.3.0

## [0.1.0] - 2026-12-23

Initial release.

- The document pack for `@osdlc/pack-schema`: what a markdown document of a model carries,
  whatever it is about. It declares no kinds, only the base that other packs' kinds extend.
- The `Document` record: identity and lifecycle (`type`, `id`, `state`, `title`, `created`, and
  more) and the OKF v0.2 concept-document keys.
- The OKF provenance records `Generated`, `VerifiedEvent`, `Source` and `UsageWindow`.
- The `IsoDate`, `DateTime` and `Actor` aliases and the `OkfStatus` enum.
- Generated TypeScript types, the pack as JSON and a validator.
