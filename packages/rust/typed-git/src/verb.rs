//! The verb record and the gate: how one git invocation is described, and the
//! one place its result becomes a value or a [`GitFailure`].
//!
//! A [`GitVerb`] pairs the argv to run with the exit codes that mean "absent"
//! for that invocation and the function that reads the result. Nothing here
//! spawns anything; [`Git`](crate::Git) runs a verb and hands the result to
//! [`gate`]. See `src/verbs/mod.rs` for how to add a verb.
//!
//! Internal: the crate exports the client methods, not the verbs.

use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

use command_seam::{ClassifyContext, CommandResult, build_failure, classify_failure};

use crate::failure::GitFailure;
use crate::features::GitFeature;

/// Reads a git result that the gate let through: exit 0, or one of the
/// verb's `absent` codes.
pub(crate) type Parse<T> = Box<dyn FnOnce(&CommandResult) -> Result<T, Unreadable> + Send>;

/// One git invocation: what to run, which exits are answers, and how to read
/// what came back.
pub(crate) struct GitVerb<T> {
    /// The verb's arguments, without the client's `-c` settings and
    /// repository flags, which the client adds in front.
    pub(crate) argv: Vec<OsString>,
    /// Written to git's stdin when set.
    pub(crate) input: Option<Vec<u8>>,
    /// Environment entries the verb needs, set over the client's and the
    /// call's: `Some` sets a variable, `None` removes it. A verb that reads
    /// git's messages sets `LC_ALL=C` here.
    pub(crate) env: Vec<(OsString, Option<OsString>)>,
    /// Exit codes that mean "asked and answered: not there" for this verb,
    /// not "git failed". `config --get` exits 1 for an unset key. Those codes
    /// reach `parse`, which turns them into the verb's absence value; any
    /// other non-zero exit is a failure. A mutation declares `&[]`.
    pub(crate) absent: &'static [i32],
    /// Reads the result. It sees exit 0 or an `absent` code only.
    pub(crate) parse: Parse<T>,
    /// The git feature this argv needs. The client checks the git version
    /// first, and runs `fallback` or fails as `unsupported-git` on an older
    /// git. A verb without it never probes.
    pub(crate) needs: Option<GitFeature>,
    /// The verb to run instead on a git older than `needs`. Used only when
    /// the feature's table entry has a fallback.
    pub(crate) fallback: Option<Box<GitVerb<T>>>,
}

impl<T> GitVerb<T> {
    /// A verb that runs `argv`, takes `absent` exit codes as answers and
    /// reads its result with `parse`.
    pub(crate) fn new<I, S>(
        argv: I,
        absent: &'static [i32],
        parse: impl FnOnce(&CommandResult) -> Result<T, Unreadable> + Send + 'static,
    ) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        Self {
            argv: argv.into_iter().map(Into::into).collect(),
            input: None,
            env: Vec::new(),
            absent,
            parse: Box::new(parse),
            needs: None,
            fallback: None,
        }
    }

    /// Writes `input` to git's stdin.
    #[must_use]
    pub(crate) fn input(mut self, input: impl Into<Vec<u8>>) -> Self {
        self.input = Some(input.into());
        self
    }

    /// Sets `name` to `value` in git's environment, over the client's and the
    /// call's.
    #[must_use]
    pub(crate) fn env(mut self, name: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.push((name.into(), Some(value.into())));
        self
    }

    /// Removes `name` from git's environment, whatever the client and the
    /// call set.
    #[must_use]
    pub(crate) fn env_remove(mut self, name: impl Into<OsString>) -> Self {
        self.env.push((name.into(), None));
        self
    }

    /// Needs `feature`; `fallback` runs on an older git when the feature
    /// table gives the feature a fallback.
    #[must_use]
    pub(crate) fn needs(mut self, feature: GitFeature, fallback: Option<GitVerb<T>>) -> Self {
        self.needs = Some(feature);
        self.fallback = fallback.map(Box::new);
        self
    }
}

/// Output a parse cannot read. The gate reports the run as an
/// [`Exit`](crate::GitFailureKind::Exit)-kind failure (or a git kind its
/// output shows), as the TypeScript twin does for a `CommandFailed` a parse
/// throws.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Unreadable {
    /// What to say when git's stderr is empty, so the failure says what was
    /// wrong.
    said: Option<String>,
    /// The one line the parse could not read, for
    /// [`GitFailure::unreadable`](crate::GitFailure::unreadable).
    line: Option<String>,
}

