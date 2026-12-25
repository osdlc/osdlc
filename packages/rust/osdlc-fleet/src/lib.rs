//! A thin wrapper over [`tiered_dirs`] for one vendor. `tiered_dirs` owns the
//! tier and home model, the per-OS table, the override order and the test-root
//! rules. This crate adds two things:
//!
//! - The vendor is a required parameter, with no default: the vendor tier's
//!   segment and the prefix of every suite segment (`<vendor>.<suite>`). It
//!   must be a reverse-DNS name such as `com.example`; see [`is_valid_vendor`].
//! - [`ENV_VARS`], the `FLEET_*` variables: `FLEET_ROOT`, `FLEET_<HOME>_DIR`,
//!   `FLEET_SCRATCH_DIR`, `FLEET_REQUIRE_OVERRIDE` and `FLEET_CONVENTION`.
//!
//! The package is `osdlc-fleet` and the library is `fleet`, so code writes
//! `fleet::Fleet`.
//!
//! ```
//! use fleet::{BaseDirs, Fleet};
//!
//! let fleet = Fleet::with_base_dirs("com.example", BaseDirs::rooted("/stub"))?;
//! let dir = fleet
//!     .suite("acme")?
//!     .cache()
//!     .scoped("vaults", "v7")?
//!     .app("vault-search")?;
//! assert_eq!(
//!     dir.path(),
//!     std::path::Path::new("/stub/cache/com.example.acme/vaults/v7/vault-search"),
//! );
//! # Ok::<(), fleet::FleetError>(())
//! ```
//!
//! The suite segment is composed from the vendor, never derived from a bundle
//! identifier.
//!
//! `@osdlc/fleet` is the TypeScript twin, over `@osdlc/tiered-dirs`.

use std::ffi::OsString;
use std::ops::Deref;

pub use tiered_dirs::{
    BaseDirs, Convention, Dir, EnvVars, Home, ResolveOptions, Tier, TierKind, TieredDirs,
    is_valid_segment, test_root,
};

/// Every failure this crate returns, under the name callers already match on.
pub use tiered_dirs::Error as FleetError;

/// `FLEET_ROOT`, `FLEET_<HOME>_DIR`, `FLEET_SCRATCH_DIR`,
/// `FLEET_REQUIRE_OVERRIDE` and `FLEET_CONVENTION`.
pub const ENV_VARS: EnvVars = tiered_dirs::env_vars!("FLEET");

/// `FLEET_ROOT`: moves every base directory that its own variable does not,
/// into the [`BaseDirs::rooted`] layout. Runtime follows durable: when
/// `FLEET_DURABLE_DIR` is set too, and `FLEET_RUNTIME_DIR` is not, runtime is
/// `$FLEET_DURABLE_DIR/run`.
pub const ROOT_VAR: &str = ENV_VARS.root;

/// Every variable that moves a base directory: [`ROOT_VAR`], then the
/// per-directory names.
pub fn override_vars() -> impl Iterator<Item = &'static str> {
    ENV_VARS.overrides()
}

const CLI: ResolveOptions = ResolveOptions::new().with_convention(Convention::Xdg);

/// Whether `vendor` is a reverse-DNS name: at least two dot-separated labels,
/// each of ASCII letters, digits and hyphens that starts and ends with a letter
/// or digit, as `com.example`. It is stricter than a path segment, which
/// `tiered_dirs` checks too.
pub fn is_valid_vendor(vendor: &str) -> bool {
    let mut labels = 0;
    let all_labels_ok = vendor.split('.').all(|label| {
        labels += 1;
        let bytes = label.as_bytes();
        match (bytes.first(), bytes.last()) {
            (Some(first), Some(last)) => {
                first.is_ascii_alphanumeric()
                    && last.is_ascii_alphanumeric()
                    && bytes
                        .iter()
                        .all(|b| b.is_ascii_alphanumeric() || *b == b'-')
            }
            _ => false,
        }
    });
    all_labels_ok && labels >= 2
}

