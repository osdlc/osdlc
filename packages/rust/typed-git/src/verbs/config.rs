//! Config reads: `config --get`, `--get-all`, `--get-regexp` and
//! `--type=bool --get`.

use std::ffi::OsString;

use crate::Git;
use crate::failure::GitFailure;
use crate::verb::{GitVerb, Unreadable, answered, config_key, positional, trimmed_or_none};

/// Which config file a `config` verb reads or writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum ConfigScope {
    /// `--local`: the repository's own `.git/config`. Outside a repository
    /// git exits 128, a failure.
    Local,
    /// `--global`: the user's file.
    Global,
    /// `--system`: the installation's file.
    System,
}

impl ConfigScope {
    /// The flag: `--local`, `--global` or `--system`.
    pub const fn flag(self) -> &'static str {
        match self {
            Self::Local => "--local",
            Self::Global => "--global",
            Self::System => "--system",
        }
    }
}

/// The `config` read argv: the scope flag when one is given, the flags, the
/// key.
fn config_read(flags: &[&str], key: OsString, scope: Option<ConfigScope>) -> Vec<OsString> {
    let mut argv = vec![OsString::from("config")];
    argv.extend(scope.map(|s| OsString::from(s.flag())));
    argv.extend(flags.iter().map(OsString::from));
    argv.push(key);
    argv
}

/// `git config --get <key>`, or `None` when unset (exit 1).
fn config_get(
    key: &str,
    scope: Option<ConfigScope>,
) -> Result<GitVerb<Option<String>>, GitFailure> {
    Ok(GitVerb::new(
        config_read(&["--get"], config_key("config_get", key)?, scope),
        &[1],
        |r| Ok(trimmed_or_none(r)),
    ))
}

/// Every value of a multi-valued key (`git config --get-all -z <key>`), in
/// the order git reads them; empty when the key is unset (exit 1).
///
/// `-z` ends each value with NUL, so a value holding a newline stays whole
/// and an empty value is kept as `""`. Values are verbatim, not trimmed.
fn config_get_all(
    key: &str,
    scope: Option<ConfigScope>,
) -> Result<GitVerb<Vec<String>>, GitFailure> {
    Ok(GitVerb::new(
        config_read(
            &["--get-all", "-z"],
            config_key("config_get_all", key)?,
            scope,
        ),
        &[1],
        |r| {
            if !answered(r) {
                return Ok(Vec::new());
            }
            // Each value ends with NUL, so the last field is always the empty
            // tail.
            let out = r.stdout_lossy();
            let mut values: Vec<String> = out.split('\0').map(str::to_string).collect();
            values.pop();
            Ok(values)
        },
    ))
}

/// A key read as a boolean (`git config --type=bool --get <key>`), or `None`
/// when unset (exit 1). git does the reading: `yes`, `on`, `1` and a bare key
/// are `true`. A value git cannot read as a boolean exits 128, a failure.
fn config_get_bool(
    key: &str,
    scope: Option<ConfigScope>,
) -> Result<GitVerb<Option<bool>>, GitFailure> {
    Ok(GitVerb::new(
        config_read(
            &["--type=bool", "--get"],
            config_key("config_get_bool", key)?,
            scope,
        ),
        &[1],
        |r| {
            if !answered(r) {
                return Ok(None);
            }
            match r.stdout_lossy().trim() {
                "true" => Ok(Some(true)),
                "false" => Ok(Some(false)),
                _ => Err(Unreadable::output()),
            }
        },
    ))
}

/// One entry of [`Git::config_get_regexp`].
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct ConfigEntry {
    /// The key, lowercased in its section and name as git reports it
    /// (`remote.origin.url`).
    pub key: String,
    /// The value verbatim; `None` for a key written with no `=`, which git
    /// reads as true.
    pub value: Option<String>,
}

/// Every key matching `pattern` with each of its values
/// (`git config --get-regexp -z <pattern>`); empty when nothing matches
/// (exit 1). With `-z` each entry is `<key>\n<value>\0`, or `<key>\0` for
/// a key with no value.
fn config_get_regexp(
    pattern: &str,
    scope: Option<ConfigScope>,
) -> Result<GitVerb<Vec<ConfigEntry>>, GitFailure> {
    Ok(GitVerb::new(
        config_read(
            &["--get-regexp", "-z"],
            positional("config_get_regexp", "pattern", pattern)?,
            scope,
        ),
        &[1],
        |r| {
            if !answered(r) {
                return Ok(Vec::new());
            }
            let out = r.stdout_lossy();
            let mut records: Vec<&str> = out.split('\0').collect();
            records.pop();
            Ok(records
                .into_iter()
                .map(|record| match record.split_once('\n') {
                    Some((key, value)) => ConfigEntry {
                        key: key.to_string(),
                        value: Some(value.to_string()),
                    },
                    None => ConfigEntry {
                        key: record.to_string(),
                        value: None,
                    },
                })
                .collect())
        },
    ))
}

impl Git {
    /// `git config [--local|--global|--system] --get <key>`, or `None` when
    /// unset. `scope` reads one file only; `None` reads every file git
    /// reads, the last value winning.
    ///
    /// # Errors
    /// [`Refused`](crate::GitFailureKind::Refused) for a key that starts with
    /// `-` or has no section or no name (no `.`, or a leading or trailing
    /// `.`), which git would answer with the exit code read as unset. Any
    /// exit other than 0 or 1, such as `Local` outside a repository.
    pub fn config_get(
        &self,
        key: &str,
        scope: Option<ConfigScope>,
    ) -> Result<Option<String>, GitFailure> {
        self.exec(config_get(key, scope)?)
    }

