//! [`GitFailure`]: a failed git call, classified.
//!
//! The git-specific kinds come from git's own output, matched in English, as
//! `classifyGitFailure` in the TypeScript twin matches them. Under a
//! non-English locale git translates its messages. Those keep command-seam's
//! kind, so an unrecognised failure is still [`GitFailureKind::Exit`] with
//! git's first stderr line as its message, never a wrong git kind.
//!
//! Two kinds are not read from git's output:
//! [`UnsupportedGit`](GitFailureKind::UnsupportedGit), which a client reports
//! before it runs a verb the local git is too old for, and
//! [`Refused`](GitFailureKind::Refused), which a client reports for an
//! argument it will not hand to git.

use std::ffi::{OsStr, OsString};
use std::fmt;
use std::sync::LazyLock;

use command_seam::{
    ClassifyContext, CommandFailed, CommandFailure, CommandFailureKind, CommandResult,
    build_failure,
};
use regex::Regex;

use crate::features::UnsupportedGit;

/// Why a git call failed. [`as_str`](Self::as_str) gives the TypeScript twin's
/// spelling of each kind.
///
/// The enum is `#[non_exhaustive]`, so a `match` on it needs a `_` arm.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum GitFailureKind {
    /// git is not installed, or not on an absolute `PATH` entry.
    NotInstalled,
    /// The file found for git cannot be run.
    NotExecutable,
    /// The working directory is missing or is not a directory.
    BadCwd,
    /// The call passed its timeout and git was stopped.
    Timeout,
    /// git wrote more output than the call allows and was stopped.
    OutputCap,
    /// A signal ended git.
    Signal,
    /// The run was stopped before it finished, as by
    /// [`ProcessGroups::stop_all`](command_seam::ProcessGroups::stop_all).
    Aborted,
    /// git could not be started for another reason.
    Spawn,
    /// git exited non-zero for a reason no other kind names.
    Exit,
    /// git exited with a code the verb accepts, but its output was cut short,
    /// so it cannot be read as the whole answer. command-seam's Rust twin
    /// names this kind; the TypeScript twin reports it as `exit`.
    OutputIncomplete,
    /// git ran outside a repository ("not a git repository").
    NotARepo,
    /// The named remote does not exist ("No such remote", "'x' does not
    /// appear to be a git repository").
    NoRemote,
    /// The remote exists but could not be reached ("Could not read from
    /// remote repository", "Could not resolve host", "unable to access" and
    /// a URL without an HTTP status: a refused connection, a timeout). git
    /// says "unable to access" of a local file too, such as a config file it
    /// may not read; that is not this kind.
    RemoteUnreachable,
    /// The remote refused the credentials ("Authentication failed",
    /// "Permission denied (publickey)", "could not read Username", "unable
    /// to access" with HTTP 401 or 403).
    NotAuthenticated,
    /// The host answered that the repository is not there ("unable to
    /// access" with HTTP 404). Retrying will not help.
    NotFound,
    /// The TLS handshake failed ("SSL certificate problem"). The host was
    /// reached, so this is not [`RemoteUnreachable`](Self::RemoteUnreachable).
    Tls,
    /// The local git is older than the verb needs, or older than the 2.34
    /// floor. The verb did not run; [`GitFailure::unsupported`] says which
    /// feature, and which git it needs and found.
    UnsupportedGit,
    /// The call was not made: an argument would reach git as an option, or
    /// is malformed in a way git would misread. git did not run. The
    /// TypeScript twin throws a `TypeError` here instead of returning a
    /// failure.
    Refused,
}

