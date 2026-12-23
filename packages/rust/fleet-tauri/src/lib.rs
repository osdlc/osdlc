//! The Tauri arm of the fleet path SDK.
//!
//! `fleet` takes no Tauri dependency, so Tauri-free crates can use it. The
//! product tier lives here.
//!
//! Given a Tauri `App` handle and a vendor, [`AppDirs`] resolves fleet's vendor
//! and suite directories and the per-product directory ([`AppDirs::product`]),
//! and runs the vendor debug assertion. The vendor is a required reverse-DNS
//! name such as `com.example`; the app's bundle identifier should start with it.
//!
//! ```no_run
//! use tauri::{Builder, Runtime};
//!
//! // An app names its runtime, `tauri::Wry`, and writes `tauri::App`.
//! fn build<R: Runtime>() -> Builder<R> {
//!     Builder::<R>::default().setup(fleet_tauri::exit_on_setup_error(
//!         |err| eprintln!("my-app: failed to start: {err}"),
//!         |app: &mut tauri::App<R>| {
//!             let dirs = fleet_tauri::AppDirs::resolve(app, "com.example")?;
//!             let _ = dirs.suite("acme")?.cache();
//!             let _ = dirs.product();
//!             Ok(())
//!         },
//!     ))
//! }
//! ```
//!
//! Wrap the `setup` closure in [`exit_on_setup_error`].
//!
//! Deliberately thin: no single-instance, window-state, deep-link or
//! notification helpers until a second real consumer needs one.

use fleet::{Fleet, FleetError, Home, Tier};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use tauri::{Manager, Runtime};

/// Everything [`FleetError`] and Tauri's own path resolution can fail with.
#[derive(Debug, thiserror::Error)]
pub enum FleetTauriError {
    /// A fleet failure: an invalid vendor or key, or an override variable that is refused.
    #[error(transparent)]
    Fleet(#[from] FleetError),
    /// Tauri could not resolve a path.
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
}

/// Fleet's vendor and suite tiers plus one app's per-product directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppDirs {
    fleet: Fleet,
    product: PathBuf,
}

impl AppDirs {
    /// Resolve for `vendor` from the process environment, applying both test
    /// rules of [`Fleet::new`]: in a cargo test binary an unset `FLEET_ROOT` reads as
    /// [`fleet::test_root`], and with `FLEET_REQUIRE_OVERRIDE` set an OS
    /// fallback is [`FleetError::OverrideRequired`]. So a test over a mock
    /// app, or an app a test spawns, never resolves the real homes.
    ///
    /// # Errors
    ///
    /// As [`AppDirs::resolve_with`], plus [`FleetError::OverrideRequired`].
    ///
    /// # Panics
    ///
    /// As [`AppDirs::resolve_with`].
    pub fn resolve<R: Runtime>(
        app: &impl Manager<R>,
        vendor: &str,
    ) -> Result<Self, FleetTauriError> {
        Self::resolve_guarded(
            app,
            vendor,
            |name| std::env::var_os(name),
            fleet::test_root(),
        )
    }

    /// [`AppDirs::resolve`] with the environment and the test root injected.
    fn resolve_guarded<R: Runtime>(
        app: &impl Manager<R>,
        vendor: &str,
        var: impl Fn(&str) -> Option<OsString>,
        test_root: Option<&Path>,
    ) -> Result<Self, FleetTauriError> {
        let var = |name: &str| var(name).filter(|value| !value.is_empty());
        let require = fleet::ENV_VARS.require_override;
        if test_root.is_none() && var(fleet::ROOT_VAR).is_none() && var(require).is_some() {
            // `BaseDirs::from_env`'s required list; runtime follows durable.
            let required = [
                Some(Home::Durable),
                Some(Home::Config),
                Some(Home::Cache),
                Some(Home::State),
                Some(Home::Logs),
                None,
            ]
            .map(|home| fleet::ENV_VARS.dir(home));
            if let Some(missing) = required.into_iter().find(|name| var(name).is_none()) {
                return Err(FleetError::OverrideRequired {
                    var: missing,
                    root_var: fleet::ROOT_VAR,
                    require_var: require,
                }
                .into());
            }
        }
        Self::resolve_with(app, vendor, |name| match test_root {
            Some(root) if name == fleet::ROOT_VAR && var(name).is_none() => {
                Some(root.as_os_str().to_owned())
            }
            _ => var(name),
        })
    }

