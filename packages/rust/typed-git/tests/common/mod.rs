//! Helpers more than one integration test needs.

use std::path::{Path, PathBuf};

/// `path` as git reports it: [`std::fs::canonicalize`], so symbolic links
/// are resolved (a macOS temp dir is under `/private`), without the `\\?\`
/// prefix that adds on Windows. git neither prints that form nor accepts it
/// as a path to create, so a test that compares with git or hands the path
/// to git uses this.
pub fn real(path: &Path) -> PathBuf {
    plain(std::fs::canonicalize(path).unwrap())
}

/// A verbatim Windows path (`\\?\C:\x`, `\\?\UNC\server\share\x`) in its
/// usual form (`C:\x`, `\\server\share\x`); any other path as it is.
#[cfg(windows)]
fn plain(path: PathBuf) -> PathBuf {
    let Some(rest) = path.to_str().and_then(|p| p.strip_prefix(r"\\?\")) else {
        return path;
    };
    match rest.strip_prefix(r"UNC\") {
        Some(share) => PathBuf::from(format!(r"\\{share}")),
        None => PathBuf::from(rest),
    }
}

#[cfg(not(windows))]
fn plain(path: PathBuf) -> PathBuf {
    path
}
