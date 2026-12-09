//! Finding a checkout's git directory and common directory by reading files,
//! with no git process: for callers that run where git may be missing,
//! before it is safe to spawn one, or too often to spawn one each time.
//!
//! git's own rules, as `setup.c` reads them:
//!
//! - `<dir>/.git` is a folder: it is the git directory, and the common
//!   directory too unless it holds a `commondir` file.
//! - `<dir>/.git` is a file: it starts with `gitdir: ` and names the git
//!   directory, relative to the folder the file is in. As in git's
//!   `read_gitfile_gently`, only the line endings at the end are dropped:
//!   anything else after `gitdir: ` is the path, and a file that does not
//!   start that way names nothing. A linked worktree's `.git` file names
//!   `<common>/worktrees/<id>`; `git init --separate-git-dir` and a
//!   submodule's name a whole repository.
//! - A git directory holding a `commondir` file is a linked worktree's: the
//!   file names the common directory (where the objects, the refs and the
//!   config live), relative to the git directory.
//!
//! Use [`Git::git_dir`](crate::Git::git_dir) and
//! [`Git::git_common_dir`](crate::Git::git_common_dir) instead when git can
//! run: they also honour `GIT_DIR`, `GIT_COMMON_DIR` and `core.worktree`.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::paths::{absolute, resolve};

/// The reads [`resolve_git_dirs`] makes, for a caller that reads files its
/// own way (a memoized context, a virtual file system, a test).
pub trait GitDirsFs {
    /// The file's text, or `None` when there is no such file. Any other
    /// error, such as a permission error, should be an `Err`: a git
    /// directory that cannot be read is not one that is missing.
    ///
    /// # Errors
    /// A read that fails for a reason other than a missing file.
    fn read_text(&self, path: &Path) -> io::Result<Option<String>>;

    /// Whether `path` is a folder, following a symbolic link.
    ///
    /// # Errors
    /// A check that fails for a reason other than a missing path.
    fn is_directory(&self, path: &Path) -> io::Result<bool>;

    /// Whether anything is at `path`, following a symbolic link.
    ///
    /// # Errors
    /// A check that fails for a reason other than a missing path.
    fn exists(&self, path: &Path) -> io::Result<bool>;

    /// The real path, or `None` when nothing is at `path` (or a parent is
    /// not a folder). Any other error, such as a symbolic-link loop or a
    /// permission error, should be an `Err`: a path that cannot be resolved
    /// is not one that is missing.
    ///
    /// # Errors
    /// A resolution that fails for a reason other than a missing path.
    fn realpath(&self, path: &Path) -> io::Result<Option<PathBuf>>;
}

/// The standard library's [`std::fs`], with a missing path (or a path
/// through something that is not a folder) as `None` or `false`. Text is
/// read as UTF-8, any invalid bytes replaced.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StdGitDirsFs;

