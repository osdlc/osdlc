//! Generates the `terminal:*` permissions for the Tauri plugin.
//!
//! Tauri resolves a plugin's permissions from the build script of the crate
//! that declares `links = "tauri-plugin-<name>"`, so this runs for every
//! consumer of the `tauri` feature. Without the feature there is no plugin.

/// Every command of the plugin, in snake_case. `permissions/default.toml`
/// lists their `allow-*` permissions; `src/ipc.rs` registers the same set.
#[cfg(feature = "tauri")]
const COMMANDS: &[&str] = &[
    "profiles", "spawn", "attach", "write", "resize", "focus", "ack", "detach", "kill", "list",
    "stats",
];

fn main() {
    #[cfg(feature = "tauri")]
    tauri_plugin::Builder::new(COMMANDS).build();
}
