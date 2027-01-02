//! Locating the git checkout containing a path, and finding the checkouts
//! inside a directory, by reading the filesystem only, with no git process.
//! Every other query in this crate runs git (see [`Git::top_level`]). These
//! exist for callers that must not depend on a git binary being present, or
//! that run before it would be safe to spawn one.
//!
//! [`Git::top_level`]: crate::Git::top_level

use std::fmt;
use std::path::{Path, PathBuf};

use crate::paths::absolute;

/// The git checkout containing `path`: the nearest ancestor (`path` itself
/// included) carrying a `.git` entry, or `None` when none does.
///
/// `.git` is a directory in a main checkout and a file (`gitdir: <path>`) in
/// a linked worktree; either counts. `path` may be a file or a directory. A
/// file, or anything that cannot be read (it does not exist yet, say),
/// starts the walk from its parent. A relative `path` is taken from the
/// current directory, and the answer is absolute.
#[must_use]
pub fn checkout_root(path: impl AsRef<Path>) -> Option<PathBuf> {
    let mut dir = absolute(path.as_ref());
    if !dir.is_dir() {
        dir.pop();
    }
    loop {
        if dir.join(".git").exists() {
            return Some(dir);
        }
        if !dir.pop() {
            return None;
        }
    }
}

/// How far below the search root [`scan_for_checkouts`] looks by default.
pub const DEFAULT_MAX_DEPTH: usize = 3;

/// Directories read before the walk warns that the tree is very large.
pub const DEFAULT_WARN_AFTER: usize = 10_000;

/// The callback that hears the large-tree warning.
type OnWarn<'a> = Box<dyn FnMut(&str) + 'a>;

/// How [`scan_for_checkouts`] walks.
pub struct DiscoverCheckoutsOptions<'a> {
    max_depth: usize,
    warn_after: Option<usize>,
    on_warn: Option<OnWarn<'a>>,
}

impl Default for DiscoverCheckoutsOptions<'_> {
    fn default() -> Self {
        Self {
            max_depth: DEFAULT_MAX_DEPTH,
            warn_after: Some(DEFAULT_WARN_AFTER),
            on_warn: None,
        }
    }
}

impl fmt::Debug for DiscoverCheckoutsOptions<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DiscoverCheckoutsOptions")
            .field("max_depth", &self.max_depth)
            .field("warn_after", &self.warn_after)
            .field("on_warn", &self.on_warn.as_ref().map(|_| "custom"))
            .finish()
    }
}

impl<'a> DiscoverCheckoutsOptions<'a> {
    /// The defaults: [`DEFAULT_MAX_DEPTH`], [`DEFAULT_WARN_AFTER`], and a
    /// warning on stderr.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Levels below the search root to look; 1 is its direct children.
    #[must_use]
    pub fn max_depth(mut self, levels: usize) -> Self {
        self.max_depth = levels;
        self
    }

    /// Directories read before the warning fires, once; `None` never warns.
    #[must_use]
    pub fn warn_after(mut self, directories: Option<usize>) -> Self {
        self.warn_after = directories;
        self
    }

    /// Called once, during the walk, when the search root turns out to be
    /// very large, instead of the default line on stderr: a slow walk should
    /// say why while it is still running. `|_| {}` silences it.
    #[must_use]
    pub fn on_warn(mut self, warn: impl FnMut(&str) + 'a) -> Self {
        self.on_warn = Some(Box::new(warn));
        self
    }
}

/// What [`scan_for_checkouts`] found and read.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CheckoutScan {
    /// The checkouts found, sorted, as absolute paths.
    pub checkouts: Vec<PathBuf>,
    /// Directories read, the search root included.
    pub directories_scanned: usize,
    /// Directories left unopened because the depth limit stopped the walk
    /// there. A non-zero count is the reason to suspect a missing checkout.
    pub depth_limited: usize,
}

struct Walk<'o, 'a> {
    root: PathBuf,
    max_depth: usize,
    warn_after: Option<usize>,
    on_warn: &'o mut Option<OnWarn<'a>>,
    warned: bool,
    scan: CheckoutScan,
}

impl Walk<'_, '_> {
    fn visit(&mut self, at: &Path, depth: usize) {
        if depth > self.max_depth {
            self.scan.depth_limited += 1;
            return;
        }
        let Ok(entries) = std::fs::read_dir(at) else {
            return;
        };
        self.scan.directories_scanned += 1;
        if !self.warned
            && self
                .warn_after
                .is_some_and(|limit| self.scan.directories_scanned > limit)
        {
            self.warned = true;
            let message = format!(
                "scanning a very large tree under {} — {} directories so far, and still going",
                self.root.display(),
                self.scan.directories_scanned,
            );
            match self.on_warn {
                Some(warn) => warn(&message),
                // stderr, not stdout: a library's diagnostic must not land in
                // a host's structured output.
                None => eprintln!("{message}"),
            }
        }
        for entry in entries.flatten() {
            let candidate = entry.path();
            let hidden = entry.file_name().as_encoded_bytes().starts_with(b".");
            // A hidden child costs the one `.git` test, which a file fails too.
            if !hidden && !candidate.is_dir() {
                continue;
            }
            if candidate.join(".git").exists() {
                self.scan.checkouts.push(candidate);
                continue;
            }
            if hidden {
                continue;
            }
            self.visit(&candidate, depth + 1);
        }
    }
}

