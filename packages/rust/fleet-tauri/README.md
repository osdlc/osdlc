# fleet-tauri

The Tauri arm of the [osdlc-fleet](../osdlc-fleet) path SDK, a wrapper over
[tiered-dirs](https://github.com/osdlc/osdlc/tree/main/packages/rust/tiered-dirs).

`osdlc-fleet` takes no Tauri dependency, so Tauri-free crates can use it. This
crate gives a Tauri product the product-tier directory (Tauri's own
`app_data_dir()`) next to the vendor and suite directories, from one call in
`setup()`. The vendor is a required reverse-DNS name, such as `com.example`.

All that names a Tauri type is behind the `tauri` feature, which is off by
default, so turn it on:

```toml
fleet-tauri = { version = "0.1", features = ["tauri"] }
```

```rust
tauri::Builder::default().setup(fleet_tauri::exit_on_setup_error(
    |err| eprintln!("my-app: failed to start: {err}"),
    |app: &mut tauri::App| {
        let dirs = fleet_tauri::AppDirs::resolve(app, "com.example")?;
        let cache = dirs.suite("acme")?.cache();
        let product = dirs.product();
        Ok(())
    },
));
```

Tauri panics on a `setup` error, so wrap the closure in `exit_on_setup_error`,
which reports the error and exits 1.

`AppDirs::resolve` also runs `fleet::assert_vendor_bundle_id` on the app's
bundle identifier: a debug build panics when it does not start with the vendor.

When `FLEET_ROOT` or `FLEET_DURABLE_DIR` moves fleet's durable home, the
product directory is `<durable>/<bundle identifier>`, since Tauri's
`app_data_dir()` ignores those variables. `AppDirs::resolve` applies the two
test rules of `Fleet::new`: the scratch root in a cargo test binary, and
`FLEET_REQUIRE_OVERRIDE`. `AppDirs::resolve_with` reads the variables through a
caller's lookup and applies neither.

Deliberately thin: no single-instance, window-state, deep-link or notification
helpers.

The crate needs Rust 1.89. The `tauri` feature also needs the Rust version of
your Tauri release: 1.90 for Tauri 2.12, 1.92 for 2.13. On Linux it needs the
system GTK and WebKitGTK libraries too (`libwebkit2gtk-4.1-dev` on Ubuntu).

To run the tests that use Tauri's mock app:

```sh
cargo test -p fleet-tauri --features __tauri-test
```