impl Unreadable {
    /// The run's own output is the explanation.
    pub(crate) fn output() -> Self {
        Self::default()
    }

    /// `text` stands in for an empty stderr.
    pub(crate) fn saying(text: impl Into<String>) -> Self {
        Self {
            said: Some(text.into()),
            line: None,
        }
    }

    /// The run's own output is the explanation, and `line` is the line of it
    /// the parse could not read.
    pub(crate) fn at_line(line: impl Into<String>) -> Self {
        Self {
            said: None,
            line: Some(line.into()),
        }
    }
}

/// Turns one git result into a value or a [`GitFailure`]: the one place the
/// crate fails on an exit code.
///
/// A result that never exited (git missing, a timeout, an abort) is a
/// failure whatever the verb declares, and so is one whose output was cut
/// short: an `absent` code there was not git's answer. `argv` is what ran,
/// the client's prefix included, so the failure names it. `binary` is the
/// runner's; a runner bound to none is described as `git`.
pub(crate) fn gate<T>(
    verb: GitVerb<T>,
    result: CommandResult,
    argv: &[OsString],
    binary: Option<&OsStr>,
) -> Result<T, GitFailure> {
    let mut accepted = vec![0];
    accepted.extend_from_slice(verb.absent);
    let context = ClassifyContext {
        binary: Some(binary.unwrap_or(OsStr::new("git"))),
        args: argv,
        ok_exit_codes: &accepted,
    };
    if let Some(failure) = classify_failure(&result, &context) {
        return Err(GitFailure::classify(failure, result));
    }
    match (verb.parse)(&result) {
        Ok(value) => Ok(value),
        Err(Unreadable { said, line }) => {
            let mut result = result;
            if let Some(said) = said
                && result.stderr_lossy().trim().is_empty()
            {
                result.stderr = said.into_bytes();
            }
            let context = ClassifyContext {
                ok_exit_codes: &[],
                ..context
            };
            Err(
                GitFailure::classify(build_failure(&result, &context), result)
                    .with_unreadable(line),
            )
        }
    }
}

/// The [`Exit`](crate::GitFailureKind::Exit) failure for a git state a
/// composed method will not act on: `message` stands as git's stderr and
/// `argv` as what ran, as the twin's `stateFailure` throws.
pub(crate) fn state_failure(argv: &[OsString], message: &str) -> GitFailure {
    let result = CommandResult::exited(1).stderr(format!("{message}\n"));
    let context = ClassifyContext {
        binary: Some(OsStr::new("git")),
        args: argv,
        ok_exit_codes: &[],
    };
    GitFailure::classify(build_failure(&result, &context), result)
}

// ── argument guards ─────────────────────────────────────────────────────────

