//! Where the repository is: its top level, its shared and own `.git`
//! directories, and the main checkout that owns a working directory.

use std::path::{Path, PathBuf};

use crate::Git;
use crate::failure::GitFailure;
use crate::paths::resolve;
use crate::verb::{GitVerb, Unreadable, native_path, path_or_none, positional};

/// The absolute top-level directory, or `None` outside a repository.
///
/// `absent: [128]`: for this question "not a repository" is a real answer.
fn top_level() -> GitVerb<Option<PathBuf>> {
    GitVerb::new(["rev-parse", "--show-toplevel"], &[128], |r| {
        Ok(path_or_none(r))
    })
}

/// The shared `.git` directory (worktree-aware) as an absolute path, or
/// `None` outside a repository. `--path-format=absolute` is passed because
/// bare `--git-common-dir` answers relative to the cwd: literally `.git` from
/// a primary checkout.
fn git_common_dir() -> GitVerb<Option<PathBuf>> {
    GitVerb::new(
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        &[128],
        |r| Ok(path_or_none(r)),
    )
}

/// This worktree's own `.git` directory as an absolute path, or `None`
/// outside a repository (`rev-parse --absolute-git-dir`).
fn git_dir() -> GitVerb<Option<PathBuf>> {
    GitVerb::new(["rev-parse", "--absolute-git-dir"], &[128], |r| {
        Ok(path_or_none(r))
    })
}

/// `rev-parse --path-format=absolute --git-path <name>…`: one path per name,
/// in the order given. A count that does not match is unreadable (a path
/// holding a newline).
pub(crate) fn git_paths(method: &str, names: &[&str]) -> Result<GitVerb<Vec<PathBuf>>, GitFailure> {
    if names.is_empty() {
        return Err(GitFailure::refused(format!(
            "typed-git: {method}: names must not be empty"
        )));
    }
    let mut argv = vec!["rev-parse".into(), "--path-format=absolute".into()];
    for name in names {
        argv.push("--git-path".into());
        argv.push(positional(method, "name", name)?);
    }
    let want = names.len();
    Ok(GitVerb::new(argv, &[], move |r| {
        let paths: Vec<PathBuf> = r
            .stdout
            .split(|b| *b == b'\n')
            .map(|l| l.strip_suffix(b"\r").unwrap_or(l))
            .filter(|l| !l.is_empty())
            .map(native_path)
            .collect();
        // A count that does not match fails with git's own output as the
        // message, as the twin's `CommandFailed` does.
        if paths.len() == want {
            Ok(paths)
        } else {
            Err(Unreadable::output())
        }
    }))
}

impl Git {
    /// The absolute top-level directory of the repository
    /// (`rev-parse --show-toplevel`), or `None` outside a repository, so
    /// `top_level()?.is_none()` is the usual "am I in a repository?" check.
    /// Paths come back in the platform's form: `C:\x` on Windows, where git
    /// prints `C:/x`.
    ///
    /// # Errors
    /// A run that did not end with 0 or 128.
    pub fn top_level(&self) -> Result<Option<PathBuf>, GitFailure> {
        self.exec(top_level())
    }

    /// The shared `.git` directory, worktree-aware, as an absolute path
    /// (`rev-parse --path-format=absolute --git-common-dir`), or `None`
    /// outside a repository.
    ///
    /// # Errors
    /// As [`top_level`](Self::top_level).
    pub fn git_common_dir(&self) -> Result<Option<PathBuf>, GitFailure> {
        self.exec(git_common_dir())
    }

    /// This worktree's own `.git` directory, as an absolute path
    /// (`rev-parse --absolute-git-dir`), or `None` outside a repository. In a
    /// linked worktree it is `<common>/worktrees/<name>`, not the shared
    /// directory [`git_common_dir`](Self::git_common_dir) gives; per-worktree
    /// state such as a rebase in progress lives here. Not
    /// [`with_git_dir`](Self::with_git_dir), which binds the client to a
    /// repository.
    ///
    /// # Errors
    /// As [`top_level`](Self::top_level).
    pub fn git_dir(&self) -> Result<Option<PathBuf>, GitFailure> {
        self.exec(git_dir())
    }

    /// The primary checkout that owns this working directory, or `None` when
    /// it is not inside a repository, or the repository is a bare store with
    /// no main checkout.
    ///
    /// It is right from a linked worktree too: when the shared store is
    /// `<checkout>/.git`, its parent is the answer. Otherwise (a submodule's
    /// `.git/modules/<name>`, a `--separate-git-dir` clone, a bare store) it
    /// is `core.worktree` resolved against the store, this checkout when the
    /// cwd is the main worktree, or the first `worktree list` entry when it
    /// is not bare.
    ///
    /// # Errors
    /// A failure of any of the queries it makes.
    pub fn main_checkout(&self) -> Result<Option<PathBuf>, GitFailure> {
        let Some(common) = self.git_common_dir()? else {
            return Ok(None);
        };
        if common.file_name().is_some_and(|name| name == ".git") {
            return Ok(common.parent().map(Path::to_path_buf));
        }
        if let Some(configured) = self.config_get("core.worktree", None)? {
            return Ok(Some(resolve(&common, Path::new(&configured))));
        }
        if self.git_dir()?.as_ref() == Some(&common) {
            return self.top_level();
        }
        Ok(self
            .worktrees()?
            .into_iter()
            .next()
            .filter(|main| !main.bare)
            .map(|main| main.path))
    }