impl GitFailureKind {
    /// The stable kebab-case name, such as `not-a-repo`, spelled as the
    /// TypeScript twin spells it.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotInstalled => "not-installed",
            Self::NotExecutable => "not-executable",
            Self::BadCwd => "bad-cwd",
            Self::Timeout => "timeout",
            Self::OutputCap => "output-cap",
            Self::Signal => "signal",
            Self::Aborted => "aborted",
            Self::Spawn => "spawn",
            Self::Exit => "exit",
            Self::OutputIncomplete => "output-incomplete",
            Self::NotARepo => "not-a-repo",
            Self::NoRemote => "no-remote",
            Self::RemoteUnreachable => "remote-unreachable",
            Self::NotAuthenticated => "not-authenticated",
            Self::NotFound => "not-found",
            Self::Tls => "tls",
            Self::UnsupportedGit => "unsupported-git",
            Self::Refused => "refused",
        }
    }

    fn of_command(kind: CommandFailureKind) -> Self {
        match kind {
            CommandFailureKind::NotInstalled => Self::NotInstalled,
            CommandFailureKind::NotExecutable => Self::NotExecutable,
            CommandFailureKind::BadCwd => Self::BadCwd,
            CommandFailureKind::Timeout => Self::Timeout,
            CommandFailureKind::OutputCap => Self::OutputCap,
            CommandFailureKind::Signal => Self::Signal,
            CommandFailureKind::Aborted => Self::Aborted,
            CommandFailureKind::Spawn => Self::Spawn,
            CommandFailureKind::Exit => Self::Exit,
            CommandFailureKind::OutputIncomplete => Self::OutputIncomplete,
        }
    }
}

impl fmt::Display for GitFailureKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A failed git call: what went wrong, one line for a person, and git's own
/// output.
///
/// Its `Display` is [`describe`](Self::describe): `git <verb>: <message>
/// <hint>`, which names the command that failed.
#[derive(Clone, PartialEq, Eq, thiserror::Error)]
#[error("{}", self.describe())]
pub struct GitFailure(Box<Inner>);

#[derive(Debug, Clone, PartialEq, Eq)]
struct Inner {
    kind: GitFailureKind,
    message: String,
    hint: Option<String>,
    detail: Option<String>,
    binary: Option<OsString>,
    argv: Vec<OsString>,
    exit_code: Option<i32>,
    signal: Option<i32>,
    result: Option<CommandResult>,
    unsupported: Option<UnsupportedGit>,
    unreadable: Option<String>,
}

// The result is left out: its output can be large.
impl fmt::Debug for GitFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let i = &self.0;
        f.debug_struct("GitFailure")
            .field("kind", &i.kind)
            .field("message", &i.message)
            .field("hint", &i.hint)
            .field("detail", &i.detail)
            .field("argv", &i.argv)
            .field("exit_code", &i.exit_code)
            .field("signal", &i.signal)
            .field("unsupported", &i.unsupported)
            .field("unreadable", &i.unreadable)
            .finish_non_exhaustive()
    }
}

impl GitFailure {
    /// What went wrong.
    pub fn kind(&self) -> GitFailureKind {
        self.0.kind
    }

    /// One line for a person, without the command: `This is not a git
    /// repository.`, or git's first stderr line for an
    /// [`Exit`](GitFailureKind::Exit).
    pub fn message(&self) -> &str {
        &self.0.message
    }

    /// What a person can do about it, when there is one thing to say.
    pub fn hint(&self) -> Option<&str> {
        self.0.hint.as_deref()
    }

    /// git's own words: stderr, then stdout, each trimmed, empty ones
    /// dropped. Read it rather than [`message`](Self::message) to report why
    /// git failed: git writes some failure text to stdout. For a run that
    /// never exited, the runner's own explanation.
    pub fn detail(&self) -> Option<&str> {
        self.0.detail.as_deref()
    }

    /// The binary that ran, as the runner names it: `git` for the default
    /// runner and for a runner bound to no binary.
    pub fn binary(&self) -> Option<&OsStr> {
        self.0.binary.as_deref()
    }

    /// The arguments git ran with (or would have run with), without the
    /// binary: the repository flags and the client's `-c` settings, then the verb.
    pub fn argv(&self) -> &[OsString] {
        &self.0.argv
    }

    /// git's exit code; `None` when it never reported one.
    pub fn exit_code(&self) -> Option<i32> {
        self.0.exit_code
    }

