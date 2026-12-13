//! Environment helpers: git config for every git a call reaches, hooks off,
//! and a runner that drops the variables that pick a repository for git.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};

use command_seam::{CommandResult, CommandRunner, EnvMode, RunObserver, RunOptions};

use crate::runner::AbsolutePathRunner;

/// The variables that tell git which repository, work tree, index and object
/// store to use, whatever the directory, and `GIT_CEILING_DIRECTORIES`, which
/// limits where git looks for one. Unset them to make git find the
/// repository from the directory it runs in.
///
/// A git hook exports `GIT_DIR`, and a receive hook also sets
/// `GIT_OBJECT_DIRECTORY` and `GIT_ALTERNATE_OBJECT_DIRECTORIES`. A program
/// the hook starts inherits them, and then every git it runs acts on the
/// hook's repository, whatever directory it runs in.
///
/// This is not git's own list, `git rev-parse --local-env-vars`, which is
/// what git clears before it runs git in another repository, such as a
/// submodule:
/// - `GIT_CEILING_DIRECTORIES` is not on git's list, since it chooses no
///   repository. It is here because an inherited one can stop git finding
///   the repository of the directory it runs in.
/// - git's list also has `GIT_CONFIG`, `GIT_CONFIG_PARAMETERS`,
///   `GIT_CONFIG_COUNT`, `GIT_GRAFT_FILE`, `GIT_NO_REPLACE_OBJECTS`,
///   `GIT_REPLACE_REF_BASE`, `GIT_SHALLOW_FILE`, `GIT_PREFIX` and
///   `GIT_IMPLICIT_WORK_TREE`. They change config or how history reads inside
///   a repository, or are git's own bookkeeping, but do not choose one.
///   `GIT_CONFIG_PARAMETERS` carries the `-c` settings of the git that
///   started the program, and clearing it would drop them.
pub const REPOSITORY_VARS: [&str; 7] = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CEILING_DIRECTORIES",
];

/// Each of [`REPOSITORY_VARS`] with no value, which unsets it. The twin's
/// `unsetRepositoryVars`.
pub(crate) fn unset_repository_vars() -> impl Iterator<Item = (OsString, Option<OsString>)> {
    REPOSITORY_VARS.iter().map(|v| (OsString::from(v), None))
}

/// A runner that runs `R` with every one of [`REPOSITORY_VARS`] unset in each
/// child, so git finds the repository from the directory it runs in. A value
/// the call sets itself, such as its own `GIT_CEILING_DIRECTORIES`, still
/// wins, and so does a call that gives the child a whole environment of its
/// own ([`EnvMode::Replace`]). It wraps any runner, so a program that runs
/// git for you, such as `gh`, can go through it too.
///
/// [`Default`] wraps the client's own default, [`AbsolutePathRunner::git`].
///
/// ```
/// use std::sync::Arc;
/// use typed_git::{Git, WithoutRepositoryVars};
///
/// let git = Git::new(".").with_runner(Arc::new(WithoutRepositoryVars::default()));
/// # let _ = git;
/// ```
#[derive(Debug, Clone)]
pub struct WithoutRepositoryVars<R = AbsolutePathRunner> {
    inner: R,
}

impl<R: CommandRunner> WithoutRepositoryVars<R> {
    /// `inner`, run without the repository variables.
    pub fn new(inner: R) -> Self {
        Self { inner }
    }

    /// The runner this wraps.
    pub fn inner(&self) -> &R {
        &self.inner
    }

    fn options(opts: &RunOptions) -> RunOptions {
        let mut opts = opts.clone();
        match &mut opts.env {
            EnvMode::Inherit => opts.env = EnvMode::Extend(unset_repository_vars().collect()),
            EnvMode::Extend(vars) => {
                for (name, none) in unset_repository_vars() {
                    vars.entry(name).or_insert(none);
                }
            }
            EnvMode::Replace(_) => {}
        }
        opts
    }
}

impl Default for WithoutRepositoryVars {
    fn default() -> Self {
        Self::new(AbsolutePathRunner::git())
    }
}

impl<R: CommandRunner> CommandRunner for WithoutRepositoryVars<R> {
    fn binary(&self) -> Option<&OsStr> {
        self.inner.binary()
    }

    fn run(&self, args: &[OsString], opts: &RunOptions) -> CommandResult {
        self.inner.run(args, &Self::options(opts))
    }

    fn run_observed(
        &self,
        args: &[OsString],
        opts: &RunOptions,
        observer: &mut dyn RunObserver,
    ) -> CommandResult {
        self.inner
            .run_observed(args, &Self::options(opts), observer)
    }
}