    /// Where `name` lives in the git directory, as an absolute path
    /// (`rev-parse --path-format=absolute --git-path <name>`). In a linked
    /// worktree, a per-worktree name (`MERGE_HEAD`, `rebase-merge`, `index`)
    /// resolves inside that worktree's own git directory and a shared one
    /// (`hooks`, `config`) inside the common directory; `GIT_INDEX_FILE` and
    /// `GIT_OBJECT_DIRECTORY` are honoured. The path may not exist.
    ///
    /// # Errors
    /// Outside a repository (exit 128), or a refused name.
    pub fn git_path(&self, name: &str) -> Result<PathBuf, GitFailure> {
        let argv = [
            "rev-parse".into(),
            "--path-format=absolute".into(),
            "--git-path".into(),
            positional("git_path", "name", name)?,
        ];
        self.exec(GitVerb::new(argv, &[], |r| {
            let out = r.stdout.strip_suffix(b"\n").unwrap_or(&r.stdout);
            Ok(native_path(out.strip_suffix(b"\r").unwrap_or(out)))
        }))
    }

    /// [`git_path`](Self::git_path) for several names in one `rev-parse`,
    /// in the order given.
    ///
    /// # Errors
    /// As [`git_path`](Self::git_path); refused for an empty `names`.
    pub fn git_paths(&self, names: &[&str]) -> Result<Vec<PathBuf>, GitFailure> {
        self.exec(git_paths("git_paths", names)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;
    use command_seam::CommandResult;
    use command_seam::testing::FakeRunner;
    use std::sync::Arc;

    fn git(answers: &[(&str, CommandResult)]) -> Git {
        let mut runner = FakeRunner::new();
        for (key, result) in answers {
            runner = runner.answer(key, result.clone());
        }
        Git::new("/r")
            .with_runner(Arc::new(runner))
            .with_git_version("2.50.0".parse().unwrap())
    }

    fn out(text: &str) -> CommandResult {
        CommandResult::exited(0).stdout(text)
    }

    const COMMON: &str = "rev-parse --path-format=absolute --git-common-dir";

    #[test]
    fn location_queries_read_128_as_outside_a_repository() {
        let g = git(&[
            ("rev-parse --show-toplevel", CommandResult::exited(128)),
            (COMMON, CommandResult::exited(128)),
            ("rev-parse --absolute-git-dir", CommandResult::exited(128)),
        ]);
        assert_eq!(g.top_level().unwrap(), None);
        assert_eq!(g.git_common_dir().unwrap(), None);
        assert_eq!(g.git_dir().unwrap(), None);
        assert_eq!(g.main_checkout().unwrap(), None);
        let g = git(&[("rev-parse --show-toplevel", CommandResult::exited(129))]);
        assert_eq!(g.top_level().unwrap_err().kind(), GitFailureKind::Exit);
    }

    #[test]
    fn main_checkout_is_the_parent_of_a_dot_git_store() {
        let g = git(&[(COMMON, out("/src/app/.git\n"))]);
        assert_eq!(g.main_checkout().unwrap(), Some(PathBuf::from("/src/app")));
    }

    #[test]
    fn main_checkout_reads_core_worktree_against_the_store() {
        let g = git(&[
            (COMMON, out("/src/app/.git/modules/lib\n")),
            ("config --get core.worktree", out("../../../lib\n")),
        ]);
        assert_eq!(
            g.main_checkout().unwrap(),
            Some(PathBuf::from("/src/app/lib"))
        );
    }

    #[test]
    fn main_checkout_in_the_main_worktree_of_a_separate_store_is_its_top_level() {
        let g = git(&[
            (COMMON, out("/stores/app.git\n")),
            ("config --get core.worktree", CommandResult::exited(1)),
            ("rev-parse --absolute-git-dir", out("/stores/app.git\n")),
            ("rev-parse --show-toplevel", out("/src/app\n")),
        ]);
        assert_eq!(g.main_checkout().unwrap(), Some(PathBuf::from("/src/app")));
    }

    #[test]
    fn main_checkout_of_a_linked_worktree_is_the_first_entry_unless_bare() {
        let rows = |first: &str| {
            out(&format!(
                "worktree /stores/app.git\0{first}\0\0worktree /src/wt\0HEAD {}\0branch refs/heads/x\0\0",
                "b".repeat(40)
            ))
        };
        let answers = |first: &str| {
            vec![
                (COMMON, out("/stores/app.git\n")),
                ("config --get core.worktree", CommandResult::exited(1)),
                (
                    "rev-parse --absolute-git-dir",
                    out("/stores/app.git/worktrees/wt\n"),
                ),
                ("worktree list --porcelain -z", rows(first)),
            ]
        };
        assert_eq!(git(&answers("bare")).main_checkout().unwrap(), None);
        assert_eq!(
            git(&answers("detached")).main_checkout().unwrap(),
            Some(PathBuf::from("/stores/app.git"))
        );
    }
}
