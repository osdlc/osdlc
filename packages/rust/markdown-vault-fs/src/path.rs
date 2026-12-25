//! Vault-relative paths: the containment guard and the `_system/` rules.
//!
//! The guard lives in the `path-guard` crate. [`Guard`], [`PathError`],
//! [`Resolver`] and the text checks in [`lexical`] are re-exported here, so a
//! vault caller needs one dependency. [`guard`] is a guard over a [`Vfs`], for
//! code that reads the vault through one.

use std::io;
use std::path::{Path, PathBuf};

pub use path_guard::{Guard, PathError, Resolver, lexical};
use vfs_seam::Vfs;

/// A [`Resolver`] that asks a [`Vfs`]: links resolve through
/// [`Vfs::canonicalize`] and [`Vfs::read_link`], and a path that is not there
/// fails, as the resolver contract requires: with the host's own error, or
/// `NotFound` where its `canonicalize` only folds the text. Over a host with
/// no links (an in-memory tree) the containment check is lexical.
#[derive(Clone, Copy)]
pub struct VfsResolver<'a>(pub &'a dyn Vfs);

impl std::fmt::Debug for VfsResolver<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("VfsResolver").finish_non_exhaustive()
    }
}

impl Resolver for VfsResolver<'_> {
    fn canonicalize(&self, p: &Path) -> io::Result<PathBuf> {
        let real = self
            .0
            .canonicalize(p)
            .map_err(vfs_seam::VfsError::into_io_error)?;
        if !self.0.exists(p) {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "no such file or directory",
            ));
        }
        Ok(real)
    }

    fn read_link(&self, p: &Path) -> io::Result<PathBuf> {
        self.0
            .read_link(p)
            .map_err(vfs_seam::VfsError::into_io_error)
    }
}

/// The containment guard over `vfs`.
pub fn guard(vfs: &dyn Vfs) -> Guard<VfsResolver<'_>> {
    Guard::new(VfsResolver(vfs))
}

/// The `_system/` prefix, as a policy rather than as a string literal.
///
/// A vault-relative path is spelled with `/` (see [`lexical::validate_relative`], which
/// folds backslashes) and the prefix is eight bytes long including that
/// separator — the constant is here so no consumer has to know either fact.
pub const SYSTEM_PREFIX: &str = "_system/";

/// Whether `rel` is under `_system/` — **case-insensitively**.
///
/// # The one predicate for the policy
///
/// `_system/**` is where the notes that carry a contract live, and
/// two kinds of caller enforce that: a writer runs corpus validation on a
/// write there, and a rename planner (such as `markdown-relink`) refuses a
/// rename that crosses the boundary in either direction. Those are the same policy and they now
/// ask the same function.
///
/// It lives here because this is the lowest crate both enforcers can depend on,
/// so it is where the single copy has to sit.
///
/// # Why case-insensitive
///
/// The prefix is a proxy for "this file is a config note", and on the two
/// filesystems most users run on it is a case-insensitive one:
/// `_System/ocr.md` and `_system/ocr.md` are the same file on macOS and on
/// Windows. A case-sensitive check lets a write — or a *rename*, which is a
/// write with a longer reach — land content in that file with the corpus
/// validation skipped. Matching case-insensitively costs a Linux vault
/// nothing: a genuinely distinct `_System/` directory there is treated as
/// configuration too, which is the conservative direction to be wrong in.
///
/// # Other spellings of the same folder
///
/// Case is not all a file system ignores. A few letters fold to `s` or `st`
/// (`ſ`, and the `ſt` and `st` ligatures), HFS+ and a case-folding ext4 folder
/// skip characters that draw nothing, Windows drops a `.` at the end of a
/// folder name, and NTFS opens `_system::$INDEX_ALLOCATION` as the folder.
/// All of these count as `_system/` here, on every platform, and so does any
/// run of dots and spaces at the end.
pub fn is_system_path(rel: &str) -> bool {
    system_prefix(rel).is_some()
}

/// The length of the `_system/` prefix of `rel` as it is spelled, or `None`.
fn system_prefix(rel: &str) -> Option<usize> {
    let end = rel.find('/')?;
    // What follows a `:` names an NTFS stream of the folder.
    let name = rel[..end].split(':').next().unwrap_or_default();
    let mut folded = String::with_capacity(name.len());
    for c in name.chars().filter(|&c| !is_ignorable(c)) {
        match c {
            '\u{17f}' => folded.push('s'),
            '\u{fb05}' | '\u{fb06}' => folded.push_str("st"),
            c => folded.push(c.to_ascii_lowercase()),
        }
    }
    let system = &SYSTEM_PREFIX[..SYSTEM_PREFIX.len() - 1];
    (folded.trim_end_matches(['.', ' ']) == system).then_some(end + 1)
}

/// Whether a file system that folds names may skip `c`: Unicode's
/// `Default_Ignorable_Code_Point`, and the characters HFS+ skips, which are
/// all among them.
pub(crate) fn is_ignorable(c: char) -> bool {
    matches!(c,
        '\u{ad}'
        | '\u{34f}'
        | '\u{61c}'
        | '\u{115f}'..='\u{1160}'
        | '\u{17b4}'..='\u{17b5}'
        | '\u{180b}'..='\u{180f}'
        | '\u{200b}'..='\u{200f}'
        | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}'
        | '\u{3164}'
        | '\u{fe00}'..='\u{fe0f}'
        | '\u{feff}'
        | '\u{ffa0}'
        | '\u{fff0}'..='\u{fff8}'
        | '\u{1bca0}'..='\u{1bca3}'
        | '\u{1d173}'..='\u{1d17a}'
        | '\u{e0000}'..='\u{e0fff}')
}