/// `vendor` unchanged, or [`FleetError::InvalidKey`] when it is not a
/// reverse-DNS name.
fn check_vendor(vendor: &str) -> Result<&str, FleetError> {
    if is_valid_vendor(vendor) {
        Ok(vendor)
    } else {
        Err(FleetError::InvalidKey {
            kind: "vendor",
            key: vendor.to_string(),
        })
    }
}

/// The entry point: a [`TieredDirs`] for one vendor that reads [`ENV_VARS`].
/// Everything else comes from [`TieredDirs`] through `Deref`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fleet {
    dirs: TieredDirs,
}

impl Deref for Fleet {
    type Target = TieredDirs;

    fn deref(&self) -> &TieredDirs {
        &self.dirs
    }
}

impl Fleet {
    /// Resolve with the native per-OS table, for a GUI app, honouring the
    /// `FLEET_*` variables and the test-root rules. Fails as
    /// [`BaseDirs::from_env`] does, and with [`FleetError::InvalidKey`] when
    /// `vendor` is not a reverse-DNS name such as `com.example`.
    pub fn new(vendor: &str) -> Result<Self, FleetError> {
        Ok(Self {
            dirs: TieredDirs::from_env(check_vendor(vendor)?, &ENV_VARS, ResolveOptions::new())?,
        })
    }

    /// [`Fleet::new`] with [`Convention::Xdg`], for a CLI or developer tool:
    /// config is under `~/.config` on macOS as on Linux. `FLEET_CONVENTION`
    /// overrides the table for both constructors.
    pub fn cli(vendor: &str) -> Result<Self, FleetError> {
        Ok(Self {
            dirs: TieredDirs::from_env(check_vendor(vendor)?, &ENV_VARS, CLI)?,
        })
    }

    /// [`Fleet::new`] with the `FLEET_*` and `XDG_*` variables read through
    /// `var`. Applies neither the test-root rule nor `FLEET_REQUIRE_OVERRIDE`;
    /// see [`BaseDirs::from_env_with`], which also lists the errors.
    pub fn from_env_with(
        vendor: &str,
        var: impl Fn(&str) -> Option<OsString>,
    ) -> Result<Self, FleetError> {
        Ok(Self {
            dirs: TieredDirs::from_env_with(
                check_vendor(vendor)?,
                &ENV_VARS,
                ResolveOptions::new(),
                var,
            )?,
        })
    }

    /// Build from injected base directories. The testable constructor.
    ///
    /// # Errors
    ///
    /// [`FleetError::InvalidKey`] when `vendor` is not a reverse-DNS name.
    pub fn with_base_dirs(vendor: &str, base: BaseDirs) -> Result<Self, FleetError> {
        Ok(Self {
            dirs: TieredDirs::with_base_dirs(check_vendor(vendor)?, base)?,
        })
    }
}