/// A missing path, or one whose parent is not a folder.
fn is_missing(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

impl GitDirsFs for StdGitDirsFs {
    fn read_text(&self, path: &Path) -> io::Result<Option<String>> {
        match fs::read(path) {
            Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
            Err(error) if is_missing(&error) => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn is_directory(&self, path: &Path) -> io::Result<bool> {
        match fs::metadata(path) {
            Ok(meta) => Ok(meta.is_dir()),
            Err(error) if is_missing(&error) => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn exists(&self, path: &Path) -> io::Result<bool> {
        match fs::metadata(path) {
            Ok(_) => Ok(true),
            Err(error) if is_missing(&error) => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn realpath(&self, path: &Path) -> io::Result<Option<PathBuf>> {
        match fs::canonicalize(path) {
            Ok(real) => Ok(Some(real)),
            Err(error) if is_missing(&error) => Ok(None),
            Err(error) => Err(error),
        }
    }
}

/// What [`resolve_git_dirs`] answers for a `.git` file that does not start
/// with `gitdir: `.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum InvalidGitLink {
    /// An [`io::ErrorKind::InvalidData`] error naming the file, as git
    /// refuses such a checkout.
    #[default]
    Error,
    /// `None`, as for no `.git` at all.
    None,
}

/// Options for [`resolve_git_dirs`].
#[derive(Clone, Copy)]
pub struct ResolveGitDirsOptions<'a> {
    fs: &'a dyn GitDirsFs,
    invalid: InvalidGitLink,
}

impl std::fmt::Debug for ResolveGitDirsOptions<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolveGitDirsOptions")
            .field("invalid", &self.invalid)
            .finish_non_exhaustive()
    }
}

impl Default for ResolveGitDirsOptions<'_> {
    fn default() -> Self {
        Self {
            fs: &StdGitDirsFs,
            invalid: InvalidGitLink::Error,
        }
    }
}

impl<'a> ResolveGitDirsOptions<'a> {
    /// Reads through [`StdGitDirsFs`]; a `.git` file that does not start
    /// with `gitdir: <path>` is an error.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Reads through `fs` instead.
    #[must_use]
    pub fn fs(mut self, fs: &'a dyn GitDirsFs) -> Self {
        self.fs = fs;
        self
    }

    /// What a `.git` file that does not start with `gitdir: <path>`
    /// answers.
    #[must_use]
    pub fn invalid(mut self, invalid: InvalidGitLink) -> Self {
        self.invalid = invalid;
        self
    }
}

/// Whether a checkout's `.git` is a folder or a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DotGitKind {
    /// A folder: the repository's own git directory.
    Directory,
    /// A file: a `gitdir:` link to a git directory elsewhere.
    File,
}

/// Where [`GitDirs::common_dir`] came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommonDirSource {
    /// The git directory has no `commondir` and is a whole repository
    /// (the twin's `'self'`).
    Itself,
    /// Read from the git directory's `commondir` file.
    Commondir,
    /// The record is gone, but its path is `<common>/worktrees/<id>`, so
    /// the common directory is the folder two above it.
    Inferred,
}

/// [`resolve_git_dirs`]'s answer for a folder with a `.git`.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct GitDirs {
    /// The folder asked about, resolved to an absolute path.
    pub work_tree: PathBuf,
    /// `<work_tree>/.git`.
    pub dot_git: PathBuf,
    /// Whether `.git` is a folder (a repository's own) or a file (a link to
    /// one).
    pub dot_git_kind: DotGitKind,
    /// The git directory: `.git` itself, or what its `gitdir:` line names,
    /// resolved against `work_tree`. In a linked worktree it is the record
    /// `<common>/worktrees/<id>`, which holds that worktree's HEAD and index.
    pub git_dir: PathBuf,
    /// Whether [`git_dir`](Self::git_dir) is a folder. `false` for a
    /// worktree whose record was pruned.
    pub git_dir_exists: bool,
    /// The common directory: the objects, the refs and the config.
    pub common_dir: PathBuf,
    /// Where [`common_dir`](Self::common_dir) came from.
    pub common_dir_source: CommonDirSource,
    /// A linked worktree: the git directory names a common directory apart
    /// from itself (`commondir` or inferred).
    pub linked: bool,
    /// The record's back-pointer, its `gitdir` file, resolved against the
    /// git directory: the `.git` file git expects to name this record.
    /// `None` when the record has none, as a repository's own git directory
    /// has none.
    pub back_link: Option<PathBuf>,
    /// Whether [`back_link`](Self::back_link) names this `.git`, compared as
    /// real paths. `false` means the record belongs to another tree (the
    /// folder was copied or moved without `git worktree repair`). `None`
    /// when there is no back-pointer.
    pub back_link_matches: Option<bool>,
    /// The main checkout, the folder holding the common directory, when the
    /// common directory is named `.git`; `None` for a bare repository or a
    /// `--separate-git-dir` one. For a main checkout this is
    /// [`work_tree`](Self::work_tree) itself.
    pub main_checkout: Option<PathBuf>,
}

