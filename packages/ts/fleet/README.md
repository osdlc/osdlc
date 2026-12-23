# @osdlc/fleet

A thin wrapper over [`@osdlc/tiered-dirs`](https://www.npmjs.com/package/@osdlc/tiered-dirs)
for one vendor.

`@osdlc/tiered-dirs` does the work. This package adds two things on top:

- The vendor is a required parameter, with no default. It is a reverse-DNS
  name such as `com.example`. It is the vendor tier's segment and the prefix of
  every suite (`com.example.<suiteKey>`).
- The override variables are `FLEET_ROOT`, `FLEET_<HOME>_DIR`,
  `FLEET_SCRATCH_DIR`, `FLEET_REQUIRE_OVERRIDE` and `FLEET_CONVENTION`
  (`ENV_VARS`, `ROOT_VAR`, `OVERRIDE_VAR`, `OVERRIDE_VARS`).

`Fleet.fromSystem` uses the native per-OS table, for GUI apps. `Fleet.cli`
uses the XDG table, for CLI and developer tools. `FLEET_CONVENTION` overrides
both, so setting it flips GUI and CLI programs alike.

## Install

```sh
npm install @osdlc/fleet
```

`pnpm add @osdlc/fleet` and `yarn add @osdlc/fleet` work too.

## Quick start

```ts
import { Fleet } from '@osdlc/fleet'

const fleet = Fleet.fromSystem({ vendor: 'com.example' })

fleet.suite('acme').cache().scoped('vaults', vaultId).app('vault-search').path
// ~/Library/Caches/com.example.acme/vaults/<vaultId>/vault-search on macOS

Fleet.cli({ vendor: 'com.example' }).standalone('tool').config().path
// ~/.config/tool on Linux and macOS
```

The suite segment is composed from the vendor. It is never derived from a
bundle identifier.

## The vendor

The vendor has no default, so a library built on this package never names
someone else's vendor. A vendor that is not a reverse-DNS name throws
`FleetError` with code `INVALID_KEY`. A reverse-DNS name has at least two
dot-separated labels. Each label has letters, digits and hyphens, and starts
and ends with a letter or digit. `isValidVendor` runs the same check.

## API

```ts
const ENV_VARS: EnvVars // envVars('FLEET')
const ROOT_VAR: string // 'FLEET_ROOT'
const OVERRIDE_VAR: Readonly<Record<keyof BaseDirs, string>>
const OVERRIDE_VARS: readonly string[]

interface FleetOptions extends ResolveOptions {
  vendor: string // required, no default
}

function isValidVendor(vendor: string): boolean
function systemBaseDirs(opts?: ResolveOptions): BaseDirs // reads FLEET_*

class Fleet extends TieredDirs {
  constructor(vendor: string, bases: BaseDirs)
  static fromSystem(opts: FleetOptions): Fleet
  static cli(opts: FleetOptions): Fleet // convention: 'xdg'
}
```

`FleetTier` is the `Tier` type. It is type-only, so it cannot be constructed or
used with `instanceof`. `FleetError` is `TieredDirsError`, and it carries a
`code`. `TieredDirs`, `rootedBaseDirs`, `isValidSegment` and the types are
re-exported unchanged. See the
[tiered-dirs README](https://www.npmjs.com/package/@osdlc/tiered-dirs) for the
tier and home model, the per-OS table, the override order and the test-root
rules.

## Parity

The Rust crate [`osdlc-fleet`](https://github.com/osdlc/osdlc/tree/main/packages/rust/osdlc-fleet)
is the twin of this package, over the `tiered-dirs` crate. It is imported as
`fleet`.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
