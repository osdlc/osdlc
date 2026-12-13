//! Lexical path arithmetic shared by the modules that port Node's
//! `path.resolve`.

use std::path::{Component, Path, PathBuf};

/// `relative` resolved against `base` and normalised lexically, as Node's
/// `path.resolve(base, relative)` does: `.` dropped, `..` taking off the
/// segment before it, never climbing above the root. Symlinks are not read.
pub(crate) fn resolve(base: &Path, relative: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in base.join(relative).components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                }
            }
            other => out.push(other),
        }
    }
    out
}

/// `path` made absolute against the current directory, as Node's
/// `path.resolve(path)` does. If the current directory cannot be read,
/// `path` is only normalised.
pub(crate) fn absolute(path: &Path) -> PathBuf {
    resolve(&std::env::current_dir().unwrap_or_default(), path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_normalises_as_node_does() {
        assert_eq!(
            resolve(Path::new("/a/b"), Path::new("../c/./d")),
            PathBuf::from("/a/c/d")
        );
        assert_eq!(
            resolve(Path::new("/a"), Path::new("/x/../y")),
            PathBuf::from("/y")
        );
        assert_eq!(
            resolve(Path::new("/"), Path::new("../../x")),
            PathBuf::from("/x")
        );
    }

    #[test]
    fn absolute_starts_at_the_current_directory() {
        let here = std::env::current_dir().unwrap();
        assert_eq!(absolute(Path::new("x/../y")), here.join("y"));
    }
}
