//! Paths compared by name, as node's `path` module does it.

use std::path::{Component, Path, PathBuf};

/// `path.resolve(base, path)`: `path` joined onto `base` (or taken as is
/// when absolute), with `.` and `..` folded lexically.
pub(crate) fn resolve(base: &Path, path: &Path) -> PathBuf {
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        base.join(path)
    };
    let mut out = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                // `..` at the root stays at the root.
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Whether `inner`, relative to `outer` (both resolved), climbs out of it:
/// `path.relative` gives `..`, starts with `../`, or is absolute (another
/// drive).
pub(crate) fn escapes(outer: &Path, inner: &Path) -> bool {
    let outer: Vec<Component<'_>> = outer.components().collect();
    let inner: Vec<Component<'_>> = inner.components().collect();
    let common = outer.iter().zip(&inner).take_while(|(a, b)| a == b).count();
    // Nothing in common, not even the root or prefix: another drive.
    if common == 0 && !outer.is_empty() {
        return true;
    }
    common < outer.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_folds_dots() {
        assert_eq!(
            resolve(Path::new("/a/b"), Path::new("../c/./d")),
            PathBuf::from("/a/c/d")
        );
        assert_eq!(
            resolve(Path::new("/"), Path::new("../../x")),
            PathBuf::from("/x")
        );
        assert_eq!(
            resolve(Path::new("/a"), Path::new("/z/../y")),
            PathBuf::from("/y")
        );
    }

    #[cfg(unix)]
    #[test]
    fn escapes_reads_like_path_relative() {
        assert!(escapes(Path::new("/r"), Path::new("/")));
        assert!(escapes(Path::new("/r"), Path::new("/rx")));
        assert!(!escapes(Path::new("/r"), Path::new("/r")));
        assert!(!escapes(Path::new("/r"), Path::new("/r/..x")));
    }
}
