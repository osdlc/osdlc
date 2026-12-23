# osdlc-fleet

A thin wrapper over [`tiered-dirs`](https://github.com/osdlc/osdlc/tree/main/packages/rust/tiered-dirs)
for one vendor.

The package is `osdlc-fleet`, because `fleet` is taken on crates.io. The library
is named `fleet`, so code writes `fleet::Fleet`.

`tiered-dirs` does the work. This crate adds two things on top:

- The vendor is a required parameter, with no default. It is a reverse-DNS name
  such as `com.example`. It is the vendor tier's segment and the prefix of every
  suite segment (`com.example.<suite_key>`).
- `ENV_VARS` is `env_vars!("FLEET")`: `FLEET_ROOT`, `FLEET_<HOME>_DIR`,
  `FLEET_SCRATCH_DIR`, `FLEET_REQUIRE_OVERRIDE` and `FLEET_CONVENTION`.

`Fleet::new` uses the native per-OS table, for GUI apps. `Fleet::cli` uses the
XDG table, for CLI and developer tools. `FLEET_CONVENTION` overrides both.

## Install

```sh
cargo add osdlc-fleet
```

Import it as `fleet`.

## Quick start

```rust
let dir = fleet::Fleet::new("com.example")?
    .suite("acme")?
    .cache()
    .scoped("vaults", vault_id)?
    .app("vault-search")?;

// ~/.config/tool on Linux and macOS.
let config = fleet::Fleet::cli("com.example")?.standalone("tool")?.config();
```

## The vendor

A vendor that is not a reverse-DNS name is refused with
`FleetError::InvalidKey`. It has at least two dot-separated labels. Each label
has ASCII letters, digits and hyphens, and starts and ends with a letter or
digit. `is_valid_vendor` runs the same check.

`Fleet::with_base_dirs(vendor, base)` takes injected base directories and
returns a `Result`, since the vendor can be refused. `Fleet::from_env_with`
reads the variables through a lookup you pass.

## API

The rest of the API is re-exported from `tiered-dirs`. `FleetError` is
`tiered_dirs::Error`, and `Fleet` derefs to `TieredDirs`. The free
`assert_vendor_bundle_id(vendor, bundle_id)` debug-asserts a bundle ID against a
vendor without a `Fleet`. See the
[tiered-dirs README](https://github.com/osdlc/osdlc/blob/main/packages/rust/tiered-dirs/README.md)
for the tier and home model, the override order and the test-root rules.

`fleet-tauri` builds the product tier for Tauri apps on top of this crate.

## Parity with the TypeScript package

[`@osdlc/fleet`](https://github.com/osdlc/osdlc/tree/main/packages/ts/fleet) is the
TypeScript twin, over `@osdlc/tiered-dirs`.

## License

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
