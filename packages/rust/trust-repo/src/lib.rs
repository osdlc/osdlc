//! Per-user consent to run a repository's own scripts.
//!
//! A tool cannot take this permission from a file inside the repository, which could grant
//! itself. A person grants it once per repository; the grant is one marker file per trusted root,
//! in a folder per tool under the XDG state home, outside every checkout.
//!
//! Ports the whole-repository part of `@osdlc/trust-repo` and shares its store. That package's
//! per-scope grants (the `<marker>.scopes/` folders) and its grants on a repository's name
//! (`host/owner/name`) are left alone. The crate reads no environment and starts no
//! program: the caller passes the variables and the home folder, so a test never touches the real
//! store.

#![forbid(unsafe_code)]

use std::io;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

mod placement;

/// The folder under `<state home>/<tool>/` that holds the marker files.
pub const TRUST_MARKER_DIR: &str = "trusted";

/// Owner read and write only: no other local user can read a marker.
#[cfg(unix)]
const MARKER_MODE: u32 = 0o600;
/// Owner only: no other local user can list the trusted repositories.
#[cfg(unix)]
const DIR_MODE: u32 = 0o700;
/// The most characters of a folder's name a marker's name takes. With the 17 of `-<digest>` and
/// the 18 a temporary file adds, it is the 255 a file name can have. A shorter limit would rename
/// markers this crate has written, and so lose their grants.
const MAX_SLUG: usize = 220;

/// What can go wrong with the store.
#[derive(Debug, thiserror::Error)]
pub enum TrustError {
    /// A root that cannot be resolved: it is relative or empty, or is or leads to a path that is
    /// too long for the operating system.
    #[error("cannot resolve {path}: {source}")]
    Resolve {
        /// The root as given.
        path: PathBuf,
        /// Why it cannot be resolved.
        source: path_guard::PathError,
    },
    /// The store's folder or a marker cannot be read or written.
    #[error("cannot read or write the trust store at {path}: {source}")]
    Io {
        /// The store folder or marker file.
        path: PathBuf,
        /// The underlying failure.
        source: io::Error,
    },
    /// The store is the repository it is asked about, or is inside it. Whoever can write in that
    /// repository could write its grant.
    #[error(
        "the trust store {store} is inside the repository {root}, which could grant itself trust; \
         keep the store outside it"
    )]
    StoreInRepository {
        /// The store's folder, as given.
        store: PathBuf,
        /// The resolved root of the repository that holds it.
        root: PathBuf,
    },
}

impl TrustError {
    fn io(path: &Path, source: io::Error) -> TrustError {
        TrustError::Io {
            path: path.to_path_buf(),
            source,
        }
    }
}

/// Where `tool`'s store lives: `$XDG_STATE_HOME/<tool>/trusted`, else
/// `<home>/.local/state/<tool>/trusted`.
///
/// `XDG_STATE_HOME` counts when not blank and absolute once a leading `~` is expanded against
/// `home` (direnv, `.env` loaders and CI files pass a literal `~` through). A relative value is
/// ignored, per the XDG spec: it would put the store under the working folder, which can be the
/// repository being judged.
pub fn trust_store_dir(tool: &str, var: &dyn Fn(&str) -> Option<String>, home: &Path) -> PathBuf {
    let state_home = var("XDG_STATE_HOME")
        .map(|raw| raw.trim().to_owned())
        .filter(|raw| !raw.is_empty())
        .map(|raw| expand_tilde(&raw, home))
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| home.join(".local").join("state"));
    state_home.join(tool).join(TRUST_MARKER_DIR)
}

/// `raw` with a leading `~` (alone, or before `/`) replaced by `home`.
fn expand_tilde(raw: &str, home: &Path) -> PathBuf {
    if raw == "~" {
        home.to_path_buf()
    } else if let Some(rest) = raw.strip_prefix("~/") {
        // Joined as it is, a rest that starts with a separator (`~//x`) would replace `home`.
        home.join(rest.trim_start_matches(std::path::is_separator))
    } else {
        PathBuf::from(raw)
    }
}

