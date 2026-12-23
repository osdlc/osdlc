# Name, peer dependency and platforms

## Decision

- The package is `@osdlc/pack-intent`. The pack id is `intent`, as the pack-schema rule
  `@osdlc/pack-<id>` asks.
- `@osdlc/pack-schema` is a peer dependency (`^0.1.2`) and a dev dependency (`workspace:^`). A pack
  that depends on this one lists it as a regular dependency.
- `@osdlc/pack-document` is a regular dependency (`workspace:^`), because the kinds extend its
  `Document` and `pack-schema build` finds it through `@osdlc/pack-document/pack.json`.
- It supports Node 22 or later, on macOS and Linux. It is data and has no platform code.

## Why

The generated modules import `createValidator`, `mustCompile` and the `Pack` type from
`@osdlc/pack-schema` at run time. A program that composes several packs compiles them with one
compiler. Two copies of `@osdlc/pack-schema` would give two incompatible `Pack` types. A peer makes
the program choose one copy.

## Consequences

- A consumer installs `@osdlc/pack-schema` next to this package.