/// The path a `.git` file names, as git's `read_gitfile_gently` reads it:
/// the file must start with `gitdir: `, and the rest, with the CRs and LFs at
/// its end dropped, is the path, spaces and any other lines included. `None`
/// when the file does not start that way or names an empty path.
fn gitfile_path(text: &str) -> Option<&str> {
    let path = text
        .strip_prefix("gitdir: ")?
        .trim_end_matches(['\r', '\n']);
    (!path.is_empty()).then_some(path)
}

/// The file's trimmed text, or `None` when it is missing or blank.
fn trimmed(text: Option<String>) -> Option<String> {
    text.map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// The git directory and the common directory of the checkout at `dir`,
/// read from `<dir>/.git`, the `gitdir:` line of a `.git` file, and the git
/// directory's `commondir` and `gitdir` files. No git runs. A relative `dir`
/// is taken from the current directory.
///
/// `Ok(None)` when `dir` has no `.git`. It does not walk up: pass the
/// checkout's root, from [`checkout_root`](crate::checkout_root) when you
/// have a path inside it.
///
/// ```no_run
/// use typed_git::{ResolveGitDirsOptions, resolve_git_dirs};
///
/// let dirs = resolve_git_dirs("../wt", &ResolveGitDirsOptions::new())?.unwrap();
/// dirs.git_dir; // <main>/.git/worktrees/<id>: this worktree's HEAD and index
/// dirs.common_dir; // <main>/.git: objects, refs, config, info/exclude
/// dirs.linked; // true
/// dirs.main_checkout; // Some(<main>)
/// # Ok::<(), std::io::Error>(())
/// ```
///
/// # Errors
/// A `.git` file that does not start with `gitdir: <path>` (git's
/// "invalid gitfile format"), an [`io::ErrorKind::InvalidData`]
/// error naming it (see [`ResolveGitDirsOptions::invalid`]); a read that
/// fails for a reason other than a missing file.
pub fn resolve_git_dirs(
    dir: impl AsRef<Path>,
    opts: &ResolveGitDirsOptions<'_>,
) -> io::Result<Option<GitDirs>> {
    let fs = opts.fs;
    let work_tree = absolute(dir.as_ref());
    let dot_git = work_tree.join(".git");
    if !fs.exists(&dot_git)? {
        return Ok(None);
    }

    let (dot_git_kind, git_dir) = if fs.is_directory(&dot_git)? {
        (DotGitKind::Directory, dot_git.clone())
    } else {
        let text = fs.read_text(&dot_git)?;
        let Some(named) = text.as_deref().and_then(gitfile_path) else {
            return match opts.invalid {
                InvalidGitLink::None => Ok(None),
                InvalidGitLink::Error => Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!(
                        "typed-git: resolve_git_dirs: {} does not name a git directory",
                        dot_git.display()
                    ),
                )),
            };
        };
        (DotGitKind::File, resolve(&work_tree, Path::new(named)))
    };

    let git_dir_exists = fs.is_directory(&git_dir)?;
    let in_worktrees = git_dir
        .parent()
        .and_then(Path::file_name)
        .is_some_and(|name| name == "worktrees");
    let (common_dir, common_dir_source) = match trimmed(fs.read_text(&git_dir.join("commondir"))?) {
        Some(named) => (
            resolve(&git_dir, Path::new(&named)),
            CommonDirSource::Commondir,
        ),
        None if !git_dir_exists && in_worktrees => (
            git_dir
                .parent()
                .and_then(Path::parent)
                .map_or_else(|| git_dir.clone(), Path::to_path_buf),
            CommonDirSource::Inferred,
        ),
        None => (git_dir.clone(), CommonDirSource::Itself),
    };

    let back_link = trimmed(fs.read_text(&git_dir.join("gitdir"))?)
        .map(|named| resolve(&git_dir, Path::new(&named)));
    let back_link_matches = match back_link.as_deref() {
        Some(back) => Some(match fs.realpath(back)? {
            Some(real) => Some(real) == fs.realpath(&dot_git)?,
            None => false,
        }),
        None => None,
    };
    let main_checkout = if common_dir.file_name().is_some_and(|name| name == ".git") {
        common_dir.parent().map(Path::to_path_buf)
    } else {
        None
    };

    Ok(Some(GitDirs {
        work_tree,
        dot_git,
        dot_git_kind,
        linked: common_dir_source != CommonDirSource::Itself,
        git_dir,
        git_dir_exists,
        common_dir,
        common_dir_source,
        back_link,
        back_link_matches,
        main_checkout,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    struct MemoryFs {
        files: BTreeMap<PathBuf, String>,
        dirs: Vec<PathBuf>,
    }

    impl GitDirsFs for MemoryFs {
        fn read_text(&self, path: &Path) -> io::Result<Option<String>> {
            Ok(self.files.get(path).cloned())
        }
        fn is_directory(&self, path: &Path) -> io::Result<bool> {
            Ok(self.dirs.iter().any(|d| d == path))
        }
        fn exists(&self, path: &Path) -> io::Result<bool> {
            Ok(self.files.contains_key(path) || self.dirs.iter().any(|d| d == path))
        }
        fn realpath(&self, path: &Path) -> io::Result<Option<PathBuf>> {
            Ok(
                (self.files.contains_key(path) || self.dirs.iter().any(|d| d == path))
                    .then(|| path.to_path_buf()),
            )
        }
    }

    /// The drive the in-memory paths are on: `/w` alone is not absolute on
    /// Windows, where the client resolves it against the current drive.
    const ROOT: &str = if cfg!(windows) { "C:" } else { "" };

    /// `path`, an absolute Unix-style path, on [`ROOT`].
    fn at(path: &str) -> String {
        format!("{ROOT}{path}")
    }

    fn memory(files: &[(&str, &str)], dirs: &[&str]) -> MemoryFs {
        MemoryFs {
            files: files
                .iter()
                .map(|(p, t)| (PathBuf::from(p), (*t).to_string()))
                .collect(),
            dirs: dirs.iter().map(PathBuf::from).collect(),
        }
    }

    #[test]
    fn reads_only_through_the_given_fs() {
        let fs = memory(
            &[
                (
                    &at("/w/.git"),
                    &format!("gitdir: {}\n", at("/m/.git/worktrees/w")),
                ),
                (&at("/m/.git/worktrees/w/commondir"), "../..\n"),
                (
                    &at("/m/.git/worktrees/w/gitdir"),
                    &format!("{}\n", at("/w/.git")),
                ),
            ],
            &[&at("/m/.git/worktrees/w"), &at("/m/.git")],
        );
        let dirs = resolve_git_dirs(at("/w"), &ResolveGitDirsOptions::new().fs(&fs))
            .unwrap()
            .unwrap();
        assert_eq!(
            dirs,
            GitDirs {
                work_tree: at("/w").into(),
                dot_git: at("/w/.git").into(),
                dot_git_kind: DotGitKind::File,
                git_dir: at("/m/.git/worktrees/w").into(),
                git_dir_exists: true,
                common_dir: at("/m/.git").into(),
                common_dir_source: CommonDirSource::Commondir,
                linked: true,
                back_link: Some(at("/w/.git").into()),
                back_link_matches: Some(true),
                main_checkout: Some(at("/m").into()),
            }
        );
    }

    #[test]
    fn a_pruned_record_infers_the_common_directory() {
        let fs = memory(
            &[(
                &at("/w/.git"),
                &format!("gitdir: {}", at("/m/.git/worktrees/w")),
            )],
            &[],
        );
        let dirs = resolve_git_dirs(at("/w"), &ResolveGitDirsOptions::new().fs(&fs))
            .unwrap()
            .unwrap();
        assert!(!dirs.git_dir_exists);
        assert_eq!(dirs.common_dir_source, CommonDirSource::Inferred);
        assert_eq!(dirs.common_dir, PathBuf::from(at("/m/.git")));
        assert!(dirs.linked);
        assert_eq!(dirs.back_link, None);
        assert_eq!(dirs.back_link_matches, None);
        assert_eq!(dirs.main_checkout, Some(PathBuf::from(at("/m"))));
    }

    #[test]
    fn a_git_file_must_start_with_gitdir_and_only_line_ends_are_dropped() {
        assert_eq!(gitfile_path("gitdir: a/b\r\n\n"), Some("a/b"));
        // As git reads it: spaces and later lines are part of the path.
        assert_eq!(gitfile_path("gitdir: a/b \n"), Some("a/b "));
        assert_eq!(gitfile_path("gitdir:  /r"), Some(" /r"));
        assert_eq!(gitfile_path("gitdir: /r\njunk\n"), Some("/r\njunk"));
        // git: "invalid gitfile format".
        assert_eq!(gitfile_path("x\ngitdir: /r\n"), None);
        assert_eq!(gitfile_path("gitdir:/r\n"), None);
        assert_eq!(gitfile_path("gitdir:\t/r\n"), None);
        assert_eq!(gitfile_path(" gitdir: /r"), None);
        assert_eq!(gitfile_path("not a link\n"), None);
        // git: "no path in gitfile".
        assert_eq!(gitfile_path("gitdir: \n"), None);
        assert_eq!(gitfile_path("gitdir:"), None);
    }

    #[test]
    fn a_git_file_that_does_not_start_with_gitdir_is_an_error_or_none() {
        let fs = memory(&[(&at("/w/.git"), "not a link\n")], &[]);
        let error = resolve_git_dirs(at("/w"), &ResolveGitDirsOptions::new().fs(&fs)).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("does not name a git directory"));
        let none = resolve_git_dirs(
            at("/w"),
            &ResolveGitDirsOptions::new()
                .fs(&fs)
                .invalid(InvalidGitLink::None),
        )
        .unwrap();
        assert_eq!(none, None);
        let nothing = memory(&[], &[]);
        assert_eq!(
            resolve_git_dirs(at("/w"), &ResolveGitDirsOptions::new().fs(&nothing)).unwrap(),
            None
        );
    }

    #[test]
    fn a_read_that_fails_for_another_reason_propagates() {
        struct Denied;
        impl GitDirsFs for Denied {
            fn read_text(&self, _: &Path) -> io::Result<Option<String>> {
                Err(io::Error::from(io::ErrorKind::PermissionDenied))
            }
            fn is_directory(&self, _: &Path) -> io::Result<bool> {
                Ok(false)
            }
            fn exists(&self, _: &Path) -> io::Result<bool> {
                Ok(true)
            }
            fn realpath(&self, _: &Path) -> io::Result<Option<PathBuf>> {
                Ok(None)
            }
        }
        let error = resolve_git_dirs("/w", &ResolveGitDirsOptions::new().fs(&Denied)).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
    }

    /// A symbolic-link loop fails even as root, unlike a mode bit.
    #[cfg(unix)]
    #[test]
    fn the_std_fs_reports_a_symbolic_link_loop_rather_than_a_missing_path() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = fs::canonicalize(tmp.path()).unwrap();
        let loop_path = dir.join("loop");
        std::os::unix::fs::symlink(&loop_path, &loop_path).unwrap();

        assert!(StdGitDirsFs.realpath(&loop_path).is_err());
        assert_eq!(StdGitDirsFs.realpath(&dir.join("missing")).unwrap(), None);
        assert_eq!(
            StdGitDirsFs
                .realpath(&dir.join("missing").join("below"))
                .unwrap(),
            None
        );

        // A record whose back-link cannot be resolved is an error: it is not
        // one that names another tree.
        let record = dir.join("record");
        fs::create_dir_all(&record).unwrap();
        fs::write(
            record.join("gitdir"),
            format!("{}\n", loop_path.join(".git").display()),
        )
        .unwrap();
        let tree = dir.join("wt");
        fs::create_dir_all(&tree).unwrap();
        fs::write(tree.join(".git"), format!("gitdir: {}\n", record.display())).unwrap();
        let result = resolve_git_dirs(&tree, &ResolveGitDirsOptions::new());
        assert!(result.is_err(), "{result:?}");
    }
}