/// `path` resolved as [`TrustStore::resolve_root`] says.
fn real_path(path: &Path) -> Result<PathBuf, TrustError> {
    path_guard::Guard::std()
        .real_path(path)
        .map_err(|source| TrustError::Resolve {
            path: path.to_path_buf(),
            source,
        })
}

/// A name safe on every file system: each character outside `A-Za-z0-9._-` becomes `-`, one per
/// UTF-16 unit, as the TypeScript library's regular expression replaces them.
fn slug(raw: &str) -> String {
    raw.chars()
        .flat_map(|c| {
            let keep = c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-');
            let (c, n) = if keep { (c, 1) } else { ('-', c.len_utf16()) };
            std::iter::repeat_n(c, n)
        })
        .collect()
}

/// The first 16 hex characters of the SHA-256 of `bytes`.
fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// `<slug(basename)>-<digest(root)>`, with `root` standing in for a missing basename and the slug
/// cut at [`MAX_SLUG`].
fn marker_name(resolved: &Path) -> String {
    let base = resolved
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "root".to_owned());
    let mut name = slug(&base);
    name.truncate(MAX_SLUG);
    format!("{name}-{}", digest(resolved.as_os_str().as_encoded_bytes()))
}

/// Whether `name` has the form [`marker_name`] gives: `<slug>-<16 lower-case hex>`. No temporary
/// file (`.vfs-seam-<12 hex>.tmp`) and no folder of per-scope grants (`<marker>.scopes`) has it.
fn is_marker_name(name: &str) -> bool {
    name.rsplit_once('-').is_some_and(|(base, hash)| {
        !base.is_empty()
            && slug(base) == base
            && hash.len() == 16
            && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// What a marker's text can hold as its root, the form this crate writes first: the whole text
/// but its last newline, since a root can hold a line break. Then, for a marker edited by hand,
/// its first line, as it is and without a carriage return.
fn held_roots(text: &[u8]) -> [&[u8]; 3] {
    let whole = text.strip_suffix(b"\n").unwrap_or(text);
    let first = text.split(|&b| b == b'\n').next().unwrap_or_default();
    [whole, first, first.strip_suffix(b"\r").unwrap_or(first)]
}

/// The root that the marker `name` with this text is a grant for: the one it holds and is named
/// after. `None` for a blank or damaged marker, and for one that was renamed or copied.
fn granted_root(name: &str, text: &[u8]) -> Option<PathBuf> {
    held_roots(text)
        .into_iter()
        .filter(|root| !root.is_empty())
        .filter_map(path_of)
        .find(|root| marker_name(root) == name)
}

/// The path with these bytes. `None` off Unix when they are not UTF-8.
fn path_of(bytes: &[u8]) -> Option<PathBuf> {
    #[cfg(unix)]
    let path = {
        let bytes: &std::ffi::OsStr = std::os::unix::ffi::OsStrExt::from_bytes(bytes);
        Some(PathBuf::from(bytes))
    };
    #[cfg(not(unix))]
    let path = std::str::from_utf8(bytes).ok().map(PathBuf::from);
    path
}

/// What [`TrustStore::trust`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustResult {
    /// The resolved root the grant is keyed on.
    pub root: PathBuf,
    /// The marker file that holds the grant.
    pub marker: PathBuf,
    /// The grant was there before the call, and nothing was written.
    pub already_trusted: bool,
}

/// A store of whole-repository grants: a folder of marker files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustStore {
    dir: PathBuf,
    share_worktrees: bool,
}

impl TrustStore {
    /// The store whose markers are in `dir` (for a tool, [`trust_store_dir`]).
    #[must_use]
    pub fn at(dir: PathBuf) -> TrustStore {
        TrustStore {
            dir,
            share_worktrees: false,
        }
    }

    /// This store, with a linked worktree sharing the grant of its main checkout. Off unless this
    /// is called, since it widens what a grant covers.
    ///
    /// A folder is a worktree of a main checkout only when that checkout's own `.git` has it
    /// registered, as `git worktree add` does. Then [`TrustStore::is_trusted`] also takes the main
    /// checkout's grant, [`TrustStore::trust`] records the grant for the main checkout, so it
    /// covers every worktree, and [`TrustStore::untrust`] removes both. The worktree can hold any
    /// branch, so one grant covers the code of every branch checked out in one.
    #[must_use]
    pub fn share_with_worktrees(mut self) -> TrustStore {
        self.share_worktrees = true;
        self
    }

    /// The folder of marker files.
    #[must_use]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// The key a root's grant is stored under: its real path, as much of it as exists, with the
    /// missing rest kept as written but for a `.` or `..`, which is folded. Two paths to one
    /// repository (a symlinked checkout) share one grant, and a deleted repository's grant can
    /// still be found and removed.
    ///
    /// # Errors
    /// [`TrustError::Resolve`] when `root` is relative or empty, or when it is or leads to a path
    /// that is too long for the operating system.
    pub fn resolve_root(&self, root: &Path) -> Result<PathBuf, TrustError> {
        real_path(root)
    }

    /// The resolved roots whose grants cover `resolved`: first the one [`TrustStore::trust`] writes
    /// a grant for, and after it the folder itself, when it is a worktree that shares.
    fn covering(&self, resolved: PathBuf) -> Vec<PathBuf> {
        let main = self
            .share_worktrees
            .then(|| placement::main_checkout_of(&resolved))
            .flatten();
        main.into_iter().chain([resolved]).collect()
    }

    /// [`TrustStore::covering`], refused when the store is inside any of them.
    fn covering_outside(&self, root: &Path) -> Result<Vec<PathBuf>, TrustError> {
        let roots = self.covering(self.resolve_root(root)?);
        for root in &roots {
            placement::require_store_outside(&self.dir, root)?;
        }
        Ok(roots)
    }

    /// The marker file [`TrustStore::trust`] writes for `root`, whether it exists or not.
    ///
    /// # Errors
    /// As [`TrustStore::resolve_root`].
    pub fn marker_path(&self, root: &Path) -> Result<PathBuf, TrustError> {
        let roots = self.covering(self.resolve_root(root)?);
        Ok(self.dir.join(marker_name(&roots[0])))
    }

    /// Whether `root` has a grant: its marker exists and holds the resolved root. A blank or
    /// damaged marker is no grant, and [`TrustStore::list`] leaves it out too. Nothing in a store
    /// that is inside `root` is a grant for it, since the repository could have written it.
    ///
    /// # Errors
    /// As [`TrustStore::resolve_root`]; [`TrustError::Io`] when the marker cannot be read.
    pub fn is_trusted(&self, root: &Path) -> Result<bool, TrustError> {
        let roots = match self.covering_outside(root) {
            Err(TrustError::StoreInRepository { .. }) => return Ok(false),
            roots => roots?,
        };
        for root in roots {
            if has_grant(&self.dir.join(marker_name(&root)), &root)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Records a grant for `root`, or writes nothing when it has one. The marker is written to a
    /// temporary file and renamed, so a half-written one is never read. On Unix, looser modes of
    /// the folder and of markers are tightened to 0700 and 0600; no other file is touched.
    ///
    /// # Errors
    /// As [`TrustStore::is_trusted`]; [`TrustError::StoreInRepository`] when the store is inside
    /// `root`; [`TrustError::Io`] when the folder or marker is unwritable.
    pub fn trust(&self, root: &Path) -> Result<TrustResult, TrustError> {
        let resolved = self.covering_outside(root)?.swap_remove(0);
        let marker = self.dir.join(marker_name(&resolved));
        let already_trusted = has_grant(&marker, &resolved)?;
        if !already_trusted {
            create_dir(&self.dir)?;
            let mut text = resolved.as_os_str().as_encoded_bytes().to_vec();
            text.push(b'\n');
            etag_write::write_atomic(&marker, &text).map_err(|error| {
                let source = match error {
                    etag_write::WriteError::Io { source, .. } => source,
                    other => io::Error::other(other.to_string()),
                };
                TrustError::io(&marker, source)
            })?;
        }
        self.tighten(&marker);
        Ok(TrustResult {
            root: resolved,
            marker,
            already_trusted,
        })
    }

    /// Removes `root`'s grant. `false` when there was none. It works for a store inside `root` too,
    /// so a grant there can be cleaned up.
    ///
    /// # Errors
    /// As [`TrustStore::resolve_root`]; [`TrustError::Io`] when a marker cannot be read or removed.
    pub fn untrust(&self, root: &Path) -> Result<bool, TrustError> {
        let mut removed = false;
        for root in self.covering(self.resolve_root(root)?) {
            let marker = self.dir.join(marker_name(&root));
            if !has_grant(&marker, &root)? {
                continue;
            }
            match std::fs::remove_file(&marker) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => {
                    return Err(TrustError::io(&marker, error));
                }
                _ => removed = true,
            }
        }
        Ok(removed)
    }

    /// Every root with a grant, sorted; empty when the folder is missing. Files and folders not
    /// named as a marker are skipped unread, temporary files and per-scope folders among them. So
    /// are blank markers, markers that hold another root than the one they are named after (a
    /// renamed or copied marker), and `@osdlc/trust-repo`'s grants on a repository's name
    /// (`host/owner/name`), which is not a path.
    ///
    /// # Errors
    /// [`TrustError::Io`] when the folder, or a file named as a marker, exists and cannot be read.
    pub fn list(&self) -> Result<Vec<PathBuf>, TrustError> {
        let entries = match std::fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(TrustError::io(&self.dir, error)),
        };
        let mut roots = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|error| TrustError::io(&self.dir, error))?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_marker_name(&name) {
                continue;
            }
            let root = read_marker(&entry.path())?.and_then(|text| granted_root(&name, &text));
            roots.extend(root.filter(|root| root.is_absolute()));
        }
        roots.sort_by(|a, b| a.as_os_str().cmp(b.as_os_str()));
        Ok(roots)
    }

    /// On Unix, tightens the folder to 0700, and to 0600 `marker` and every regular file named as
    /// the marker of the root or repository name it holds. A marker
    /// that is a link is left alone, since chmod would change its target outside the store. A mode
    /// it cannot change is left as it is: the grant is written either way.
    fn tighten(&self, marker: &Path) {
        #[cfg(unix)]
        {
            tighten_one(&self.dir, DIR_MODE);
            if std::fs::symlink_metadata(marker).is_ok_and(|meta| meta.is_file()) {
                tighten_one(marker, MARKER_MODE);
            }
            let Ok(entries) = std::fs::read_dir(&self.dir) else {
                return;
            };
            for entry in entries.flatten() {
                let is_file = entry.file_type().is_ok_and(|kind| kind.is_file());
                let name = entry.file_name().to_string_lossy().into_owned();
                let named = is_file
                    && is_marker_name(&name)
                    && matches!(
                        read_marker(&entry.path()),
                        Ok(Some(text)) if granted_root(&name, &text).is_some()
                    );
                if named {
                    tighten_one(&entry.path(), MARKER_MODE);
                }
            }
        }
        #[cfg(not(unix))]
        let _ = marker;
    }
}

