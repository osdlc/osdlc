//! Refs and names: `rev-parse`, `symbolic-ref`, the current branch, the
//! local branches, and whether an object exists.

use std::ffi::OsString;

use crate::Git;
use crate::failure::GitFailure;
use crate::verb::{GitVerb, answered, positional, split_lines, trimmed_or_none};

/// Trimmed `git rev-parse <args>` output, for a query no other verb covers.
///
/// `absent: [1]`, the code `rev-parse --verify --quiet <ref>` returns for a
/// ref that does not resolve. For a non-ref query (`--is-inside-work-tree`,
/// `--show-toplevel`) git exits 128 outside a repository, which fails.
fn rev_parse(args: Vec<OsString>) -> GitVerb<Option<String>> {
    let mut argv = vec![OsString::from("rev-parse")];
    argv.extend(args);
    GitVerb::new(argv, &[1], |r| Ok(trimmed_or_none(r)))
}

/// The sha `ref` resolves to (`rev-parse --verify --quiet`), or `None` when
/// it does not resolve.
///
/// `absent: [1]`: an unborn HEAD, a branch that does not exist, a tag that
/// was never fetched. An unreadable store exits 128 and fails, so absence
/// stays separable from breakage.
fn resolve_ref(name: &str) -> Result<GitVerb<Option<String>>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("rev-parse"),
            "--verify".into(),
            "--quiet".into(),
            positional("resolve_ref", "ref", name)?,
        ],
        &[1],
        |r| Ok(trimmed_or_none(r)),
    ))
}

/// HEAD's shortname (`rev-parse --abbrev-ref HEAD`); the literal `HEAD` when
/// detached. `absent: []`: an unborn HEAD exits 128, as does a
/// non-repository, so both fail.
fn head_ref() -> GitVerb<Option<String>> {
    GitVerb::new(["rev-parse", "--abbrev-ref", "HEAD"], &[], |r| {
        Ok(trimmed_or_none(r))
    })
}

/// The full refname a symbolic ref points at, or `None` when it is not one.
///
/// `absent: [128]`, because "not a symbolic ref" is the common, meaningful
/// answer: `refs/remotes/<remote>/HEAD` is unset in any clone made before the
/// remote had a default branch, and wherever the remote HEAD was never
/// fetched.
fn symbolic_ref(name: &str) -> Result<GitVerb<Option<String>>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("symbolic-ref"),
            positional("symbolic_ref", "ref", name)?,
        ],
        &[128],
        |r| Ok(trimmed_or_none(r)),
    ))
}

/// Current branch shortname, or `None` when detached.
///
/// `absent: []`: a detached HEAD exits 0 with empty stdout. An unborn branch,
/// in a repository with no commits, has a name and is printed. Outside a
/// repository git exits 128, which fails.
fn current_branch() -> GitVerb<Option<String>> {
    GitVerb::new(["branch", "--show-current"], &[], |r| {
        Ok(trimmed_or_none(r))
    })
}

/// Local branch names matching `pattern` (all when `None`). The name is
/// `refs/heads/` stripped, never `%(refname:short)`, which answers
/// `heads/<name>` when a tag shares the name.
///
/// A line without `refs/heads/` is not a branch and is dropped: on a detached
/// HEAD git lists `(HEAD detached at <sha>)` first, and `(no branch, rebasing
/// <name>)` during a rebase. `--no-column` keeps one name per line, whatever
/// `column.ui` and `column.branch` say.
fn branches(pattern: Option<&str>) -> Result<GitVerb<Vec<String>>, GitFailure> {
    let mut argv = vec![
        OsString::from("branch"),
        "--list".into(),
        "--no-column".into(),
        "--format=%(refname)".into(),
    ];
    if let Some(pattern) = pattern {
        argv.push(positional("branches", "pattern", pattern)?);
    }
    Ok(GitVerb::new(argv, &[], |r| {
        Ok(split_lines(&r.stdout_lossy())
            .iter()
            .filter_map(|line| line.trim().strip_prefix("refs/heads/"))
            .map(str::to_string)
            .collect())
    }))
}

/// Whether `rev` resolves to an object (`cat-file -e`).
///
/// A predicate, so both of git's "no" codes are absence: 1 for a well-formed
/// name with no object behind it, 128 for a name it cannot even parse. So it
/// cannot check that a repository is readable: `cat-file -e HEAD` exits 128
/// on an empty repository, 1 on a dangling HEAD ref, and 128 again with the
/// object directory removed.
fn object_exists(rev: &str) -> Result<GitVerb<bool>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("cat-file"),
            "-e".into(),
            positional("object_exists", "rev", rev)?,
        ],
        &[1, 128],
        |r| Ok(answered(r)),
    ))
}

