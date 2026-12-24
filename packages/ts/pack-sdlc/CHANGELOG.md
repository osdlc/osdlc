# @osdlc/pack-sdlc

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.0] - 2026-12-23

Initial release.

- The sdlc pack for `@osdlc/pack-schema`: the work a project plans and tracks. It requires
  `@osdlc/pack-document`, whose `Document` base every kind extends, and `@osdlc/pack-intent`, whose
  kinds work links to.
- Six kinds: `work_item`, `milestone`, `backlog`, `roadmap`, `friction` and `note`. Each is strict,
  with its own id shape, states, state rules and `document` binding.
- Aliases, records and enums for the lifecycle states, triage fields and friction signals.
- Generated TypeScript types, one JSON Schema per kind, the pack as JSON and a validator that also
  checks intent's kinds.
- A `corpus-profile` script that writes the pack's corpus-schema profile, and a test that checks
  the profile against the validator.