/// Makes `dir` and its missing parents, 0700 on Unix.
fn create_dir(dir: &Path) -> Result<(), TrustError> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, DIR_MODE);
    builder
        .create(dir)
        .map_err(|error| TrustError::io(dir, error))
}

/// Sets `path`'s permission bits to `mode` when they include a bit `mode` does not allow.
#[cfg(unix)]
fn tighten_one(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    let Ok(meta) = std::fs::metadata(path) else {
        return;
    };
    let bits = meta.permissions().mode() & 0o777;
    if bits & !mode != 0 {
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode));
    }
}

/// Whether the file at `marker` is the grant of `resolved`: it holds that root.
fn has_grant(marker: &Path, resolved: &Path) -> Result<bool, TrustError> {
    let root = resolved.as_os_str().as_encoded_bytes();
    Ok(read_marker(marker)?.is_some_and(|text| held_roots(&text).contains(&root)))
}

/// A marker's text; `None` for no marker or a folder.
fn read_marker(path: &Path) -> Result<Option<Vec<u8>>, TrustError> {
    match std::fs::read(path) {
        Ok(text) => Ok(Some(text)),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::IsADirectory
            ) =>
        {
            Ok(None)
        }
        Err(error) => Err(TrustError::io(path, error)),
    }
}

/// Why [`ExecGate::allow_exec`] came out as it did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateReason {
    /// The tool's setting is on and the root is trusted.
    Allowed,
    /// The per-run flag allowed this run.
    AllowedByFlag,
    /// The root has no grant.
    Untrusted,
    /// The tool's setting, or a per-run flag of `false`, turned it off.
    ConfiguredOff,
}