    /// The signal that ended git, when one did. For a run the runner stopped
    /// (a timeout, the output cap), the last signal it sent.
    pub fn signal(&self) -> Option<i32> {
        self.0.signal
    }

    /// The run this was classified from, with its whole output. `None` for
    /// [`UnsupportedGit`](GitFailureKind::UnsupportedGit) and
    /// [`Refused`](GitFailureKind::Refused), where git did not run.
    pub fn result(&self) -> Option<&CommandResult> {
        self.0.result.as_ref()
    }

    /// For [`UnsupportedGit`](GitFailureKind::UnsupportedGit): the feature, the
    /// git it needs, and the git found.
    pub fn unsupported(&self) -> Option<&UnsupportedGit> {
        self.0.unsupported.as_ref()
    }

    /// The first line of git's output a verb could not read, when its parse
    /// failed on one line: for [`worktree_prune`](crate::Git::worktree_prune)
    /// with [`strict`](crate::WorktreePruneOptions::strict), the first
    /// non-blank line, stdout before stderr, that is not a `Removing
    /// worktrees/` line, without its line ending. `None` for every other
    /// failure. Read it here rather than from [`detail`](Self::detail), which
    /// holds the whole output.
    pub fn unreadable(&self) -> Option<&str> {
        self.0.unreadable.as_deref()
    }

    /// This failure with `message` in place of its own: kind, argv, exit
    /// code, detail and run are kept.
    pub(crate) fn with_message(mut self, message: String) -> Self {
        self.0.message = message;
        self
    }

    /// This failure, naming `line` as the output its parse could not read.
    pub(crate) fn with_unreadable(mut self, line: Option<String>) -> Self {
        self.0.unreadable = line;
        self
    }

    /// One line that names the git command: `git <verb>: <message>`, then
    /// the hint when there is one. A [`Refused`](GitFailureKind::Refused)
    /// call's message already names the method, so it is the message alone.
    pub fn describe(&self) -> String {
        let i = &self.0;
        let line = match &i.hint {
            Some(hint) if !hint.is_empty() => format!("{} {hint}", i.message),
            _ => i.message.clone(),
        };
        if i.kind == GitFailureKind::Refused {
            return line;
        }
        match git_verb(&i.argv) {
            Some(verb) => format!("git {}: {line}", verb.to_string_lossy()),
            None => format!("git: {line}"),
        }
    }

    /// The failure for a run command-seam classified, read for git's kinds.
    pub(crate) fn classify(failure: CommandFailure, result: CommandResult) -> Self {
        let kind = GitFailureKind::of_command(failure.kind);
        let mut inner = Inner {
            kind,
            message: failure.message,
            hint: None,
            detail: failure.detail,
            binary: failure.binary,
            argv: failure.args,
            exit_code: failure.exit_code,
            signal: failure.signal,
            result: None,
            unsupported: None,
            unreadable: None,
        };
        match kind {
            GitFailureKind::NotInstalled => inner.hint = Some(INSTALL_HINT.to_string()),
            GitFailureKind::Exit => {
                let text = format!("{}\n{}", result.stderr_lossy(), result.stdout_lossy());
                if let Some((kind, message, hint)) = git_kind(&text) {
                    inner.kind = kind;
                    inner.message = message;
                    inner.hint = Some(hint.to_string());
                }
            }
            _ => {}
        }
        inner.result = Some(result);
        Self(Box::new(inner))
    }

    /// The failure for a call refused before git ran.
    pub(crate) fn refused(message: String) -> Self {
        Self(Box::new(Inner {
            kind: GitFailureKind::Refused,
            message,
            hint: None,
            detail: None,
            binary: None,
            argv: Vec::new(),
            exit_code: None,
            signal: None,
            result: None,
            unsupported: None,
            unreadable: None,
        }))
    }