/// `text` in single quotes, as git quotes each part of a
/// `GIT_CONFIG_PARAMETERS` entry.
fn sq_quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('\'');
    for c in text.chars() {
        match c {
            '\'' => out.push_str("'\\''"),
            '!' => out.push_str("'\\!'"),
            c => out.push(c),
        }
    }
    out.push('\'');
    out
}

/// The leading integer of `text`, as JavaScript's `parseInt(text, 10)` reads
/// it: whitespace, a sign, then digits; `None` when there are none.
fn leading_integer(text: &str) -> Option<i128> {
    let t = text.trim_start();
    let (negative, digits) = match t.as_bytes().first() {
        Some(b'-') => (true, &t[1..]),
        Some(b'+') => (false, &t[1..]),
        _ => (false, t),
    };
    let end = digits
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(digits.len());
    let n: i128 = digits[..end].parse().ok()?;
    Some(if negative { -n } else { n })
}

/// The variables that set each `(key, value)` of `entries` in each git they
/// reach, to merge over the process's environment. See [`git_config_env_over`].
///
/// ```
/// use typed_git::{Git, git_config_env};
///
/// let git = Git::new(".").with_envs(git_config_env(&[("gc.auto", "0")]));
/// # let _ = git;
/// ```
pub fn git_config_env<K, V>(entries: &[(K, V)]) -> BTreeMap<String, String>
where
    K: AsRef<str>,
    V: AsRef<str>,
{
    git_config_env_over(entries, |name| std::env::var(name).ok())
}

/// The variables that set each `(key, value)` of `entries` in each git they
/// reach, to merge over `parent`, the environment the child inherits (asked
/// one name at a time). Each entry is set twice, after what `parent` already
/// holds:
/// - as the next `GIT_CONFIG_KEY_<n>`/`GIT_CONFIG_VALUE_<n>` pair, with
///   `GIT_CONFIG_COUNT` raised to match, keeping the inherited pairs;
/// - as `'<key>'='<value>'` at the end of `GIT_CONFIG_PARAMETERS`, keeping the
///   inherited entries, quoted as git quotes them.
///
/// The last value git reads for a key wins. It reads config files, then the
/// `GIT_CONFIG_COUNT` pairs, then `GIT_CONFIG_PARAMETERS`, so these beat the
/// repository's config and a `-c` a parent git passed on, as to a program a
/// git alias or hook started. Only a `-c` on the git command itself comes
/// later. Both forms need git 2.31 or later, which
/// [`GIT_FLOOR`](crate::GIT_FLOOR) meets.
pub fn git_config_env_over<K, V>(
    entries: &[(K, V)],
    parent: impl Fn(&str) -> Option<String>,
) -> BTreeMap<String, String>
where
    K: AsRef<str>,
    V: AsRef<str>,
{
    let first = parent("GIT_CONFIG_COUNT")
        .and_then(|count| leading_integer(&count))
        .filter(|n| *n > 0)
        .unwrap_or(0);
    let inherited = parent("GIT_CONFIG_PARAMETERS").unwrap_or_default();
    let inherited = inherited.trim();
    let mut out = BTreeMap::new();
    out.insert(
        "GIT_CONFIG_COUNT".to_string(),
        (first + entries.len() as i128).to_string(),
    );
    let mut params: Vec<String> = Vec::new();
    if !inherited.is_empty() {
        params.push(inherited.to_string());
    }
    for (at, (key, value)) in entries.iter().enumerate() {
        let n = first + at as i128;
        let (key, value) = (key.as_ref(), value.as_ref());
        out.insert(format!("GIT_CONFIG_KEY_{n}"), key.to_string());
        out.insert(format!("GIT_CONFIG_VALUE_{n}"), value.to_string());
        params.push(format!("{}={}", sq_quote(key), sq_quote(value)));
    }
    out.insert("GIT_CONFIG_PARAMETERS".to_string(), params.join(" "));
    out
}

/// The variables that turn git's hooks off in each git they reach, to merge
/// over the process's environment: [`git_config_env`] with
/// `core.hooksPath=/dev/null`, so they beat a repository's `core.hooksPath`
/// and one a parent git's `-c` passed on. No hook runs, not even one a
/// relative `-c core.hooksPath=.husky` points at in the checked-out files.
pub fn hooks_off_env() -> BTreeMap<String, String> {
    hooks_off_env_over(|name| std::env::var(name).ok())
}

/// [`hooks_off_env`] over `parent`, as [`git_config_env_over`] reads it.
pub fn hooks_off_env_over(parent: impl Fn(&str) -> Option<String>) -> BTreeMap<String, String> {
    git_config_env_over(&[("core.hooksPath", "/dev/null")], parent)
}