/// Whether a repository's code may run, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecGate {
    /// Whether the repository's code may run.
    pub allow_exec: bool,
    /// The tool's configured value, before trust.
    pub configured: bool,
    /// Whether the root has a grant; `false` when a flag meant the store was not read.
    pub trusted: bool,
    /// Why `allow_exec` is what it is.
    pub reason: GateReason,
    /// The resolved root the answer is keyed on.
    pub root: PathBuf,
}

/// Combines the tool's configured value, a per-run flag and the store into one answer.
///
/// | flag   | configured | trusted  | allow_exec | reason          |
/// |--------|------------|----------|------------|-----------------|
/// | false  | any        | not read | false      | ConfiguredOff   |
/// | true   | any        | not read | true       | AllowedByFlag   |
/// | none   | false      | any      | false      | ConfiguredOff   |
/// | none   | true       | false    | false      | Untrusted       |
/// | none   | true       | true     | true       | Allowed         |
///
/// A flag answers without reading the store, so a missing or unreadable store cannot block it;
/// [`ExecGate::trusted`] is then `false`. A flag of `true` is one run's consent and is never
/// saved: saved, it would be a lasting grant nobody remembers giving.
///
/// # Errors
/// As [`TrustStore::is_trusted`].
pub fn resolve_exec_gate(
    store: &TrustStore,
    root: &Path,
    configured: bool,
    flag: Option<bool>,
) -> Result<ExecGate, TrustError> {
    let root = store.resolve_root(root)?;
    if let Some(flag) = flag {
        return Ok(ExecGate {
            allow_exec: flag,
            configured,
            trusted: false,
            reason: if flag {
                GateReason::AllowedByFlag
            } else {
                GateReason::ConfiguredOff
            },
            root,
        });
    }
    let trusted = store.is_trusted(&root)?;
    let (allow_exec, reason) = if !configured {
        (false, GateReason::ConfiguredOff)
    } else if !trusted {
        (false, GateReason::Untrusted)
    } else {
        (true, GateReason::Allowed)
    };
    Ok(ExecGate {
        allow_exec,
        configured,
        trusted,
        reason,
        root,
    })
}

/// The sentence a tool shows when it withheld something from an untrusted repository. `verb` is
/// the trust command (`trust`); `flag` the per-run flag, `None` where the command has none.
#[must_use]
pub fn withheld_hint(tool: &str, verb: &str, flag: Option<&str>) -> String {
    let per_run = flag.map_or_else(String::new, |flag| {
        format!(", or pass {flag} for this run only")
    });
    format!("this repository is not trusted — run \"{tool} {verb}\" to trust it{per_run}")
}

/// The README's example runs as a doc test.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;

#[cfg(test)]
mod tests;