/// `value` as JSON writes a string, for a refusal message.
pub(crate) fn quoted(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Refuses a ref, remote, URL, path, pattern or config-key positional that
/// starts with `-`, which git would read as an option: `--upload-pack=<cmd>`
/// given as a remote runs `<cmd>`. `method` and `param` name it in the
/// message. Write `./-name` for a path that starts with `-`, and `@{-1}` for
/// the previous branch.
pub(crate) fn positional(method: &str, param: &str, value: &str) -> Result<OsString, GitFailure> {
    if value.starts_with('-') {
        return Err(GitFailure::refused(format!(
            "typed-git: {method}: {param} must not start with \"-\" (got {})",
            quoted(value)
        )));
    }
    Ok(value.into())
}

/// A config key for the `config` reads: [`positional`], plus a section and a
/// name. git exits 1 for a key with no `.`, or one that starts or ends with
/// `.`, the code the reads take as "unset", so a typo would read as no value.
pub(crate) fn config_key(method: &str, key: &str) -> Result<OsString, GitFailure> {
    positional(method, "key", key)?;
    if !key.contains('.') || key.starts_with('.') || key.ends_with('.') {
        return Err(GitFailure::refused(format!(
            "typed-git: {method}: key must be <section>.<name> (got {})",
            quoted(key)
        )));
    }
    Ok(key.into())
}

/// A `-c` setting's key, from the client's or a call's config:
/// `<section>.<name>`, not an option, and without `=` or a newline, which
/// would end the key early or start a second setting. Refused before git
/// runs, as the twin's `configPrefix` does.
pub(crate) fn setting_key(key: &OsStr) -> Result<(), GitFailure> {
    let text = key.to_string_lossy();
    if text.is_empty()
        || !text.contains('.')
        || text.starts_with('-')
        || text.starts_with('.')
        || text.ends_with('.')
        || text.contains(['=', '\n'])
    {
        return Err(GitFailure::refused(format!(
            "typed-git: config: key must be <section>.<name>, without \"=\" (got {})",
            quoted(&text)
        )));
    }
    Ok(())
}

// ── parse helpers ───────────────────────────────────────────────────────────
//
// A parser only ever sees exit 0 or one of the verb's declared `absent`
// codes, since the gate has already rejected everything else, so a non-zero
// exit here means absence, never failure.

/// Whether git exited 0, rather than with an `absent` code.
pub(crate) fn answered(r: &CommandResult) -> bool {
    r.exit_code() == Some(0)
}

/// Trimmed stdout, or `None` on a declared absence or an empty result.
pub(crate) fn trimmed_or_none(r: &CommandResult) -> Option<String> {
    if !answered(r) {
        return None;
    }
    let out = r.stdout_lossy();
    let out = out.trim();
    (!out.is_empty()).then(|| out.to_string())
}

/// A path git printed, as the platform writes paths. Git for Windows prints
/// `C:/x/y`, where Rust's own paths are `C:\x\y`. On unix the bytes are kept
/// as they are, so a path that is not UTF-8 survives.
pub(crate) fn native_path(bytes: &[u8]) -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(OsStr::from_bytes(bytes))
    }
    #[cfg(not(unix))]
    {
        PathBuf::from(String::from_utf8_lossy(bytes).replace('/', "\\"))
    }
}

/// The one path git printed, as a [`native_path`], or `None` on a declared
/// absence or a blank result. Only the line's own ending is dropped: a folder
/// name can end in a space.
pub(crate) fn path_or_none(r: &CommandResult) -> Option<PathBuf> {
    if !answered(r) || r.stdout.trim_ascii().is_empty() {
        return None;
    }
    let out = r.stdout.strip_suffix(b"\n").unwrap_or(&r.stdout);
    let out = out.strip_suffix(b"\r").unwrap_or(out);
    Some(native_path(out))
}

/// Non-blank lines of `out`, verbatim.
pub(crate) fn split_lines(out: &str) -> Vec<String> {
    out.split('\n')
        .filter(|l| !l.trim().is_empty())
        .map(str::to_string)
        .collect()
}

/// Non-blank stdout lines, each trimmed; empty on a declared absence.
pub(crate) fn trimmed_lines(r: &CommandResult) -> Vec<String> {
    if !answered(r) {
        return Vec::new();
    }
    split_lines(&r.stdout_lossy())
        .into_iter()
        .map(|l| l.trim().to_string())
        .collect()
}

/// NUL-separated stdout fields, empties dropped, as bytes: the parser for a
/// `-z` verb. `-z` exists because git's default output quotes a path holding
/// a space, a quote or a non-ASCII byte, and a line-splitting caller would
/// read the quotes as part of the name. NUL has no such escape.
pub(crate) fn nul_fields(r: &CommandResult) -> impl Iterator<Item = &[u8]> {
    r.stdout.split(|b| *b == 0).filter(|f| !f.is_empty())
}

