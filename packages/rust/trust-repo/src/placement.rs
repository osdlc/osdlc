//! Two questions about folders on disk, answered without running git: whether a store lies inside
//! the repository it would grant, and which main checkout a linked worktree belongs to.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use crate::{TrustError, path_of, real_path};

/// Fails when the store at `dir` is `root`, a resolved root, or inside it, or is reached through it:
/// a link in the repository that leads out of it is still the repository's to change.
pub(crate) fn require_store_outside(dir: &Path, root: &Path) -> Result<(), TrustError> {
    let absolute = std::path::absolute(dir).map_err(|error| TrustError::io(dir, error))?;
    for place in places_on_the_way(absolute)? {
        if real_path(&place)?.starts_with(root) {
            return Err(TrustError::StoreInRepository {
                store: dir.to_path_buf(),
                root: root.to_path_buf(),
            });
        }
    }
    Ok(())
}

/// The store's folder and every folder on the way to it, and to the target of each link on the way.
fn places_on_the_way(dir: PathBuf) -> Result<HashSet<PathBuf>, TrustError> {
    let mut ends = vec![fold(&dir)];
    let mut places = HashSet::new();
    while let Some(end) = ends.pop() {
        for at in end.ancestors() {
            if !places.insert(at.to_path_buf()) {
                break;
            }
            if let (Ok(target), Some(parent)) = (std::fs::read_link(at), at.parent()) {
                ends.push(fold(&real_path(parent)?.join(target)));
            }
        }
    }
    places.insert(dir);
    Ok(places)
}

/// `path` with each `..` folded as text.
fn fold(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        if part == std::path::Component::ParentDir {
            out.pop();
        } else {
            out.push(part);
        }
    }
    out
}

/// The path a one-line git file holds after `prefix`, taken from the folder `from` when relative.
fn path_in(file: &Path, from: &Path, prefix: &[u8]) -> Option<PathBuf> {
    let text = std::fs::read(file).ok()?;
    let end = text
        .iter()
        .rposition(|b| !matches!(b, b'\n' | b'\r'))
        .map_or(0, |at| at + 1);
    let path = text[..end].strip_prefix(prefix)?;
    (!path.is_empty())
        .then(|| path_of(path))
        .flatten()
        .map(|path| from.join(path))
}

/// The resolved main checkout of the linked worktree at `root`, a resolved root, or `None` when
/// `root` is not a worktree that a main checkout has registered.
///
/// A worktree's `.git` is a file that names `<main>/.git/worktrees/<id>`. Any folder can hold such
/// a file, so it proves nothing alone. The `gitdir` file in that folder, which `git worktree add`
/// writes, must name this worktree's `.git` in turn, and a folder cannot write that into another
/// repository. A `.git` that is a link proves nothing either: it can lead to a registered
/// worktree's file. A submodule, and a worktree of a repository whose git folder is not named
/// `.git`, have no main checkout here.
pub(crate) fn main_checkout_of(root: &Path) -> Option<PathBuf> {
    let dot_git = root.join(".git");
    if !std::fs::symlink_metadata(&dot_git).ok()?.is_file() {
        return None;
    }
    let own = real_path(&path_in(&dot_git, root, b"gitdir: ")?).ok()?;
    let worktrees = own.parent()?;
    let common = worktrees.parent()?;
    let named = |path: &Path, name: &str| path.file_name() == Some(OsStr::new(name));
    if !named(worktrees, "worktrees") || !named(common, ".git") {
        return None;
    }
    if real_path(&path_in(&own.join("commondir"), &own, b"")?).ok()? != common {
        return None;
    }
    let back = path_in(&own.join("gitdir"), &own, b"")?;
    // The last part is compared as written, so a link to a `.git` file is not that file.
    if !named(&back, ".git") || real_path(back.parent()?).ok()? != root {
        return None;
    }
    common.parent().map(Path::to_path_buf)
}
