//! The Tauri arm of the fleet path SDK.
//!
//! `fleet` takes no Tauri dependency, so Tauri-free crates can use it. The
//! product tier lives here.
//!
//! The `tauri` feature, off by default, has all that names a Tauri type: `AppDirs`,
//! `FleetTauriError` and `assert_vendor`. It needs the Rust version that the Tauri
//! release in use needs (1.92 for Tauri 2.13) and, on Linux, the GTK and
//! WebKitGTK libraries.
//!
//! Given a Tauri `App` handle and a vendor, `AppDirs` resolves fleet's vendor
//! and suite directories and the per-product directory (`AppDirs::product`),
//! and runs the vendor debug assertion. The vendor is a required reverse-DNS
//! name such as `com.example`; the app's bundle identifier should start with it.
//!
//! Wrap the `setup` closure in [`exit_on_setup_error`].
//!
//! Deliberately thin: no single-instance, window-state, deep-link or
//! notification helpers until a second real consumer needs one.

#[cfg(feature = "tauri")]
mod app;

#[cfg(feature = "tauri")]
pub use app::{AppDirs, FleetTauriError, assert_vendor};

/// Wraps a Tauri `setup` closure so its error is passed to `report` and the
/// process exits 1. Tauri runs `setup` inside `App::run` and panics on its
/// error, so a handler on `build` or `run` never sees it.
pub fn exit_on_setup_error<A, F, E>(
    report: E,
    setup: F,
) -> impl FnOnce(&mut A) -> Result<(), Box<dyn std::error::Error>> + Send + 'static
where
    E: FnOnce(&dyn std::error::Error) + Send + 'static,
    F: FnOnce(&mut A) -> Result<(), Box<dyn std::error::Error>> + Send + 'static,
{
    move |app| {
        if let Err(err) = setup(app) {
            report(&*err);
            std::process::exit(1);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Set in the child process `setup_error_reports_and_exits_1` spawns.
    const SETUP_ERROR_CHILD: &str = "FLEET_TAURI_TEST_SETUP_ERROR_CHILD";

    /// Runs only as that child: a failing setup must report and exit 1.
    #[test]
    fn setup_error_child() {
        if std::env::var_os(SETUP_ERROR_CHILD).is_none() {
            return;
        }
        let setup = exit_on_setup_error(
            |err| eprintln!("test-app: failed to start: {err}"),
            |_: &mut ()| Err(std::io::Error::other("FLEET_DURABLE_DIR is required").into()),
        );
        let _ = setup(&mut ());
        unreachable!("exit_on_setup_error returned on a setup error");
    }

    #[test]
    fn setup_error_reports_and_exits_1() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "tests::setup_error_child", "--nocapture"])
            .env(SETUP_ERROR_CHILD, "1")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(
            stderr.contains("test-app: failed to start: FLEET_DURABLE_DIR is required"),
            "stderr: {stderr}"
        );
    }

    #[test]
    fn setup_ok_passes_through() {
        let setup = exit_on_setup_error(
            |_| panic!("reported on success"),
            |n: &mut u8| {
                *n = 1;
                Ok(())
            },
        );
        let mut n = 0;
        assert!(setup(&mut n).is_ok());
        assert_eq!(n, 1);
    }
}