    /// [`AppDirs::resolve`] with the fleet override variables read through
    /// `var` instead of the process environment. Applies neither test rule,
    /// like [`Fleet::from_env_with`].
    ///
    /// # Errors
    ///
    /// [`FleetTauriError::Fleet`] when [`Fleet::from_env_with`] fails, which
    /// includes a `vendor` that is not a reverse-DNS name, and
    /// [`FleetTauriError::Tauri`] when Tauri cannot resolve `app_data_dir()`.
    ///
    /// # Panics
    ///
    /// As [`assert_vendor`].
    pub fn resolve_with<R: Runtime>(
        app: &impl Manager<R>,
        vendor: &str,
        var: impl Fn(&str) -> Option<OsString>,
    ) -> Result<Self, FleetTauriError> {
        // Only a moved durable leaves Tauri's resolver. A runtime or scratch
        // override would otherwise pull the product dir to fleet's OS durable,
        // which differs from Tauri's under FLEET_CONVENTION=xdg on macOS.
        let durable_moved = [fleet::ROOT_VAR, fleet::ENV_VARS.dir(Some(Home::Durable))]
            .into_iter()
            .any(|name| var(name).is_some_and(|value| !value.is_empty()));
        // Built first, so a vendor that is not a reverse-DNS name is an error
        // and never reaches the debug assertion.
        let fleet = Fleet::from_env_with(vendor, &var)?;
        assert_vendor(app, vendor);
        let product = if durable_moved {
            fleet
                .base_dirs()
                .get(Home::Durable)
                .join(&app.config().identifier)
        } else {
            app.path().app_data_dir()?
        };
        Ok(Self { fleet, product })
    }

    /// The vendor tier: the vendor given to [`AppDirs::resolve`], shared by every
    /// product line.
    pub fn vendor(&self) -> Tier<'_> {
        self.fleet.vendor()
    }

    /// A suite tier: `<vendor>.<suite_key>`, shared by the products that
    /// share user data.
    ///
    /// # Errors
    ///
    /// [`FleetError::InvalidKey`] when `suite_key` is not a valid path segment.
    pub fn suite(&self, suite_key: &str) -> Result<Tier<'_>, FleetError> {
        self.fleet.suite(suite_key)
    }

    /// Tauri's `app_data_dir()`, or `<durable>/<bundle identifier>` when
    /// `FLEET_ROOT` or `FLEET_DURABLE_DIR` moves fleet's durable home, which
    /// Tauri's resolver ignores, so a desktop app stays inside a scratch root.
    /// Window state and preferences live here, not in a fleet tier.
    pub fn product(&self) -> &Path {
        &self.product
    }
}

