# Name, peer dependency and platforms

## Decision

- The package is `@osdlc/pack-sdlc`. The pack id is `sdlc`, as the pack-schema rule
  `@osdlc/pack-<id>` asks.
- `@osdlc/pack-schema` is a peer dependency (`^0.2.0`) and a dev dependency (`workspace:^`). A pack
  that depends on this one lists it as a regular dependency.
- `@osdlc/pack-document` and `@osdlc/pack-intent` are regular dependencies (`workspace:^`), because
  the kinds extend `Document` and link to intent's kinds, and `pack-schema build` finds both
  through their `pack.json`.
- It supports Node 22 or later, on macOS and Linux. It is data and has no platform code.

## Why

The generated modules import `createValidator`, `mustCompile` and the `Pack` type from
`@osdlc/pack-schema` at run time. A program that composes several packs compiles them with one
compiler. Two copies of `@osdlc/pack-schema` would give two incompatible `Pack` types. A peer makes
the program choose one copy.

## Consequences

- A consumer installs `@osdlc/pack-schema` next to this package.
