# Name, pack id `schema`, licence and supported platforms

## Decision

- The package is `@osdlc/pack-schema`, and the command is `pack-schema`. It was `model-schema` while
  it was private.
- The pack id `schema` is reserved. A pack with `pack: schema`, or a `requires` entry named
  `schema`, is an error with a message that says why. A test covers both.
- The licence is `MIT OR Apache-2.0`, as for every library in this repository.
- It supports Node 22 or later, on macOS and Linux. Windows is tier 2: CI runs the tests there and
  reports, but a failure does not block a release.

## Why

On 2026-12-20 an npm lookup returned 404 for `@osdlc/pack-schema`, `@osdlc/model-schema` and the
unscoped `pack-schema`. The name says what the package does: it reads packs.

A pack ships as `@osdlc/pack-<id>`. The loader finds a required pack at
`@osdlc/pack-<id>/pack.json`, and generated files import `@osdlc/pack-<id>/packs`. The package name
`@osdlc/pack-schema` matches this pattern with the id `schema`. A pack with that id would claim the
name of the tool that builds it. The package keeps the name and the format refuses the id. The
other choice, a different tool name, would give up the name that says what the tool reads.

The code uses `node:fs`, `node:path` and `createRequire`. The `./ir` entry has no Node code.
The first version did not claim Windows, because nobody had run the tests there. The Windows tier-2
workflow runs them now.

## Consequences

- No pack can have the id `schema`. A pack that had it must change its id, and so its package name.
- The reservation is in `PACK_ID` validation in `src/format.ts` (`RESERVED_PACK_ID`).
- Reopen this decision if a second reserved id is needed. Then a list of reserved ids is better than
  one constant.