    /// The failure for a git too old for a verb: `unsupported-git`.
    pub(crate) fn unsupported_git(
        message: String,
        hint: String,
        detail: String,
        argv: Vec<OsString>,
        unsupported: UnsupportedGit,
    ) -> Self {
        Self(Box::new(Inner {
            kind: GitFailureKind::UnsupportedGit,
            message,
            hint: Some(hint),
            detail: Some(detail),
            binary: None,
            argv,
            exit_code: None,
            signal: None,
            result: None,
            unsupported: Some(unsupported),
            unreadable: None,
        }))
    }
}

const INSTALL_HINT: &str = "Install git from https://git-scm.com.";

/// The git failure for a [`CommandFailed`] caught from a git run, such as one
/// [`command_seam::run_checked`] returned: command-seam's kind, or a git kind
/// read from git's output. A run whose runner named no binary is described
/// as `git`.
pub fn classify_git_failure(failed: &CommandFailed) -> GitFailure {
    let failure = if failed.failure.binary.is_none() {
        let context = ClassifyContext {
            binary: Some(OsStr::new("git")),
            args: &failed.failure.args,
            ok_exit_codes: &[],
        };
        build_failure(&failed.result, &context)
    } else {
        failed.failure.clone()
    };
    GitFailure::classify(failure, failed.result.clone())
}

/// A fixed pattern of this module. The tests compile each one.
fn pattern(source: &str) -> Regex {
    Regex::new(source).expect("a git failure pattern compiles")
}

static NAMED_REMOTE: LazyLock<Regex> = LazyLock::new(|| pattern(r"No such remote:? '([^']+)'"));
static NOT_A_REMOTE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"fatal: '([^']+)' does not appear to be a git repository"));
static NOT_A_REPO: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)not a git repository"));
static HTTP_STATUS: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"unable to access[^\n]*returned error: ([0-9]{3})"));
static REFUSED_CREDENTIALS: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)Authentication failed|Permission denied \(publickey\)|could not read (Username|Password)",
    )
});
static TLS: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"(?i)unable to access[^\n]*SSL certificate problem|SSL certificate problem")
});
static UNREACHABLE: LazyLock<Regex> = LazyLock::new(|| {
    // `unable to access '<path>': Permission denied` is about a local file.
    pattern(
        r"Could not read from remote repository|Could not resolve host|unable to access '[a-z][a-z0-9+.-]*://",
    )
});

/// The git kind, message and hint `text` (stderr, a newline, stdout) shows,
/// in the TypeScript twin's order; `None` for a plain exit.
fn git_kind(text: &str) -> Option<(GitFailureKind, String, &'static str)> {
    const REMOTES_HINT: &str = "List the remotes with `git remote -v`.";
    let captured = |re: &Regex| re.captures(text).and_then(|c| c.get(1)).map(|m| m.as_str());

    if NOT_A_REPO.is_match(text) {
        return Some((
            GitFailureKind::NotARepo,
            "This is not a git repository.".to_string(),
            "Run it inside a git repository, or create one with `git init`.",
        ));
    }
    if text.contains("No such remote") {
        let message = match captured(&NAMED_REMOTE) {
            Some(remote) => format!("The remote '{remote}' does not exist."),
            None => "That remote does not exist.".to_string(),
        };
        return Some((GitFailureKind::NoRemote, message, REMOTES_HINT));
    }
    // "unable to access" with a status means the host answered. A refusal or
    // a wrong URL will not clear up by retrying, so it must not read as
    // unreachable.
    let status = captured(&HTTP_STATUS);
    if REFUSED_CREDENTIALS.is_match(text) || matches!(status, Some("401" | "403")) {
        return Some((
            GitFailureKind::NotAuthenticated,
            "The remote refused the credentials.".to_string(),
            "Check that you are signed in to the host, or that your SSH key is added.",
        ));
    }
    if status == Some("404") {
        return Some((
            GitFailureKind::NotFound,
            "The remote repository was not found, or you cannot see it.".to_string(),
            "Check the remote URL, and that your account can see the repository.",
        ));
    }
    if TLS.is_match(text) {
        return Some((
            GitFailureKind::Tls,
            "The remote's TLS certificate could not be verified.".to_string(),
            "Check the system clock and CA certificates, or the remote's certificate.",
        ));
    }
    if let Some(remote) = captured(&NOT_A_REMOTE) {
        return Some((
            GitFailureKind::NoRemote,
            format!("The remote '{remote}' does not exist or is not a git repository."),
            REMOTES_HINT,
        ));
    }
    if UNREACHABLE.is_match(text) {
        return Some((
            GitFailureKind::RemoteUnreachable,
            "The remote could not be reached.".to_string(),
            "Check your network connection and the remote URL.",
        ));
    }
    None
}