    /// Every value of a multi-valued key, verbatim (`config --get-all -z`);
    /// empty when unset.
    ///
    /// # Errors
    /// As [`config_get`](Self::config_get).
    pub fn config_get_all(
        &self,
        key: &str,
        scope: Option<ConfigScope>,
    ) -> Result<Vec<String>, GitFailure> {
        self.exec(config_get_all(key, scope)?)
    }

    /// A key read as a boolean by git (`config --type=bool --get`), or `None`
    /// when unset.
    ///
    /// # Errors
    /// As [`config_get`](Self::config_get), and a value git cannot read as a
    /// boolean (exit 128).
    pub fn config_get_bool(
        &self,
        key: &str,
        scope: Option<ConfigScope>,
    ) -> Result<Option<bool>, GitFailure> {
        self.exec(config_get_bool(key, scope)?)
    }

    /// Every key matching `pattern` with each of its values
    /// (`git config [--local|--global|--system] --get-regexp -z <pattern>`),
    /// in the order git reads them. `pattern` is a regular expression matched
    /// against the whole key name, lowercased (`^remote\..*\.url$`). Empty
    /// when nothing matches (exit 1).
    ///
    /// # Errors
    /// A pattern that starts with `-` (refused); an invalid regular
    /// expression (exit 6); `Local` outside a repository.
    pub fn config_get_regexp(
        &self,
        pattern: &str,
        scope: Option<ConfigScope>,
    ) -> Result<Vec<ConfigEntry>, GitFailure> {
        self.exec(config_get_regexp(pattern, scope)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;
    use command_seam::CommandResult;
    use command_seam::testing::{FakeRunner, key_of};
    use std::sync::Arc;

    fn git(key: &str, result: CommandResult) -> (Git, Arc<FakeRunner>) {
        let runner = Arc::new(FakeRunner::new().answer(key, result));
        (Git::new("/r").with_runner(runner.clone()), runner)
    }

    #[test]
    fn config_get_reads_a_value_and_an_unset_key() {
        let (g, _) = git(
            "config --get user.name",
            CommandResult::exited(0).stdout("Ada\n"),
        );
        assert_eq!(g.config_get("user.name", None).unwrap(), Some("Ada".into()));
        let (g, _) = git("config --get user.name", CommandResult::exited(1));
        assert_eq!(g.config_get("user.name", None).unwrap(), None);
        let (g, r) = git(
            "config --global --get a.b",
            CommandResult::exited(0).stdout("x"),
        );
        g.config_get("a.b", Some(ConfigScope::Global)).unwrap();
        assert_eq!(key_of(&r.calls()[0].args), "config --global --get a.b");
    }

    #[test]
    fn config_get_fails_outside_a_repository_with_local_scope() {
        let (g, _) = git(
            "config --local --get a.b",
            CommandResult::exited(128)
                .stderr("fatal: --local can only be used inside a git repository\n"),
        );
        let err = g.config_get("a.b", Some(ConfigScope::Local)).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
    }

    #[test]
    fn config_get_all_keeps_values_verbatim() {
        let (g, _) = git(
            "config --get-all -z remote.o.fetch",
            CommandResult::exited(0).stdout("a\0 two\nlines \0\0"),
        );
        assert_eq!(
            g.config_get_all("remote.o.fetch", None).unwrap(),
            ["a", " two\nlines ", ""]
        );
        let (g, _) = git("config --get-all -z a.b", CommandResult::exited(1));
        assert!(g.config_get_all("a.b", None).unwrap().is_empty());
    }

    #[test]
    fn config_get_bool_reads_gits_answer_and_refuses_anything_else() {
        let (g, _) = git(
            "config --type=bool --get a.b",
            CommandResult::exited(0).stdout("true\n"),
        );
        assert_eq!(g.config_get_bool("a.b", None).unwrap(), Some(true));
        let (g, _) = git(
            "config --type=bool --get a.b",
            CommandResult::exited(0).stdout("false\n"),
        );
        assert_eq!(g.config_get_bool("a.b", None).unwrap(), Some(false));
        let (g, _) = git("config --type=bool --get a.b", CommandResult::exited(1));
        assert_eq!(g.config_get_bool("a.b", None).unwrap(), None);
        let (g, _) = git(
            "config --type=bool --get a.b",
            CommandResult::exited(0).stdout("maybe\n"),
        );
        assert_eq!(
            g.config_get_bool("a.b", None).unwrap_err().kind(),
            GitFailureKind::Exit
        );
    }

    #[test]
    fn a_bad_key_is_refused_before_git_runs() {
        let (g, r) = git("x", CommandResult::exited(0));
        for key in ["--add", "nodot", ".a", "a."] {
            assert_eq!(
                g.config_get(key, None).unwrap_err().kind(),
                GitFailureKind::Refused
            );
            assert_eq!(
                g.config_get_all(key, None).unwrap_err().kind(),
                GitFailureKind::Refused
            );
            assert_eq!(
                g.config_get_bool(key, None).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
        assert!(r.calls().is_empty());
    }
}
