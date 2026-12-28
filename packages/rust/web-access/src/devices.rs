//! Paired devices: one token each, so one can be revoked alone.
//!
//! The file holds the SHA-256 of each token, never the token. A device token is
//! 32 random bytes, so its hash cannot be reversed by guessing and needs no
//! salt or slow password hash.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};

use crate::context::Grant;
use crate::token::{self, Token, TokenHash};

/// File name of the paired devices, in the token directory.
pub(crate) const DEVICES_FILE: &str = "web-access-devices.json";

/// The file's format. Another number is refused rather than misread.
const VERSION: u32 = 1;

/// Longest device name kept, in characters.
const MAX_NAME: usize = 64;

/// A paired device, for a settings page. It holds no token and no hash.
///
/// **Experimental.**
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct Device {
    /// Names the device to [`crate::SharingRuntime::revoke_device`].
    pub id: String,
    /// What it is called. A device paired by code named itself, so treat this
    /// as text from outside: escape it where it is shown. Control characters
    /// and those that change the text direction are dropped.
    pub name: String,
    /// What its token grants.
    pub grant: Grant,
    /// When it was paired, in seconds since the Unix epoch.
    pub paired_at: u64,
    /// When its token last passed the guard, in seconds since the Unix epoch.
    /// `None` if it never did.
    pub last_seen: Option<u64>,
}

/// Why the paired devices could not be read or changed.
///
/// **Experimental.**
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum DevicesError {
    /// The file holds something else, for example because it was edited by
    /// hand. It is left as it is.
    #[error(
        "device file {} cannot be read as paired devices; delete it to forget them all",
        path.display()
    )]
    BadFile {
        /// The file.
        path: PathBuf,
    },
    /// The file could not be read or written, or the operating system's random
    /// source failed.
    #[error(transparent)]
    Io(#[from] io::Error),
}

#[derive(Serialize, Deserialize)]
struct Stored {
    version: u32,
    devices: Vec<StoredDevice>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredDevice {
    id: String,
    name: String,
    grant: Grant,
    token_sha256: TokenHash,
    paired_at: u64,
    last_seen: Option<u64>,
}

/// When a device's token last passed the guard, in seconds since the Unix
/// epoch; 0 for never. The guard writes it and the list reads it.
pub(crate) type LastSeen = Arc<AtomicU64>;

/// One device as the guard needs it.
pub(crate) struct Paired {
    device: Device,
    pub(crate) hash: TokenHash,
    pub(crate) seen: LastSeen,
}

impl Paired {
    pub(crate) fn grant(&self) -> Grant {
        self.device.grant
    }