impl Git {
    /// Trimmed `git rev-parse <args>` output, or `None` for exit 1 (a ref
    /// `--verify --quiet` could not resolve), for a query no other verb
    /// covers. For a ref, prefer [`resolve_ref`](Self::resolve_ref).
    ///
    /// The args are flags by design, so a value that starts with `-` is not
    /// refused here.
    ///
    /// # Errors
    /// Any exit other than 0 or 1: for a non-ref query such as
    /// `--show-toplevel`, git exits 128 outside a repository. Use
    /// [`top_level`](Self::top_level) or
    /// [`git_common_dir`](Self::git_common_dir), for which "not a repository"
    /// is an answer.
    pub fn rev_parse<I, S>(&self, args: I) -> Result<Option<String>, GitFailure>
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        self.exec(rev_parse(args.into_iter().map(Into::into).collect()))
    }

    /// The sha `name` resolves to, or `None` when it does not
    /// (`rev-parse --verify --quiet`).
    ///
    /// # Errors
    /// An unreadable store (exit 128), or a refused name.
    pub fn resolve_ref(&self, name: &str) -> Result<Option<String>, GitFailure> {
        self.exec(resolve_ref(name)?)
    }

    /// Whether this repository has any history: `resolve_ref("HEAD")` is
    /// `Some`.
    ///
    /// Use it to check that a repository is readable. `false` means only an
    /// unborn HEAD. An unreadable store fails rather than reading as empty,
    /// which is why this is not `object_exists("HEAD")`.
    ///
    /// # Errors
    /// As [`resolve_ref`](Self::resolve_ref).
    pub fn has_history(&self) -> Result<bool, GitFailure> {
        Ok(self.resolve_ref("HEAD")?.is_some())
    }

    /// HEAD's shortname (`rev-parse --abbrev-ref HEAD`). The literal `HEAD`
    /// on a detached HEAD, where [`current_branch`](Self::current_branch)
    /// answers `None`. `None` only when git prints nothing.
    ///
    /// # Errors
    /// An unborn HEAD or a non-repository (exit 128).
    pub fn head_ref(&self) -> Result<Option<String>, GitFailure> {
        self.exec(head_ref())
    }

    /// The full refname a symbolic ref points at (`symbolic-ref <name>`), or
    /// `None` when it is not one. A caller wanting a branch name strips the
    /// `refs/remotes/<remote>/` prefix rather than taking the last segment:
    /// the name may contain slashes.
    ///
    /// # Errors
    /// A refused name. Exit 128 is the answer `None`, outside a repository
    /// too.
    pub fn symbolic_ref(&self, name: &str) -> Result<Option<String>, GitFailure> {
        self.exec(symbolic_ref(name)?)
    }

    /// The current branch's shortname (`branch --show-current`), or `None`
    /// when detached. In a repository with no commits, the branch the first
    /// commit will be on.
    ///
    /// # Errors
    /// Outside a repository (exit 128).
    pub fn current_branch(&self) -> Result<Option<String>, GitFailure> {
        self.exec(current_branch())
    }

    /// Local branch shortnames matching `pattern`, a `git branch --list`
    /// pattern (all when `None`). A detached HEAD is not a branch and is not
    /// listed.
    ///
    /// # Errors
    /// Outside a repository, or a refused pattern.
    pub fn branches(&self, pattern: Option<&str>) -> Result<Vec<String>, GitFailure> {
        self.exec(branches(pattern)?)
    }

    /// Whether local branch `name` exists, by exact match.
    ///
    /// # Errors
    /// As [`branches`](Self::branches).
    pub fn branch_exists(&self, name: &str) -> Result<bool, GitFailure> {
        Ok(self.branches(Some(name))?.iter().any(|b| b == name))
    }

    /// Whether `rev` resolves to an object (`cat-file -e`). Exit 1 and 128
    /// are both `false`, so a corrupt store reads as "no such object"; use
    /// [`has_history`](Self::has_history) to ask whether a repository has
    /// history.
    ///
    /// # Errors
    /// A refused rev, or a run that did not end with 0, 1 or 128.
    pub fn object_exists(&self, rev: &str) -> Result<bool, GitFailure> {
        self.exec(object_exists(rev)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;
    use command_seam::CommandResult;
    use command_seam::testing::{FakeRunner, key_of};
    use std::sync::Arc;

    fn git(answers: &[(&str, CommandResult)]) -> (Git, Arc<FakeRunner>) {
        let mut runner = FakeRunner::new();
        for (key, result) in answers {
            runner = runner.answer(key, result.clone());
        }
        let runner = Arc::new(runner);
        (Git::new("/r").with_runner(runner.clone()), runner)
    }

    const NOT_A_REPO: &str =
        "fatal: not a git repository (or any of the parent directories): .git\n";

    #[test]
    fn rev_parse_passes_its_args_and_reads_exit_1_as_none() {
        let (g, r) = git(&[("rev-parse --verify --quiet main", CommandResult::exited(1))]);
        assert_eq!(g.rev_parse(["--verify", "--quiet", "main"]).unwrap(), None);
        assert_eq!(
            key_of(&r.calls()[0].args),
            "rev-parse --verify --quiet main"
        );
        let (g, _) = git(&[(
            "rev-parse --show-toplevel",
            CommandResult::exited(128).stderr(NOT_A_REPO),
        )]);
        assert_eq!(
            g.rev_parse(["--show-toplevel"]).unwrap_err().kind(),
            GitFailureKind::NotARepo
        );
    }

    #[test]
    fn resolve_ref_and_has_history() {
        let sha = "a".repeat(40);
        let (g, _) = git(&[(
            "rev-parse --verify --quiet HEAD",
            CommandResult::exited(0).stdout(format!("{sha}\n")),
        )]);
        assert_eq!(g.resolve_ref("HEAD").unwrap(), Some(sha));
        assert!(g.has_history().unwrap());
        let (g, _) = git(&[("rev-parse --verify --quiet HEAD", CommandResult::exited(1))]);
        assert!(!g.has_history().unwrap());
        let (g, _) = git(&[(
            "rev-parse --verify --quiet HEAD",
            CommandResult::exited(128).stderr("fatal: bad object\n"),
        )]);
        assert_eq!(g.has_history().unwrap_err().kind(), GitFailureKind::Exit);
        assert_eq!(
            g.resolve_ref("--upload-pack=x").unwrap_err().kind(),
            GitFailureKind::Refused
        );
    }

    #[test]
    fn head_ref_and_current_branch_differ_on_a_detached_head() {
        let (g, _) = git(&[
            (
                "rev-parse --abbrev-ref HEAD",
                CommandResult::exited(0).stdout("HEAD\n"),
            ),
            (
                "branch --show-current",
                CommandResult::exited(0).stdout("\n"),
            ),
        ]);
        assert_eq!(g.head_ref().unwrap(), Some("HEAD".into()));
        assert_eq!(g.current_branch().unwrap(), None);
        let (g, _) = git(&[(
            "branch --show-current",
            CommandResult::exited(128).stderr(NOT_A_REPO),
        )]);
        assert_eq!(
            g.current_branch().unwrap_err().kind(),
            GitFailureKind::NotARepo
        );
    }

    #[test]
    fn symbolic_ref_reads_128_as_none() {
        let (g, _) = git(&[
            (
                "symbolic-ref refs/remotes/origin/HEAD",
                CommandResult::exited(0).stdout("refs/remotes/origin/main\n"),
            ),
            (
                "symbolic-ref HEAD",
                CommandResult::exited(128).stderr("fatal: ref HEAD is not a symbolic ref\n"),
            ),
        ]);
        assert_eq!(
            g.symbolic_ref("refs/remotes/origin/HEAD").unwrap(),
            Some("refs/remotes/origin/main".into())
        );
        assert_eq!(g.symbolic_ref("HEAD").unwrap(), None);
    }

    #[test]
    fn branches_and_branch_exists() {
        let list = "branch --list --no-column '--format=%(refname)'";
        let (g, _) = git(&[
            (
                list,
                CommandResult::exited(0).stdout("refs/heads/main\nrefs/heads/topic\n"),
            ),
            (
                &format!("{list} feat/x"),
                CommandResult::exited(0).stdout("refs/heads/feat/x\n"),
            ),
            (
                &format!("{list} 'feat*'"),
                CommandResult::exited(0).stdout("refs/heads/feat/x\nrefs/heads/feat/y\n"),
            ),
        ]);
        assert_eq!(g.branches(None).unwrap(), ["main", "topic"]);
        assert!(g.branch_exists("feat/x").unwrap());
        assert!(!g.branch_exists("feat*").unwrap());
        assert_eq!(
            g.branches(Some("-x")).unwrap_err().kind(),
            GitFailureKind::Refused
        );
    }

    #[test]
    fn branches_drops_the_line_git_prints_for_a_detached_head() {
        let list = "branch --list --no-column '--format=%(refname)'";
        for head in ["(HEAD detached at 1a2b3c4)", "(no branch, rebasing topic)"] {
            let out = format!("{head}\nrefs/heads/main\n");
            let (g, _) = git(&[(list, CommandResult::exited(0).stdout(out))]);
            assert_eq!(g.branches(None).unwrap(), ["main"]);
        }
    }

    #[test]
    fn object_exists_reads_1_and_128_as_false() {
        let (g, _) = git(&[
            ("cat-file -e HEAD", CommandResult::exited(0)),
            ("cat-file -e nope", CommandResult::exited(1)),
            ("cat-file -e 'bad^^'", CommandResult::exited(128)),
            ("cat-file -e x", CommandResult::exited(129)),
        ]);
        assert!(g.object_exists("HEAD").unwrap());
        assert!(!g.object_exists("nope").unwrap());
        assert!(!g.object_exists("bad^^").unwrap());
        assert_eq!(
            g.object_exists("x").unwrap_err().kind(),
            GitFailureKind::Exit
        );
    }
}
