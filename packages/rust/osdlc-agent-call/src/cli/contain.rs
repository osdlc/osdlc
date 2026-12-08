//! Spec-relative paths held inside `--root`.

use std::path::{Component, Path, PathBuf};

use super::UsageError;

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
fn escapes(outer: &Path, inner: &Path) -> bool {
    let outer: Vec<Component<'_>> = outer.components().collect();
    let inner: Vec<Component<'_>> = inner.components().collect();
    let common = outer.iter().zip(&inner).take_while(|(a, b)| a == b).count();
    // Nothing in common, not even the root or prefix: another drive.
    if common == 0 && !outer.is_empty() {
        return true;
    }
    common < outer.len()
}

/// Resolves a spec-relative path against `root` and refuses anything outside
/// it: absolute paths, `..` escapes and symlinks that resolve outside it.
/// `root` must be absolute.
///
/// # Errors
/// A [`UsageError`] for an empty, absolute or escaping path.
pub fn contained_path(root: &Path, path: &str) -> Result<PathBuf, UsageError> {
    if path.is_empty() {
        return Err(UsageError::new("empty path in spec"));
    }
    if Path::new(path).is_absolute() || path.starts_with('/') {
        return Err(UsageError::new(format!(
            "path \"{path}\" is absolute; spec paths must be relative to --root"
        )));
    }
    let root = resolve(root, Path::new(""));
    let absolute = resolve(&root, Path::new(path));
    if escapes(&root, &absolute) {
        return Err(UsageError::new(format!("path \"{path}\" escapes --root")));
    }
    let (Ok(real), Ok(real_root)) = (absolute.canonicalize(), root.canonicalize()) else {
        return Ok(absolute);
    };
    if escapes(&real_root, &real) {
        return Err(UsageError::new(format!("path \"{path}\" escapes --root")));
    }
    Ok(absolute)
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
