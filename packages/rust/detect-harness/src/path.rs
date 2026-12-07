//! Path text as Node's `node:path` gives it, so a report holds the same paths
//! as the TypeScript package's.
//!
//! On Unix, `join` and `resolve` fold `.` and `..` and repeated separators as
//! text, as `path.posix` does. Elsewhere they fall back to `std::path`, which
//! joins without folding.

use std::path::{Path, PathBuf};

/// `path.posix.normalize`.
#[cfg(unix)]
fn normalize(path: &str) -> String {
    if path.is_empty() {
        return ".".into();
    }
    let absolute = path.starts_with('/');
    let trailing = path.ends_with('/');
    let mut out: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if out.last().is_some_and(|s| *s != "..") {
                    out.pop();
                } else if !absolute {
                    out.push("..");
                }
            }
            s => out.push(s),
        }
    }
    let mut joined = out.join("/");
    if joined.is_empty() && !absolute {
        joined = ".".into();
    }
    if !joined.is_empty() && trailing && joined != "." {
        joined.push('/');
    } else if joined == "." && trailing {
        joined = "./".into();
    }
    if absolute {
        format!("/{joined}")
    } else {
        joined
    }
}

/// `path.join(base, ...parts)`.
pub(crate) fn join(base: &str, parts: &[&str]) -> String {
    #[cfg(unix)]
    {
        let all: Vec<&str> = std::iter::once(base)
            .chain(parts.iter().copied())
            .filter(|p| !p.is_empty())
            .collect();
        if all.is_empty() {
            return ".".into();
        }
        normalize(&all.join("/"))
    }
    #[cfg(not(unix))]
    {
        let mut p = PathBuf::from(base);
        for part in parts {
            p.push(part);
        }
        p.to_string_lossy().into_owned()
    }
}

/// Whether `p` is absolute on this host.
pub(crate) fn is_absolute(p: &str) -> bool {
    Path::new(p).is_absolute()
}

/// `path.resolve(p)`: absolute, folded, with no trailing separator.
pub(crate) fn resolve(p: &str) -> String {
    let abs = if is_absolute(p) {
        p.to_owned()
    } else {
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
        join(&cwd.to_string_lossy(), &[p])
    };
    #[cfg(unix)]
    {
        let n = normalize(&abs);
        if n.len() > 1 && n.ends_with('/') {
            n.trim_end_matches('/').to_owned()
        } else {
            n
        }
    }
    #[cfg(not(unix))]
    {
        abs
    }
}

/// `path.resolve(base, p)`.
pub(crate) fn resolve_from(base: &str, p: &str) -> String {
    if is_absolute(p) {
        resolve(p)
    } else {
        resolve(&join(base, &[p]))
    }
}

/// `path.dirname(p)`.
pub(crate) fn dirname(p: &str) -> String {
    match Path::new(p).parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_string_lossy().into_owned(),
        Some(_) => ".".into(),
        None => p.to_owned(),
    }
}

/// `path.basename(p)`.
pub(crate) fn basename(p: &str) -> String {
    Path::new(p)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// `path.relative(from, to)` for `to` inside `from`, with `/` separators.
pub(crate) fn relative_inside(from: &str, to: &str) -> String {
    Path::new(to)
        .strip_prefix(from)
        .map(|r| {
            r.components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_else(|_| to.to_owned())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn join_folds_like_node() {
        assert_eq!(join("/x/", &["opencode"]), "/x/opencode");
        assert_eq!(join("/a", &["b", "..", "c"]), "/a/c");
        assert_eq!(join("/a", &["b/"]), "/a/b/");
        assert_eq!(join("a", &["../.."]), "..");
        assert_eq!(join("", &[]), ".");
        assert_eq!(join("/", &[".."]), "/");
    }

    #[test]
    fn resolve_drops_a_trailing_separator() {
        assert_eq!(resolve("/a/b/"), "/a/b");
        assert_eq!(resolve("/"), "/");
        assert_eq!(resolve_from("/a/b", "../c"), "/a/c");
    }
}