/// The parser for a mutation: its result carries no value.
pub(crate) fn nothing(_: &CommandResult) -> Result<(), Unreadable> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;
    use command_seam::{StopReason, args};

    fn ran<T>(verb: GitVerb<T>, result: CommandResult) -> Result<T, GitFailure> {
        let argv = verb.argv.clone();
        gate(verb, result, &argv, None)
    }

    fn config_like() -> GitVerb<Option<String>> {
        GitVerb::new(["config", "--get", "a.b"], &[1], |r| Ok(trimmed_or_none(r)))
    }

    #[test]
    fn path_or_none_drops_the_line_ending_and_no_space_of_the_name() {
        let path = |out: &str| path_or_none(&CommandResult::exited(0).stdout(out));
        assert_eq!(path("/x/a \n"), Some(native_path(b"/x/a ")));
        assert_eq!(path("/x/a\r\n"), Some(native_path(b"/x/a")));
        assert_eq!(path("\n"), None);
        assert_eq!(path(""), None);
        let absent = CommandResult::exited(128).stdout("/x\n");
        assert_eq!(path_or_none(&absent), None);
    }

    #[test]
    fn exit_zero_and_absent_codes_reach_the_parse() {
        let got = ran(config_like(), CommandResult::exited(0).stdout("v\n"));
        assert_eq!(got.unwrap(), Some("v".to_string()));
        assert_eq!(ran(config_like(), CommandResult::exited(1)).unwrap(), None);
    }

    #[test]
    fn any_other_exit_is_the_classified_failure() {
        let err = ran(
            config_like(),
            CommandResult::exited(128).stderr("fatal: not a git repository\n"),
        )
        .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::NotARepo);
        assert_eq!(err.exit_code(), Some(128));
        assert_eq!(err.argv(), args(["config", "--get", "a.b"]));
        assert_eq!(err.binary(), Some(OsStr::new("git")));
    }

    #[test]
    fn a_run_that_never_exited_fails_though_its_stand_in_code_is_absent() {
        let err = ran(
            config_like(),
            command_seam::testing::fake_never_exited(StopReason::Timeout),
        )
        .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Timeout);
    }

    #[test]
    fn an_absent_code_with_output_cut_short_is_a_failure_not_an_answer() {
        let mut cut = CommandResult::exited(1);
        cut.output_incomplete = true;
        let err = ran(config_like(), cut).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::OutputIncomplete);
    }

    #[test]
    fn an_unreadable_answer_is_an_exit_failure_saying_why() {
        let verb = GitVerb::new(["x"], &[], |_| -> Result<(), _> {
            Err(Unreadable::saying("x printed nothing"))
        });
        let err = ran(verb, CommandResult::exited(0)).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert_eq!(err.message(), "x printed nothing");
        let verb = GitVerb::new(["x"], &[], |_| -> Result<(), _> {
            Err(Unreadable::output())
        });
        let err = ran(verb, CommandResult::exited(0).stdout("garbage\n")).unwrap_err();
        assert_eq!(err.message(), "garbage");
    }

    #[test]
    fn a_runner_binary_names_the_failure() {
        let verb = config_like();
        let argv = verb.argv.clone();
        let err = gate(
            verb,
            CommandResult::stopped(StopReason::Spawn(command_seam::SpawnProblem::NotFound)),
            &argv,
            Some(OsStr::new("/opt/git")),
        )
        .unwrap_err();
        assert_eq!(err.message(), "`/opt/git` is not installed or not on PATH.");
    }

    #[test]
    fn guards_refuse_option_like_values_with_the_twins_message() {
        let err = positional("resolve_ref", "ref", "--upload-pack=x").unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused);
        assert_eq!(
            err.to_string(),
            "typed-git: resolve_ref: ref must not start with \"-\" (got \"--upload-pack=x\")"
        );
        assert!(positional("m", "p", "./-x").is_ok());
        for bad in ["nodot", ".a", "a.", ""] {
            assert_eq!(
                config_key("config_get", bad).unwrap_err().kind(),
                GitFailureKind::Refused,
                "{bad}"
            );
        }
        assert!(config_key("config_get", "a.b").is_ok());
        assert_eq!(quoted("a\"b\\\n\u{1}"), "\"a\\\"b\\\\\\n\\u0001\"");
    }

    #[test]
    fn parse_helpers_read_answers_and_absences() {
        assert_eq!(
            trimmed_lines(&CommandResult::exited(0).stdout("  a \n\n b\n")),
            ["a", "b"]
        );
        assert!(trimmed_lines(&CommandResult::exited(1).stdout("a")).is_empty());
        assert_eq!(
            path_or_none(&CommandResult::exited(0).stdout("/x/y\n")),
            Some(PathBuf::from("/x/y"))
        );
        assert_eq!(path_or_none(&CommandResult::exited(0).stdout("\n")), None);
        assert_eq!(path_or_none(&CommandResult::exited(128)), None);
    }
}