/// Panics, in a debug build only, when `bundle_id` does not start with
/// `vendor`; for a caller with no `Fleet`.
///
/// There is deliberately no allowlist for legacy identifiers: an allowlist
/// makes the drift permanent.
pub fn assert_vendor_bundle_id(vendor: &str, bundle_id: &str) {
    tiered_dirs::assert_vendor_bundle_id(vendor, bundle_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    const VENDOR: &str = "com.example";

    /// An absolute path on every platform; `/r` is relative on Windows.
    fn abs(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(name)
    }

    fn fleet() -> Fleet {
        Fleet::with_base_dirs(VENDOR, BaseDirs::rooted("/stub")).unwrap()
    }

    #[test]
    fn the_vendor_and_suite_segments_carry_the_given_vendor() {
        let fleet = fleet();
        assert_eq!(fleet.vendor().segment(), "com.example");
        assert_eq!(fleet.suite("acme").unwrap().segment(), "com.example.acme");
        assert_eq!(fleet.standalone("tool").unwrap().segment(), "tool");
        assert_eq!(fleet.vendor_name(), VENDOR);
        let other = Fleet::with_base_dirs("org.other", BaseDirs::rooted("/stub")).unwrap();
        assert_eq!(other.suite("acme").unwrap().segment(), "org.other.acme");
    }

    #[test]
    fn the_vendor_must_be_a_reverse_dns_name() {
        for ok in ["com.example", "org.my-co.team", "io.A1"] {
            assert!(is_valid_vendor(ok), "{ok}");
        }
        for bad in [
            "",
            "example",
            "com.",
            ".example",
            "com..example",
            "com.-x",
            "com.x-",
            "com/example",
            "com.exa mple",
            "..",
            "com.state.x\\y",
            "com.exämple",
        ] {
            assert!(!is_valid_vendor(bad), "{bad:?}");
        }
    }

    #[test]
    fn an_invalid_vendor_is_refused_by_every_constructor() {
        let invalid = |vendor: &str| FleetError::InvalidKey {
            kind: "vendor",
            key: vendor.to_string(),
        };
        assert_eq!(Fleet::new("example").unwrap_err(), invalid("example"));
        assert_eq!(Fleet::cli("../x.y").unwrap_err(), invalid("../x.y"));
        assert_eq!(Fleet::from_env_with("", |_| None).unwrap_err(), invalid(""));
        assert_eq!(
            Fleet::with_base_dirs("com.", BaseDirs::rooted("/stub")).unwrap_err(),
            invalid("com.")
        );
    }

    #[test]
    fn the_override_variables_are_the_fleet_ones() {
        assert_eq!(ROOT_VAR, "FLEET_ROOT");
        assert_eq!(ENV_VARS.dir(Some(Home::Durable)), "FLEET_DURABLE_DIR");
        assert_eq!(ENV_VARS.dir(None), "FLEET_SCRATCH_DIR");
        assert_eq!(
            override_vars().collect::<Vec<_>>(),
            [
                "FLEET_ROOT",
                "FLEET_DURABLE_DIR",
                "FLEET_CONFIG_DIR",
                "FLEET_CACHE_DIR",
                "FLEET_STATE_DIR",
                "FLEET_LOGS_DIR",
                "FLEET_RUNTIME_DIR",
                "FLEET_SCRATCH_DIR",
            ]
        );
        let from_root = |name: &str| (name == "FLEET_ROOT").then(|| abs("r").into_os_string());
        assert!(ENV_VARS.is_overridden(from_root));
        assert!(!ENV_VARS.is_overridden(|_| None));
        assert_eq!(
            Fleet::from_env_with(VENDOR, from_root).unwrap(),
            Fleet::with_base_dirs(VENDOR, BaseDirs::rooted(abs("r"))).unwrap(),
        );
    }

    #[test]
    fn runtime_follows_a_moved_durable_out_of_the_root() {
        let fleet = Fleet::from_env_with(VENDOR, |name| match name {
            "FLEET_ROOT" => Some(abs("r").into_os_string()),
            "FLEET_DURABLE_DIR" => Some(abs("d").into_os_string()),
            _ => None,
        })
        .unwrap();
        let base = fleet.base_dirs();
        assert_eq!(base.get(Home::Runtime), abs("d").join("run"));
        assert_eq!(base.get(Home::Cache), abs("r").join("cache"));
    }

    /// This binary runs under cargo, so `Fleet::new` and `Fleet::cli` resolve
    /// under [`test_root`], never a real home.
    #[test]
    fn new_resolves_under_the_test_root() {
        if ENV_VARS.is_overridden(|name| std::env::var_os(name)) {
            return; // An explicit override wins; nothing to prove here.
        }
        let root = test_root().expect("cargo runs this test binary");
        let fleet = Fleet::new(VENDOR).unwrap();
        assert!(fleet.base_dirs().get(Home::Durable).starts_with(root));
        let cli = Fleet::cli(VENDOR).unwrap();
        assert!(cli.base_dirs().get(Home::State).starts_with(root));
    }

    #[test]
    fn vendor_is_a_prefix_of_a_conforming_bundle_id() {
        assert_vendor_bundle_id(VENDOR, "com.example.notes");
        let fleet = fleet();
        assert!(fleet.is_vendor_bundle_id("com.example.notes.desktop"));
        assert!(!fleet.is_vendor_bundle_id("com.other.notes"));
        assert!(!fleet.is_vendor_bundle_id("app.notes"));
    }
}