/// The git verb in `argv`, past any leading `-c <k=v>` / `-C <dir>` options
/// (other global options are expected in their `--opt=value` form); `None`
/// when argv has none.
fn git_verb(argv: &[OsString]) -> Option<&OsStr> {
    let mut words = argv.iter();
    while let Some(word) = words.next() {
        if word == "-c" || word == "-C" {
            words.next();
        } else if !word.to_string_lossy().starts_with('-') {
            return Some(word);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use command_seam::args;

    fn exited(code: i32, stderr: &str, stdout: &str) -> GitFailure {
        let result = CommandResult::exited(code).stderr(stderr).stdout(stdout);
        let argv = args(["fetch", "origin"]);
        let context = ClassifyContext {
            binary: Some(OsStr::new("git")),
            args: &argv,
            ok_exit_codes: &[],
        };
        GitFailure::classify(build_failure(&result, &context), result)
    }

    fn kind_of(stderr: &str) -> (GitFailureKind, String) {
        let f = exited(128, stderr, "");
        (f.kind(), f.message().to_string())
    }

    #[test]
    fn stderr_patterns_give_git_kinds_in_the_twins_order() {
        use GitFailureKind as K;
        let cases: &[(&str, K, &str)] = &[
            (
                "fatal: not a git repository (or any of the parent directories): .git",
                K::NotARepo,
                "This is not a git repository.",
            ),
            (
                "error: No such remote: 'upstream'",
                K::NoRemote,
                "The remote 'upstream' does not exist.",
            ),
            (
                "fatal: No such remote 'origin'",
                K::NoRemote,
                "The remote 'origin' does not exist.",
            ),
            (
                "error: No such remote",
                K::NoRemote,
                "That remote does not exist.",
            ),
            (
                "fatal: 'nope' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.",
                K::NoRemote,
                "The remote 'nope' does not exist or is not a git repository.",
            ),
            (
                "fatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights",
                K::RemoteUnreachable,
                "The remote could not be reached.",
            ),
            (
                "fatal: unable to access 'https://example.invalid/r.git/': Could not resolve host: example.invalid",
                K::RemoteUnreachable,
                "The remote could not be reached.",
            ),
            (
                "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403",
                K::NotAuthenticated,
                "The remote refused the credentials.",
            ),
            (
                "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 401",
                K::NotAuthenticated,
                "The remote refused the credentials.",
            ),
            (
                "fatal: unable to access 'https://github.com/o/nope.git/': The requested URL returned error: 404",
                K::NotFound,
                "The remote repository was not found, or you cannot see it.",
            ),
            (
                "fatal: unable to access 'https://git.example.com/o/r.git/': SSL certificate problem: unable to get local issuer certificate",
                K::Tls,
                "The remote's TLS certificate could not be verified.",
            ),
            (
                "fatal: unable to access 'https://github.com/o/r.git/': Failed to connect to github.com port 443 after 21000 ms: Timed out",
                K::RemoteUnreachable,
                "The remote could not be reached.",
            ),
            (
                "remote: Invalid username or password.\nfatal: Authentication failed for 'https://github.com/o/r.git/'",
                K::NotAuthenticated,
                "The remote refused the credentials.",
            ),
            (
                "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
                K::NotAuthenticated,
                "The remote refused the credentials.",
            ),
            (
                "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
                K::NotAuthenticated,
                "The remote refused the credentials.",
            ),
            (
                "fatal: Not A Git Repository",
                K::NotARepo,
                "This is not a git repository.",
            ),
            (
                "fatal: bad revision 'nope'",
                K::Exit,
                "fatal: bad revision 'nope'",
            ),
        ];
        for (stderr, kind, message) in cases {
            assert_eq!(kind_of(stderr), (*kind, (*message).to_string()), "{stderr}");
        }
    }

    #[test]
    fn git_kinds_read_stdout_too() {
        let f = exited(1, "", "fatal: not a git repository\n");
        assert_eq!(f.kind(), GitFailureKind::NotARepo);
        assert_eq!(f.detail(), Some("fatal: not a git repository"));
    }

    #[test]
    fn a_stopped_run_keeps_command_seams_kind_even_with_git_words() {
        let result = CommandResult::stopped(command_seam::StopReason::Timeout)
            .stop_details(Some(9), Some("timed out".into()))
            .stderr("fatal: not a git repository");
        let argv = args(["status"]);
        let context = ClassifyContext {
            binary: Some(OsStr::new("git")),
            args: &argv,
            ok_exit_codes: &[],
        };
        let f = GitFailure::classify(build_failure(&result, &context), result);
        assert_eq!(f.kind(), GitFailureKind::Timeout);
        assert_eq!(f.signal(), Some(9));
        assert_eq!(f.exit_code(), None);
    }

    #[test]
    fn not_installed_carries_the_install_hint() {
        let result = CommandResult::stopped(command_seam::StopReason::Spawn(
            command_seam::SpawnProblem::NotFound,
        ));
        let failed = command_seam::run_checked(
            &command_seam::testing::FakeRunner::from_fn(move |_, _| Some(result.clone())),
            &args(["status"]),
            &command_seam::RunOptions::default(),
        )
        .unwrap_err();
        let f = classify_git_failure(&failed);
        assert_eq!(f.kind(), GitFailureKind::NotInstalled);
        assert_eq!(f.message(), "`git` is not installed or not on PATH.");
        assert_eq!(f.hint(), Some(INSTALL_HINT));
        assert_eq!(
            f.to_string(),
            "git status: `git` is not installed or not on PATH. Install git from https://git-scm.com."
        );
    }

    #[test]
    fn describe_names_the_verb_past_c_settings_and_repository_flags() {
        let verb = |words: &[&str]| git_verb(&args(words.iter().copied())).map(OsStr::to_os_string);
        assert_eq!(
            verb(&["-c", "a.b=c", "--git-dir=/x", "fetch", "origin"]),
            Some("fetch".into())
        );
        assert_eq!(verb(&["-C", "dir", "status"]), Some("status".into()));
        assert_eq!(verb(&["--version"]), None);
        let f = exited(128, "fatal: bad", "");
        assert_eq!(f.describe(), "git fetch: fatal: bad");
    }

    #[test]
    fn every_kind_has_the_twins_spelling() {
        use GitFailureKind as K;
        let names = [
            (K::NotInstalled, "not-installed"),
            (K::NotExecutable, "not-executable"),
            (K::BadCwd, "bad-cwd"),
            (K::Timeout, "timeout"),
            (K::OutputCap, "output-cap"),
            (K::Signal, "signal"),
            (K::Aborted, "aborted"),
            (K::Spawn, "spawn"),
            (K::Exit, "exit"),
            (K::OutputIncomplete, "output-incomplete"),
            (K::NotARepo, "not-a-repo"),
            (K::NoRemote, "no-remote"),
            (K::RemoteUnreachable, "remote-unreachable"),
            (K::NotAuthenticated, "not-authenticated"),
            (K::NotFound, "not-found"),
            (K::Tls, "tls"),
            (K::UnsupportedGit, "unsupported-git"),
            (K::Refused, "refused"),
        ];
        for (kind, name) in names {
            assert_eq!(kind.as_str(), name);
            assert_eq!(kind.to_string(), name);
        }
    }
}