/// `rel` with its `_system/` prefix in canonical lower case, or `None` when it
/// is not a `_system/` path at all.
///
/// The corpus routes on the path string, so recognising `_System/…` as
/// configuration is only half the fix: handed through as typed it matches no
/// contract, and "no contract matches this path" is an *advisory*
/// result, which lets the write through. Canonicalising the prefix is what makes the same file
/// reach the same contract under either spelling. Only the prefix is touched —
/// the rest of the path is the corpus's business and a note's own name is
/// case-sensitive data.
///
/// The answer is for routing, not for opening a file: where a file system
/// tells two spellings apart, `_system./a.md` is another file than
/// `_system/a.md`.
pub fn system_route(rel: &str) -> Option<String> {
    system_prefix(rel).map(|end| format!("{SYSTEM_PREFIX}{}", &rel[end..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_system_prefix_is_matched_case_insensitively() {
        // The whole reason one predicate serves every guard: on macOS and
        // Windows `_System/x.md` IS `_system/x.md`, so any spelling of it has
        // to answer the same wherever it is asked.
        assert!(is_system_path("_system/ocr.md"));
        assert!(is_system_path("_System/ocr.md"));
        assert!(is_system_path("_SYSTEM/ocr.md"));
        assert!(is_system_path("_SyStEm/scheduled_tasks/nightly.md"));
    }

    #[test]
    fn every_spelling_a_file_system_reads_as_system_counts() {
        for name in [
            "_\u{17f}ystem",
            "_SY\u{fb06}em",
            "_sy\u{fb05}em",
            "_sys\u{200d}tem",
            "\u{feff}_system",
            "_system.",
            "_System. .",
            "_sys\u{ad}tem",
            "_sys\u{200b}tem",
            "_system\u{fe0f}",
            "_system.\u{200d}",
            "_system::$INDEX_ALLOCATION",
            "_System:$I30:$INDEX_ALLOCATION",
        ] {
            let rel = format!("{name}/ocr.md");
            assert!(is_system_path(&rel), "{name:?}");
            assert_eq!(system_route(&rel).as_deref(), Some("_system/ocr.md"));
        }
        for name in [
            "_syst\u{e9}m",
            ".",
            "",
            "_system.x",
            "_sys tem",
            "_sy\u{fb06}emic",
            ":_system",
        ] {
            assert!(!is_system_path(&format!("{name}/ocr.md")), "{name:?}");
        }
    }

    #[test]
    fn only_the_prefix_counts_as_system() {
        assert!(!is_system_path("_systemic/x.md"));
        assert!(!is_system_path("Notes/_system/x.md"));
        assert!(!is_system_path("_system"), "the separator is part of it");
        assert!(!is_system_path(""));
    }

    #[cfg(unix)]
    #[test]
    fn the_vfs_guard_keeps_paths_inside_the_vault() {
        let vfs = vfs_seam::MemVfs::new();
        vfs.insert("/v/Notes/a.md", "x").unwrap();
        let g = guard(&vfs);
        assert_eq!(
            g.resolve(Path::new("/v"), "Notes/a.md").unwrap(),
            Path::new("/v/Notes/a.md")
        );
        // Not there yet is fine: a rename destination.
        assert!(g.resolve(Path::new("/v"), "Notes/new.md").is_ok());
        assert!(g.resolve(Path::new("/v"), "../etc/passwd").is_err());
    }

    #[test]
    fn the_vfs_resolver_says_a_missing_path_is_not_found() {
        let vfs = vfs_seam::MemVfs::new();
        vfs.insert("/v/a.md", "x").unwrap();
        let resolver = VfsResolver(&vfs);
        assert_eq!(
            resolver.canonicalize(Path::new("/v/./a.md")).unwrap(),
            Path::new("/v/a.md")
        );
        let missing = resolver.canonicalize(Path::new("/v/b.md")).unwrap_err();
        assert_eq!(missing.kind(), io::ErrorKind::NotFound);
    }

    #[cfg(unix)]
    #[test]
    fn the_vfs_resolver_keeps_the_hosts_own_error() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.md"), "x").unwrap();
        // A path through a file is refused as such, not called missing.
        let through = dir.path().join("a.md/b.md");
        let real = std::fs::canonicalize(&through).unwrap_err();
        assert_eq!(real.kind(), io::ErrorKind::NotADirectory);
        let asked = VfsResolver(&vfs_seam::NativeVfs)
            .canonicalize(&through)
            .unwrap_err();
        assert_eq!(asked.kind(), real.kind());
    }

    #[test]
    fn the_route_canonicalises_the_prefix_and_nothing_else() {
        // The corpus routes on the string, so a mis-cased prefix has to reach
        // the same contract — while the note's own name stays case-sensitive
        // data.
        assert_eq!(
            system_route("_System/Scheduled_Tasks/Nightly.md").as_deref(),
            Some("_system/Scheduled_Tasks/Nightly.md")
        );
        assert_eq!(system_route("Notes/a.md"), None);
    }
}