    fn view(&self) -> Device {
        Device {
            last_seen: Some(self.seen.load(Ordering::Relaxed)).filter(|s| *s > 0),
            ..self.device.clone()
        }
    }
}

pub(crate) fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// The paired devices of one token directory. One process owns the file: a
/// second one would overwrite its changes.
pub(crate) struct Devices {
    dir: PathBuf,
    list: Mutex<Vec<Paired>>,
    /// The file still lists a forgotten device, because writing it failed.
    unsaved: AtomicBool,
    /// As `unsaved`, for a device with [`Grant::Admin`].
    unsaved_admin: AtomicBool,
}

impl Devices {
    /// Read the devices paired in `dir`. Nothing is written, and no file is no
    /// devices.
    pub(crate) fn open(dir: &Path) -> Result<Self, DevicesError> {
        let path = dir.join(DEVICES_FILE);
        let list = match std::fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<Stored>(&bytes) {
                Ok(s) if s.version == VERSION => s.devices,
                _ => return Err(DevicesError::BadFile { path }),
            },
            Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.into()),
        };
        let list = list
            .into_iter()
            .map(|d| Paired {
                hash: d.token_sha256,
                seen: Arc::new(AtomicU64::new(d.last_seen.unwrap_or(0))),
                device: Device {
                    id: d.id,
                    name: d.name,
                    grant: d.grant,
                    paired_at: d.paired_at,
                    last_seen: None,
                },
            })
            .collect();
        Ok(Self {
            dir: dir.to_owned(),
            list: Mutex::new(list),
            unsaved: AtomicBool::new(false),
            unsaved_admin: AtomicBool::new(false),
        })
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, Vec<Paired>> {
        self.list.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn list(&self) -> Vec<Device> {
        self.lock().iter().map(Paired::view).collect()
    }

    /// Mint a token for a new device. It is returned here and kept nowhere.
    pub(crate) fn pair(&self, name: &str, grant: Grant) -> Result<(Device, Token), DevicesError> {
        let mut id = [0u8; 9];
        getrandom::fill(&mut id).map_err(|e| io::Error::other(e.to_string()))?;
        let token = Token::mint()?;
        let paired = Paired {
            device: Device {
                id: URL_SAFE_NO_PAD.encode(id),
                name: clean_name(name),
                grant,
                paired_at: unix_now(),
                last_seen: None,
            },
            hash: token.hash(),
            seen: LastSeen::default(),
        };
        let device = paired.view();
        let mut list = self.lock();
        list.push(paired);
        if let Err(e) = self.save(&list) {
            list.pop();
            return Err(e.into());
        }
        Ok((device, token))
    }

    /// Forget every device `gone` picks; how many there were. They are
    /// forgotten here even when the file cannot be written, so the running
    /// server refuses them either way. [`Self::retry_save`] writes the file again.
    pub(crate) fn forget(&self, gone: impl Fn(&Device) -> bool) -> Result<usize, DevicesError> {
        let mut list = self.lock();
        let before = list.len();
        if list
            .iter()
            .any(|p| p.grant() == Grant::Admin && gone(&p.device))
        {
            self.unsaved_admin.store(true, Ordering::Relaxed);
        }
        list.retain(|p| !gone(&p.device));
        let forgotten = before - list.len();
        if forgotten > 0 || self.unsaved.load(Ordering::Relaxed) {
            self.unsaved.store(true, Ordering::Relaxed);
            self.save(&list)?;
        }
        Ok(forgotten)
    }

    /// Forget every admin device. The file is written only when it lists one, so
    /// a write that fails for another device's sake is not this call's error.
    pub(crate) fn forget_admin(&self) -> Result<(), DevicesError> {
        let admin = |d: &Device| d.grant == Grant::Admin;
        let listed = self.lock().iter().any(|p| admin(&p.device));
        if listed || self.unsaved_admin.load(Ordering::Relaxed) {
            self.unsaved.store(true, Ordering::Relaxed);
            self.forget(admin)?;
        }
        Ok(())
    }

    /// Write the file again if it still lists a forgotten device. The call that
    /// forgot the device reported the failure, so one here is not reported.
    pub(crate) fn retry_save(&self) {
        let list = self.lock();
        if self.unsaved.load(Ordering::Relaxed) {
            let _ = self.save(&list);
        }
    }

    fn save(&self, list: &[Paired]) -> io::Result<()> {
        let stored = Stored {
            version: VERSION,
            devices: list
                .iter()
                .map(|p| {
                    let d = p.view();
                    StoredDevice {
                        id: d.id,
                        name: d.name,
                        grant: d.grant,
                        token_sha256: p.hash.clone(),
                        paired_at: d.paired_at,
                        last_seen: d.last_seen,
                    }
                })
                .collect(),
        };
        let text = serde_json::to_string_pretty(&stored)?;
        token::persist(&self.dir, DEVICES_FILE, &text)?;
        self.unsaved.store(false, Ordering::Relaxed);
        self.unsaved_admin.store(false, Ordering::Relaxed);
        Ok(())
    }
}

/// `name` for a list: control and text-direction characters dropped, trimmed,
/// and cut to [`MAX_NAME`] characters. The device may have chosen it.
fn clean_name(name: &str) -> String {
    let printable: String = name
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
        .collect();
    let short: String = printable.trim().chars().take(MAX_NAME).collect();
    short.trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairings_survive_a_reopen_and_the_file_holds_no_token() {
        let dir = tempfile::tempdir().unwrap();
        let devices = Devices::open(dir.path()).unwrap();
        assert!(!dir.path().join(DEVICES_FILE).exists());
        let (ipad, t1) = devices.pair("  iPad\n ", Grant::Admin).unwrap();
        let (_, t2) = devices.pair("Laptop", Grant::Full).unwrap();
        assert_eq!(ipad.name, "iPad");
        devices.lock()[0]
            .seen
            .store(1_800_000_000, Ordering::Relaxed);
        assert_eq!(devices.forget(|d| d.name == "Laptop").unwrap(), 1);

        let path = dir.path().join(DEVICES_FILE);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains(t1.as_str()) && !text.contains(t2.as_str()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }

        let again = Devices::open(dir.path()).unwrap();
        let expected = Device {
            last_seen: Some(1_800_000_000),
            ..ipad
        };
        assert_eq!(again.list(), [expected]);
        assert!(again.lock()[0].hash == t1.hash());
    }

    #[test]
    fn a_failed_write_is_retried_so_a_forgotten_device_does_not_come_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DEVICES_FILE);
        let devices = Devices::open(dir.path()).unwrap();
        devices.pair("iPad", Grant::Admin).unwrap();
        let listed = std::fs::read(&path).unwrap();

        // A folder in the file's place makes the write fail.
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(devices.forget(|_| true).is_err());
        assert!(devices.list().is_empty());
        assert!(devices.pair("Phone", Grant::Read).is_err());
        assert!(devices.list().is_empty());

        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, listed).unwrap();
        assert_eq!(devices.forget(|_| true).unwrap(), 0);
        assert!(Devices::open(dir.path()).unwrap().list().is_empty());
    }

    #[test]
    fn forgetting_the_admin_devices_is_retried_after_a_failed_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DEVICES_FILE);
        let devices = Devices::open(dir.path()).unwrap();
        devices.pair("iPad", Grant::Admin).unwrap();
        devices.pair("Phone", Grant::Read).unwrap();
        let listed = std::fs::read(&path).unwrap();

        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        // The second call finds no admin device in the list, but the file may
        // still hold one, so it is an error too.
        assert!(devices.forget_admin().is_err());
        assert!(devices.forget_admin().is_err());
        assert_eq!(devices.list().len(), 1);

        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, listed).unwrap();
        devices.forget_admin().unwrap();
        let left = Devices::open(dir.path()).unwrap().list();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].name, "Phone");
    }

    #[test]
    fn a_damaged_or_newer_file_is_an_error_and_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(DEVICES_FILE);
        let short_hash = r#"{"version":1,"devices":[{"id":"a","name":"a","grant":"full","tokenSha256":"ab","pairedAt":1,"lastSeen":null}]}"#;
        for text in ["", "{}", r#"{"version":2,"devices":[]}"#, short_hash] {
            std::fs::write(&path, text).unwrap();
            let res = Devices::open(dir.path());
            assert!(matches!(res, Err(DevicesError::BadFile { .. })), "{text}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
    }

    #[test]
    fn names_are_cleaned_and_cut() {
        assert_eq!(clean_name("\u{1b}[31m a\tb "), "[31m ab");
        assert_eq!(clean_name("iPad\u{202E}daPi"), "iPaddaPi");
        assert_eq!(clean_name(&"é".repeat(100)).chars().count(), MAX_NAME);
    }
}
