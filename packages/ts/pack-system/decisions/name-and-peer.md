# Name, peer dependency and platforms

## Decision

- The package is `@osdlc/pack-system`. The pack id is `system`, as the pack-schema rule
  `@osdlc/pack-<id>` asks.
- `@osdlc/pack-schema` is a peer dependency (`^0.1.2`) and a dev dependency (`workspace:^`). A pack
  that depends on this one lists it as a regular dependency.
- It supports Node 22 or later, on macOS and Linux. It is data and has no platform code.

## Why

On 2026-12-20 an npm lookup returned 404 for `@osdlc/pack-system`, `@sdlc/pack-system` and
`pack-system`. The published `@osdlc/system-model` is a different library: it builds a dependency
graph from manifests. The sibling packs are named `pack-<id>`.

The generated modules import `createValidator` and `mustCompile` from `@osdlc/pack-schema` at run
time, and its `Pack` type. A program that composes several packs compiles them with one
compiler. Two copies of `@osdlc/pack-schema` would give two incompatible `Pack` types. A peer makes
the program choose one copy. The peer is required, not optional, because `./validate` needs it at
run time and the types of `./packs` need it.

## Consequences

- A consumer installs `@osdlc/pack-schema` next to this package.
- Reopen this if a pack needs a second pack-schema major version.
