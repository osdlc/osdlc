//! `which`: the lookup a spawn does, without spawning.

use std::env;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// `_PATH_DEFPATH` of `<paths.h>`; glibc's `execvp` uses `/bin:/usr/bin`.
const DEFAULT_PATH: &str = "/usr/bin:/bin";

/// Finds the executable `binary` would run as.
///
/// A name with a path separator is a path, resolved against `cwd` (the
/// current directory when `None`). Any other name is searched for in each
/// `PATH` entry in order: `path` when given, else the parent's `PATH`, else
/// `/usr/bin:/bin`. An empty or relative entry is resolved against `cwd`, so
/// `~` is a folder named `~` there, as `execvp` reads it. `None` when nothing
/// matches, or `binary` is empty or ends in a separator (or one and a `.`).
///
/// The path found is absolute: a relative `cwd` is taken from the current
/// directory, as a spawn takes it. When the current directory is gone, only
/// what needs it is not found.
///
/// The executable test is the [`which`](::which) crate's: on unix a regular
/// file that `access(X_OK)` allows; on Windows it also tries each `PATHEXT`.
pub fn which(
    binary: impl AsRef<OsStr>,
    cwd: Option<&Path>,
    path: Option<&OsStr>,
) -> Option<PathBuf> {
    let binary = binary.as_ref();
    if binary.is_empty() || names_a_folder(binary) {
        return None;
    }
    // `None` when the current directory is needed but gone.
    let base = match cwd {
        Some(c) if c.is_absolute() => Some(c.to_path_buf()),
        _ => env::current_dir()
            .ok()
            .map(|dir| cwd.map_or(dir.clone(), |c| dir.join(c))),
    };
    // The crate gets one path at a time, which it resolves against `base`. A
    // list it would resolve against the process's directory, expanding `~`,
    // and a list cannot hold an entry containing the list separator.
    let found = |name: PathBuf| {
        let base = match &base {
            Some(base) => base.as_path(),
            // An absolute path is not resolved, so any base does.
            None if name.is_absolute() => Path::new(""),
            None => return None,
        };
        ::which::which_in(name, None::<&OsStr>, base).ok()
    };
    if binary.to_string_lossy().contains(std::path::is_separator) {
        return found(binary.into());
    }
    let path: OsString = match path {
        Some(p) => p.to_os_string(),
        None => env::var_os("PATH").unwrap_or_else(|| DEFAULT_PATH.into()),
    };
    // `./` in front makes the candidate a path under an empty entry too.
    env::split_paths(&path).find_map(|dir| found(Path::new(".").join(dir).join(binary)))
}

/// Finds the executable a bare `binary` names on the absolute entries of
/// `PATH` only: `path` when given, else the parent's `PATH`, else
/// `/usr/bin:/bin`. A relative or empty entry (`.`, `bin`, the empty entry of
/// `a::b`) is skipped, and so is the current directory, so a binary planted in
/// the folder a command runs in, such as a pull request's checkout, is never
/// the one found. The executable test is the one [`which()`] does.
///
/// A name with a path separator is a path, found as [`which()`] finds it.
/// `None` when nothing matches, or `binary` is empty or ends in a separator (or
/// one and a `.`).
///
/// The `absolutePathOnly` option of the TypeScript twin's `which`.
pub fn which_absolute(binary: impl AsRef<OsStr>, path: Option<&OsStr>) -> Option<PathBuf> {
    let binary = binary.as_ref();
    if binary.is_empty() {
        return None;
    }
    if binary.to_string_lossy().contains(std::path::is_separator) {
        return which(binary, None, path);
    }
    let path: OsString = match path {
        Some(p) => p.to_os_string(),
        None => env::var_os("PATH").unwrap_or_else(|| DEFAULT_PATH.into()),
    };
    env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| ::which::which_in(dir.join(binary), None::<&OsStr>, &dir).ok())
}

