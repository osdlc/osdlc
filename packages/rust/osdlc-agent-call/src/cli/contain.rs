//! Spec-relative paths held inside `--root`.

use std::path::{Path, PathBuf};

use super::UsageError;
use crate::paths::{escapes, resolve};

/// Resolves a spec-relative path against `root` and refuses anything outside
/// it: absolute paths, `..` escapes, and paths or symlinks that resolve outside
/// it or cannot be resolved. A path where nothing is yet passes.
/// `root` must be absolute.
///
/// # Errors
/// A [`UsageError`] for an empty, absolute or escaping path, and for one that
/// cannot be resolved.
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
    let resolved = absolute
        .canonicalize()
        .and_then(|real| Ok((real, root.canonicalize()?)));
    let (real, real_root) = match resolved {
        Ok(paths) => paths,
        Err(error) => {
            // Where such a link leads cannot be told: one to `/proc/self/fd/0`
            // opens the process's own stdin, for one, which has no path when it is
            // a pipe. Nor can it when the real path is too long to name, or
            // names nothing, though the system opens the file.
            let missing = error.kind() == std::io::ErrorKind::NotFound && !absolute.exists();
            if absolute.is_symlink() || !missing {
                return Err(UsageError::new(format!(
                    "path \"{path}\" cannot be resolved"
                )));
            }
            return Ok(absolute);
        }
    };
    if escapes(&real_root, &real) {
        return Err(UsageError::new(format!("path \"{path}\" escapes --root")));
    }
    Ok(absolute)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_link_that_cannot_be_resolved_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let link = |target: &str, name: &str| {
            std::os::unix::fs::symlink(target, dir.path().join(name)).unwrap();
        };
        link("nowhere", "dangling");
        link("loop", "loop");
        for name in ["dangling", "loop"] {
            assert!(contained_path(dir.path(), name).is_err(), "{name}");
        }
        assert!(contained_path(dir.path(), "missing").is_ok());
    }

    /// `bad/s/s/s/out` leads out of `bad`, and the folder it is in goes deeper than
    /// `PATH_MAX`: the system opens a file there, but nothing can name its real path.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_file_whose_real_path_is_too_long_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let top = dir.path().canonicalize().unwrap();
        let script = r#"set -e; top=$PWD; d=$(printf 'd%.0s' $(seq 200)); mkdir good bad; cd bad
for i in 1 2 3; do mkdir -p $d/$d/$d/$d/$d/$d/$d/$d; ln -s $d/$d/$d/$d/$d/$d/$d/$d s; cd -P s; done
ln -s "$top/good" out"#;
        let made = std::process::Command::new("bash")
            .args(["-c", script])
            .current_dir(&top)
            .status();
        assert!(made.unwrap().success());
        std::fs::write(top.join("good/made-up.txt"), "outside").unwrap();
        let path = "s/s/s/out/made-up.txt";
        assert!(top.join("bad").join(path).is_file());
        assert!(contained_path(&top.join("bad"), path).is_err());
        assert!(contained_path(&top.join("bad"), "s/s/new.txt").is_ok());
    }
}