/// The checkouts under `dir`, with counts of what the walk read.
///
/// The walk descends through directories that are not checkouts and stops
/// at the ones that are, because people group repositories (an owner
/// directory per forge org, a folder per client) and a checkout's own
/// `node_modules`, `vendor` and nested worktrees are then never entered. A
/// search root that is a checkout answers itself alone.
///
/// A child whose name starts with a dot is not entered, and nothing deeper
/// than the depth limit is, so a bad search root does not become a walk of
/// the whole disk. Such a child is still an answer when it is a checkout
/// itself, such as a clone of an owner's `.github` repository. Past the
/// warning threshold the walk says so and keeps going, since the usual cause
/// is a search root pointed at the wrong place.
///
/// It reads the filesystem only: a directory read per directory entered and
/// a metadata read per child. A linked worktree answers as a checkout here,
/// since both carry a `.git` entry; a caller that wants one row per
/// repository resolves each through [`Git::main_checkout`] and
/// de-duplicates. An unreadable directory contributes nothing.
///
/// [`Git::main_checkout`]: crate::Git::main_checkout
#[must_use]
pub fn scan_for_checkouts(
    dir: impl AsRef<Path>,
    opts: DiscoverCheckoutsOptions<'_>,
) -> CheckoutScan {
    let root = absolute(dir.as_ref());
    if root.join(".git").exists() {
        return CheckoutScan {
            checkouts: vec![root],
            ..CheckoutScan::default()
        };
    }
    let DiscoverCheckoutsOptions {
        max_depth,
        warn_after,
        mut on_warn,
    } = opts;
    let mut walk = Walk {
        root: root.clone(),
        max_depth,
        warn_after,
        on_warn: &mut on_warn,
        warned: false,
        scan: CheckoutScan::default(),
    };
    walk.visit(&root, 1);
    let mut scan = walk.scan;
    // In UTF-16 order, as JavaScript's default sort leaves the twin's.
    scan.checkouts
        .sort_by_cached_key(|path| path.to_string_lossy().encode_utf16().collect::<Vec<_>>());
    scan
}

/// The checkouts under `dir`, sorted, as absolute paths:
/// [`scan_for_checkouts`] without the counts.
#[must_use]
pub fn discover_checkouts(
    dir: impl AsRef<Path>,
    opts: DiscoverCheckoutsOptions<'_>,
) -> Vec<PathBuf> {
    scan_for_checkouts(dir, opts).checkouts
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn tree(paths: &[&str]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for path in paths {
            let full = dir.path().join(path);
            if let Some(file) = path.strip_suffix(".git-file") {
                fs::create_dir_all(dir.path().join(file)).unwrap();
                fs::write(dir.path().join(file).join(".git"), "gitdir: /x\n").unwrap();
            } else {
                fs::create_dir_all(full).unwrap();
            }
        }
        dir
    }

    #[test]
    fn checkout_root_walks_up_from_a_file_or_a_missing_path() {
        let dir = tree(&["a/.git", "a/b/c", "w.git-file"]);
        let a = dir.path().join("a");
        assert_eq!(checkout_root(a.join("b/c")), Some(a.clone()));
        assert_eq!(checkout_root(a.join("b/missing.txt")), Some(a.clone()));
        assert_eq!(checkout_root(&a), Some(a));
        let w = dir.path().join("w");
        assert_eq!(checkout_root(w.join("x")), Some(w));
    }

    #[test]
    fn scan_stops_at_checkouts_enters_no_dot_folder_and_counts_the_depth_limit() {
        let dir = tree(&[
            "org/b/.git",
            "org/a/.git",
            "org/a/nested/.git",
            "solo/.git",
            "org/.github/.git",
            ".hidden/x/.git",
            "w.git-file",
            "deep/1/2/3/.git",
        ]);
        fs::write(dir.path().join(".profile"), "").unwrap();
        let mut warnings = Vec::new();
        let scan = scan_for_checkouts(
            dir.path(),
            DiscoverCheckoutsOptions::new()
                .warn_after(Some(2))
                .on_warn(|m| warnings.push(m.to_string())),
        );
        let root = dir.path();
        assert_eq!(
            scan.checkouts,
            ["org/.github", "org/a", "org/b", "solo", "w"].map(|p| root.join(p))
        );
        // root, org, deep, deep/1; deep/1/2 is beyond depth 3, and .hidden is not entered.
        assert_eq!(scan.directories_scanned, 4);
        assert_eq!(scan.depth_limited, 1);
        assert_eq!(warnings.len(), 1);
        assert!(
            warnings[0].contains("3 directories so far"),
            "{}",
            warnings[0]
        );
    }

    #[test]
    fn a_checkout_root_answers_itself_and_a_missing_one_nothing() {
        let dir = tree(&["repo/.git", "repo/inner/.git"]);
        let repo = dir.path().join("repo");
        let scan = scan_for_checkouts(&repo, DiscoverCheckoutsOptions::new());
        assert_eq!(scan.checkouts, [repo]);
        assert_eq!(scan.directories_scanned, 0);
        assert!(
            discover_checkouts(dir.path().join("missing"), DiscoverCheckoutsOptions::new())
                .is_empty()
        );
    }
}