/// Whether `binary` ends in a separator, or in one and a `.`: it names a folder,
/// which nothing runs. The crate would drop that end of a relative path and test
/// the file before it.
fn names_a_folder(binary: &OsStr) -> bool {
    let text = binary.to_string_lossy();
    text.strip_suffix('.')
        .unwrap_or(&text)
        .ends_with(std::path::is_separator)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use tempfile::TempDir;

    struct Fixture {
        root: TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            let f = Self {
                root: tempfile::tempdir().unwrap(),
            };
            f.file("a/tool", 0o755);
            f.file("b/tool", 0o755);
            f.file("a/plain", 0o644);
            f.file("b/plain", 0o755);
            fs::create_dir_all(f.p("a/dir-tool")).unwrap();
            f
        }

        fn p(&self, rel: &str) -> PathBuf {
            self.root.path().join(rel)
        }

        fn file(&self, rel: &str, mode: u32) {
            let p = self.p(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, "#!/bin/sh\necho ran\n").unwrap();
            fs::set_permissions(&p, fs::Permissions::from_mode(mode)).unwrap();
        }

        fn path(&self) -> OsString {
            env::join_paths([self.p("a"), self.p("b")]).unwrap()
        }
    }

    #[test]
    fn the_first_executable_match_on_path_wins() {
        let f = Fixture::new();
        assert_eq!(which("tool", None, Some(&f.path())), Some(f.p("a/tool")));
        let rev = env::join_paths([f.p("b"), f.p("a")]).unwrap();
        assert_eq!(which("tool", None, Some(&rev)), Some(f.p("b/tool")));
    }

    #[test]
    fn a_file_without_the_execute_bit_or_a_folder_is_skipped() {
        let f = Fixture::new();
        let path = f.path();
        assert_eq!(which("plain", None, Some(&path)), Some(f.p("b/plain")));
        assert_eq!(which("dir-tool", None, Some(&path)), None);
    }

    #[test]
    fn a_missing_binary_an_empty_name_and_a_missing_folder_are_none() {
        let f = Fixture::new();
        let path = f.path();
        assert_eq!(
            which("definitely-not-a-real-binary", None, Some(&path)),
            None
        );
        assert_eq!(which("", None, Some(&path)), None);
        assert_eq!(which("tool", None, Some(f.p("nope").as_os_str())), None);
    }

    #[test]
    fn a_name_with_a_slash_is_resolved_against_cwd_not_searched() {
        let f = Fixture::new();
        let root = f.root.path();
        let empty = OsStr::new("");
        assert_eq!(
            which("./a/tool", Some(root), Some(empty)),
            Some(f.p("a/tool"))
        );
        assert_eq!(which(f.p("a/tool"), None, Some(empty)), Some(f.p("a/tool")));
        assert_eq!(which("a/plain", Some(root), None), None);
    }

    #[test]
    fn an_empty_path_entry_means_cwd() {
        let f = Fixture::new();
        let a = f.p("a");
        assert_eq!(
            which("tool", Some(&a), Some(OsStr::new(""))),
            Some(f.p("a/tool"))
        );
        let path = format!("{}::/x", f.p("nope").display());
        assert_eq!(
            which("tool", Some(&a), Some(OsStr::new(&path))),
            Some(f.p("a/tool"))
        );
    }

    #[test]
    fn a_relative_path_entry_is_resolved_against_cwd() {
        let f = Fixture::new();
        assert_eq!(
            which("tool", Some(f.root.path()), Some(OsStr::new("b"))),
            Some(f.p("b/tool"))
        );
    }

    #[test]
    fn without_a_path_it_reads_the_parent_path() {
        let found = which("sh", None, None).unwrap();
        assert!(found.ends_with("sh"));
    }

    #[test]
    fn a_tilde_path_entry_is_a_folder_named_tilde_in_cwd() {
        let f = Fixture::new();
        f.file("~/tool", 0o755);
        f.file("~/bin/other", 0o755);
        let root = f.root.path();
        assert_eq!(
            which("tool", Some(root), Some(OsStr::new("~"))),
            Some(f.p("~/tool"))
        );
        assert_eq!(
            which("other", Some(root), Some(OsStr::new("~/bin"))),
            Some(f.p("~/bin/other"))
        );
    }

    #[test]
    fn a_cwd_that_holds_the_list_separator_is_searched_like_any_other() {
        let f = Fixture::new();
        f.file("x:y/bin/tool", 0o755);
        let cwd = f.p("x:y");
        assert_eq!(
            which("tool", Some(&cwd), Some(OsStr::new("bin"))),
            Some(f.p("x:y/bin/tool"))
        );
        let path = env::join_paths([Path::new("nope"), &f.p("a")]).unwrap();
        assert_eq!(which("tool", Some(&cwd), Some(&path)), Some(f.p("a/tool")));
        assert_eq!(
            which("bin/tool", Some(&cwd), Some(OsStr::new(""))),
            Some(f.p("x:y/bin/tool"))
        );
    }

    #[test]
    fn which_absolute_skips_relative_and_empty_entries() {
        let f = Fixture::new();
        // `a` is relative and the empty entry means the current folder: both are skipped.
        let path = format!("a::{}", f.p("b").display());
        assert_eq!(
            which_absolute("tool", Some(OsStr::new(&path))),
            Some(f.p("b/tool"))
        );
        assert_eq!(which_absolute("tool", Some(OsStr::new("a:."))), None);
        assert_eq!(which_absolute("tool", Some(OsStr::new(""))), None);
        assert_eq!(which_absolute("", Some(&f.path())), None);
        assert_eq!(which_absolute("tool", Some(&f.path())), Some(f.p("a/tool")));
    }

    #[test]
    fn which_absolute_takes_a_name_with_a_separator_as_a_path() {
        let f = Fixture::new();
        let tool = f.p("a/tool");
        assert_eq!(which_absolute(&tool, Some(OsStr::new(""))), Some(tool));
        assert_eq!(which_absolute("tool/", Some(&f.path())), None);
    }

    #[test]
    fn a_relative_cwd_is_taken_from_the_current_directory() {
        let f = Fixture::new();
        // The way from the current directory to the fixture, up to `/` and down.
        let here = env::current_dir().unwrap();
        let mut relative: PathBuf = here.components().skip(1).map(|_| "..").collect();
        relative.push(f.root.path().strip_prefix("/").unwrap());
        let want = f.p("a/tool").canonicalize().unwrap();
        for found in [
            which("tool", Some(&relative), Some(OsStr::new("a"))),
            which("a/tool", Some(&relative), None),
        ] {
            let found = found.unwrap();
            assert!(found.is_absolute(), "{found:?}");
            assert_eq!(found.canonicalize().unwrap(), want);
        }
    }

    #[test]
    fn a_name_that_ends_in_a_separator_is_not_found() {
        let f = Fixture::new();
        f.file("bin/tool", 0o755);
        let root = f.root.path();
        assert_eq!(which("bin/tool/", Some(root), None), None);
        assert_eq!(which("bin/tool/.", Some(root), None), None);
        assert_eq!(
            which("tool/", Some(root), Some(f.p("bin").as_os_str())),
            None
        );
    }
}