/// [`fleet::assert_vendor_bundle_id`] on the app's own bundle identifier, for
/// `vendor`.
///
/// # Panics
///
/// In a debug build only, when it does not start with `vendor`.
pub fn assert_vendor<R: Runtime>(app: &impl Manager<R>, vendor: &str) {
    fleet::assert_vendor_bundle_id(vendor, &app.config().identifier);
}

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
    use tauri::test::{mock_app, mock_builder, mock_context, noop_assets};

    /// The vendor every test resolves for.
    const VENDOR: &str = "com.example";

    /// An absolute path on every platform; `/scratch` is relative on Windows.
    fn abs(name: &str) -> PathBuf {
        std::env::temp_dir().join(name)
    }

    /// A mock app whose bundle identifier passes `assert_vendor`.
    fn conforming_app() -> tauri::App<tauri::test::MockRuntime> {
        let mut context = mock_context(noop_assets());
        context.config_mut().identifier = format!("{VENDOR}.acme");
        mock_builder().build(context).unwrap()
    }

    #[test]
    fn resolves_suite_and_vendor_dirs_from_an_app_handle() {
        let app = conforming_app();
        let dirs = AppDirs::resolve(&app, VENDOR).unwrap();
        assert_eq!(dirs.suite("acme").unwrap().segment(), "com.example.acme");
        assert_eq!(dirs.vendor().segment(), "com.example");
    }

    #[test]
    fn in_a_test_binary_resolve_stays_under_the_scratch_root() {
        if std::env::var_os(fleet::ROOT_VAR).is_some_and(|v| !v.is_empty()) {
            return; // An explicit root wins; nothing to prove here.
        }
        let root = fleet::test_root().expect("cargo runs this test binary");
        let app = conforming_app();
        let dirs = AppDirs::resolve(&app, VENDOR).unwrap();
        assert!(dirs.product().starts_with(root), "{:?}", dirs.product());
        let suite = dirs.suite("acme").unwrap();
        assert!(suite.durable().path().starts_with(root));
    }

    #[test]
    fn fleet_root_moves_the_product_dir_inside_the_root() {
        let app = conforming_app();
        let dirs = AppDirs::resolve_with(&app, VENDOR, |name| {
            (name == "FLEET_ROOT").then(|| abs("scratch").into_os_string())
        })
        .unwrap();
        assert_eq!(
            dirs.product(),
            abs("scratch").join("durable").join("com.example.acme")
        );
        assert_eq!(
            dirs.suite("acme").unwrap().durable().path(),
            abs("scratch").join("durable").join("com.example.acme")
        );
    }

    #[test]
    fn a_durable_override_takes_the_product_dir_off_tauris_resolver() {
        let app = conforming_app();
        let dirs = AppDirs::resolve_with(&app, VENDOR, |name| {
            (name == "FLEET_DURABLE_DIR").then(|| abs("d").into_os_string())
        })
        .unwrap();
        assert_eq!(dirs.product(), abs("d").join("com.example.acme"));
    }

    #[test]
    fn without_overrides_the_product_dir_is_tauris_app_data_dir() {
        let app = conforming_app();
        let dirs = AppDirs::resolve_with(&app, VENDOR, |_| None).unwrap();
        assert_eq!(dirs.product(), app.path().app_data_dir().unwrap());
    }

    #[test]
    fn require_override_without_a_root_is_refused_outside_a_test_binary() {
        let app = conforming_app();
        let err = AppDirs::resolve_guarded(
            &app,
            VENDOR,
            |name| (name == fleet::ENV_VARS.require_override).then(|| OsString::from("1")),
            None,
        )
        .unwrap_err();
        assert!(
            matches!(
                err,
                FleetTauriError::Fleet(FleetError::OverrideRequired {
                    var: "FLEET_DURABLE_DIR",
                    ..
                })
            ),
            "{err:?}"
        );
    }

    #[test]
    fn require_override_is_met_by_the_test_root() {
        let app = conforming_app();
        let dirs = AppDirs::resolve_guarded(
            &app,
            VENDOR,
            |name| (name == fleet::ENV_VARS.require_override).then(|| OsString::from("1")),
            Some(abs("t").as_path()),
        )
        .unwrap();
        assert_eq!(
            dirs.product(),
            abs("t").join("durable").join("com.example.acme")
        );
    }

    #[test]
    fn a_runtime_or_scratch_override_leaves_the_product_dir_on_tauris_resolver() {
        let app = conforming_app();
        for moved in ["FLEET_RUNTIME_DIR", "FLEET_SCRATCH_DIR"] {
            let dirs = AppDirs::resolve_with(&app, VENDOR, |name| match name {
                "FLEET_CONVENTION" => Some(OsString::from("xdg")),
                "XDG_DATA_HOME" => Some(abs("xdg-data").into_os_string()),
                _ if name == moved => Some(abs("moved").into_os_string()),
                _ => None,
            })
            .unwrap();
            assert_eq!(
                dirs.product(),
                app.path().app_data_dir().unwrap(),
                "{moved}"
            );
        }
    }

    #[test]
    fn a_vendor_that_is_not_reverse_dns_is_an_error() {
        let app = conforming_app();
        let err = AppDirs::resolve(&app, "example").unwrap_err();
        assert!(
            matches!(
                err,
                FleetTauriError::Fleet(FleetError::InvalidKey { kind: "vendor", .. })
            ),
            "{err:?}"
        );
    }

    #[test]
    fn an_invalid_suite_key_is_rejected_the_same_way_fleet_rejects_it() {
        let app = conforming_app();
        let dirs = AppDirs::resolve(&app, VENDOR).unwrap();
        let err = dirs.suite("not/valid").unwrap_err();
        assert!(matches!(err, FleetError::InvalidKey { .. }));
    }

    #[test]
    #[cfg(debug_assertions)]
    #[should_panic(expected = "does not start with")]
    fn assert_vendor_fires_on_a_non_conforming_bundle_id() {
        // The mock app's identifier is "", which does not start with VENDOR.
        let app = mock_app();
        assert_vendor(&app, VENDOR);
    }
}