#[cfg(test)]
mod tests {
    use super::*;
    use command_seam::testing::FakeRunner;
    use std::collections::HashMap;

    fn map(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn over(parent: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let parent: HashMap<String, String> = parent
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |name| parent.get(name).cloned()
    }

    // Expected values written by the TypeScript twin's gitConfigEnv.
    #[test]
    fn git_config_env_matches_the_twin() {
        assert_eq!(
            git_config_env_over(&[("gc.auto", "0")], over(&[])),
            map(&[
                ("GIT_CONFIG_COUNT", "1"),
                ("GIT_CONFIG_KEY_0", "gc.auto"),
                ("GIT_CONFIG_VALUE_0", "0"),
                ("GIT_CONFIG_PARAMETERS", "'gc.auto'='0'"),
            ])
        );
        assert_eq!(
            git_config_env_over(
                &[("core.hooksPath", "/dev/null"), ("a.b", "it's!x")],
                over(&[
                    ("GIT_CONFIG_COUNT", "2"),
                    ("GIT_CONFIG_PARAMETERS", "'x.y'='z'")
                ])
            ),
            map(&[
                ("GIT_CONFIG_COUNT", "4"),
                ("GIT_CONFIG_KEY_2", "core.hooksPath"),
                ("GIT_CONFIG_VALUE_2", "/dev/null"),
                ("GIT_CONFIG_KEY_3", "a.b"),
                ("GIT_CONFIG_VALUE_3", "it's!x"),
                (
                    "GIT_CONFIG_PARAMETERS",
                    "'x.y'='z' 'core.hooksPath'='/dev/null' 'a.b'='it'\\''s'\\!'x'"
                ),
            ])
        );
        assert_eq!(
            git_config_env_over(
                &[("a.b", "c")],
                over(&[
                    ("GIT_CONFIG_COUNT", "nope"),
                    ("GIT_CONFIG_PARAMETERS", "   ")
                ])
            ),
            map(&[
                ("GIT_CONFIG_COUNT", "1"),
                ("GIT_CONFIG_KEY_0", "a.b"),
                ("GIT_CONFIG_VALUE_0", "c"),
                ("GIT_CONFIG_PARAMETERS", "'a.b'='c'"),
            ])
        );
        assert_eq!(
            hooks_off_env_over(over(&[])),
            map(&[
                ("GIT_CONFIG_COUNT", "1"),
                ("GIT_CONFIG_KEY_0", "core.hooksPath"),
                ("GIT_CONFIG_VALUE_0", "/dev/null"),
                ("GIT_CONFIG_PARAMETERS", "'core.hooksPath'='/dev/null'"),
            ])
        );
    }

    #[test]
    fn the_count_reads_as_parse_int_does() {
        assert_eq!(leading_integer(" 12abc"), Some(12));
        assert_eq!(leading_integer("+3"), Some(3));
        assert_eq!(leading_integer("-2"), Some(-2));
        assert_eq!(leading_integer("x1"), None);
        let env = git_config_env_over(&[("a.b", "c")], over(&[("GIT_CONFIG_COUNT", "-2")]));
        assert_eq!(env["GIT_CONFIG_KEY_0"], "a.b");
    }

    #[test]
    fn repository_vars_are_unset_unless_the_call_sets_them() {
        let fake = FakeRunner::new()
            .bound_to("git")
            .answer("status", CommandResult::exited(0));
        let runner = WithoutRepositoryVars::new(fake);
        let args = command_seam::args(["status"]);
        runner.run(&args, &RunOptions::default());
        runner.run(
            &args,
            &RunOptions::default().env("GIT_CEILING_DIRECTORIES", "/x"),
        );
        runner.run(&args, &RunOptions::default().env_replace([("A", "b")]));
        let calls = runner.inner().calls();
        let EnvMode::Extend(first) = &calls[0].opts.env else {
            panic!("expected Extend")
        };
        for var in REPOSITORY_VARS {
            assert_eq!(first.get(OsStr::new(var)), Some(&None), "{var}");
        }
        let EnvMode::Extend(second) = &calls[1].opts.env else {
            panic!("expected Extend")
        };
        assert_eq!(
            second.get(OsStr::new("GIT_CEILING_DIRECTORIES")),
            Some(&Some(OsString::from("/x")))
        );
        assert_eq!(second.get(OsStr::new("GIT_DIR")), Some(&None));
        assert_eq!(
            calls[2].opts.env,
            EnvMode::Replace(BTreeMap::from([("A".into(), "b".into())]))
        );
        assert_eq!(runner.binary(), Some(OsStr::new("git")));
    }
}
