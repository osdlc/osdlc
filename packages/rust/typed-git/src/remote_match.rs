//! Reading a remote into the repository it names when its host is an SSH
//! config alias, and deciding whether two remotes name one repository.
//!
//! [`parse_remote_repo`](crate::parse_remote_repo) takes a host as written.
//! A remote such as `git@github-work:acme/widgets.git` names a `Host` entry
//! in the SSH config, the usual setup for two accounts on one forge, and only
//! ssh knows the host behind it. [`read_remote`] asks `ssh -G`, as `gh` does.

use std::collections::HashMap;
use std::ffi::OsString;
use std::fmt;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::Duration;

use command_seam::{CommandRunner, RunOptions};
use regex::Regex;

use crate::git_url::{RemoteRepo, canonical_host, parse_remote_repo};
use crate::remote_url::{ANY, parse_remote_url, scp_parts};
use crate::runner::AbsolutePathRunner;

/// A repository to match: owner and repo, and its host when that is known.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct RepoCoordinate {
    /// The owner.
    pub owner: String,
    /// The repository.
    pub repo: String,
    /// The host, when it is known.
    pub host: Option<String>,
}

impl From<RemoteRepo> for RepoCoordinate {
    fn from(remote: RemoteRepo) -> Self {
        Self {
            owner: remote.owner,
            repo: remote.repo,
            host: Some(remote.host),
        }
    }
}

impl From<&RemoteRepo> for RepoCoordinate {
    fn from(remote: &RemoteRepo) -> Self {
        remote.clone().into()
    }
}

/// Whether `a` and `b` name one repository: owner and repo in any letter
/// case, and the host too when both name one.
#[must_use]
pub fn same_repo(a: &RepoCoordinate, b: &RepoCoordinate) -> bool {
    if let (Some(x), Some(y)) = (&a.host, &b.host)
        && x.to_lowercase() != y.to_lowercase()
    {
        return false;
    }
    a.owner.to_lowercase() == b.owner.to_lowercase()
        && a.repo.to_lowercase() == b.repo.to_lowercase()
}

/// Looks up the host an SSH config alias stands for; `None` when it stands
/// for none. Any `Fn(&str) -> Option<String>` is one.
pub trait SshAliasResolver {
    /// The host `alias` stands for, or `None`.
    fn resolve(&self, alias: &str) -> Option<String>;
}

impl<F: Fn(&str) -> Option<String>> SshAliasResolver for F {
    fn resolve(&self, alias: &str) -> Option<String> {
        self(alias)
    }
}

/// How long `ssh -G` may take before the alias reads as unresolved.
const SSH_TIMEOUT: Duration = Duration::from_secs(5);

/// One label of an alias: letters, digits, `_` and `-`, with `-` at neither
/// end, at most 63 characters. A DNS label in any letter case, plus `_`,
/// which SSH config aliases such as `github_work` use and which is neither
/// shell syntax nor option syntax.
static ALIAS_LABEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$")
        .expect("the alias label pattern compiles")
});

static HOSTNAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^hostname (\S+)$").expect("the hostname pattern compiles"));

/// Whether `host` is a plain host name: at most 253 characters of labels
/// ([`ALIAS_LABEL`]) joined by `.`. Only such a name is passed to ssh.
fn plain_host_name(host: &str) -> bool {
    host.encode_utf16().count() <= 253 && host.split('.').all(|label| ALIAS_LABEL.is_match(label))
}

/// A resolver that asks `ssh -G` for the host an alias stands for, and
/// caches each answer for its own life. `None` when ssh is missing, fails,
/// or maps the alias to itself.
///
/// An alias that is not a plain host name (labels of letters, digits, `_`
/// and `-`, joined by `.`) is `None` with no ssh call, so a remote's host
/// reaches ssh only when it can hold no shell syntax: `ssh -G` reads the
/// person's config, and an OpenSSH before 9.6 expands the host into a
/// `Match exec` command there unchecked, while a checkout's own config
/// chooses its remote's host.
///
/// ssh runs from the home directory with a 5 s limit, so a slow or prompting
/// config cannot hang the caller.
pub struct SshResolver {
    runner: Arc<dyn CommandRunner>,
    cache: Mutex<HashMap<String, Option<String>>>,
}

impl SshResolver {
    /// A resolver that runs ssh through `runner`.
    #[must_use]
    pub fn new(runner: Arc<dyn CommandRunner>) -> Self {
        Self {
            runner,
            cache: Mutex::new(HashMap::new()),
        }
    }

    fn ask(&self, alias: &str) -> Option<String> {
        let args = [
            OsString::from("-G"),
            OsString::from("--"),
            OsString::from(alias),
        ];
        let opts = RunOptions {
            cwd: std::env::home_dir(),
            timeout: Some(SSH_TIMEOUT),
            ..RunOptions::default()
        };
        let out = self.runner.run(&args, &opts);
        if out.exit_code() != Some(0) {
            return None;
        }
        let stdout = out.stdout_lossy();
        let named = stdout
            .split(['\n', '\r', '\u{2028}', '\u{2029}'])
            .find_map(|line| HOSTNAME.captures(line))
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string())?;
        (named.to_lowercase() != alias.to_lowercase()).then_some(named)
    }
}

impl Default for SshResolver {
    /// A resolver that finds `ssh` on absolute `PATH` entries only, as the
    /// git client does for `git`.
    fn default() -> Self {
        Self::new(Arc::new(AbsolutePathRunner::new("ssh")))
    }
}

impl fmt::Debug for SshResolver {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SshResolver")
            .field("binary", &self.runner.binary())
            .finish_non_exhaustive()
    }
}

impl SshAliasResolver for SshResolver {
    fn resolve(&self, alias: &str) -> Option<String> {
        let cache = || self.cache.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(cached) = cache().get(alias) {
            return cached.clone();
        }
        if !plain_host_name(alias) {
            return None;
        }
        let host = self.ask(alias);
        cache().insert(alias.to_string(), host.clone());
        host
    }
}

/// An [`SshResolver`] that runs ssh through `runner`.
#[must_use]
pub fn ssh_alias_resolver(runner: Arc<dyn CommandRunner>) -> SshResolver {
    SshResolver::new(runner)
}

/// The resolver [`read_remote`] uses, so its cache lasts the process.
static DEFAULT_RESOLVER: LazyLock<SshResolver> = LazyLock::new(SshResolver::default);

static SSH_SCHEME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:ssh|git\+ssh|ssh\+git)://").expect("the ssh scheme pattern compiles")
});

static SSH_URI_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^(?:ssh|git\+ssh|ssh\+git)://(?:[^@/]+@)?[^/]+/({ANY}+)$"
    ))
    .expect("the ssh path pattern compiles")
});

/// Whether `url` is an SSH remote: `ssh://…` (or git's `git+ssh://` and
/// `ssh+git://` spellings), or the scp-like `[user@]host:path` form git
/// reads when a colon comes before any slash. With no user, a single letter
/// before the colon is a Windows drive (`C:/x`, `C:\x`), on every platform,
/// as git reads it on Windows.
///
/// ```
/// assert!(typed_git::is_ssh_remote("git@github.com:acme/widgets.git"));
/// assert!(!typed_git::is_ssh_remote("https://github.com/acme/widgets"));
/// assert!(!typed_git::is_ssh_remote("C:/src/widgets"));
/// ```
#[must_use]
pub fn is_ssh_remote(url: &str) -> bool {
    SSH_SCHEME.is_match(url) || scp_parts(url).is_some()
}

/// `url` read as [`parse_remote_repo`](crate::parse_remote_repo) reads it,
/// but with an SSH config alias replaced by the host ssh's config gives for
/// it (`git@github-work:o/r.git`). The result is what the same URL written
/// with the resolved host reads as: the host lower-cased, `ssh.github.com`
/// as `github.com`, and a GitLab nested group whole in `owner`.
///
/// ssh is asked only for an SSH remote whose host is not `github.com`, with
/// a process-wide [`SshResolver`]. It is asked for the host as the URL writes
/// it, since ssh's `Host` patterns are matched by letter case. The hosts of other URL schemes are taken
/// as written, and an alias ssh cannot resolve keeps its own name. Use
/// [`read_remote_with`] to answer without ssh.
#[must_use]
pub fn read_remote(url: &str) -> Option<RemoteRepo> {
    read_remote_with(url, &*DEFAULT_RESOLVER)
}

/// [`read_remote`] with `resolver` answering for SSH config aliases.
///
/// ```
/// let resolver = |alias: &str| (alias == "github-work").then(|| "ssh.github.com".to_string());
/// let repo = typed_git::read_remote_with("git@github-work:acme/widgets.git", &resolver).unwrap();
/// assert_eq!(repo.host, "github.com");
/// ```
#[must_use]
pub fn read_remote_with(url: &str, resolver: &dyn SshAliasResolver) -> Option<RemoteRepo> {
    let remote = parse_remote_repo(url)?;
    if remote.host == "github.com" || !is_ssh_remote(url) {
        return Some(remote);
    }
    // ssh matches `Host` patterns by letter case, and `remote.host` is
    // lower-cased.
    let alias = parse_remote_url(url)
        .map(|written| written.host)
        .filter(|written| canonical_host(written) == remote.host)
        .unwrap_or_else(|| remote.host.clone());
    let Some(target) = resolver.resolve(&alias) else {
        return Some(remote);
    };
    // Read the URL again with only the host replaced: hosted-git-info did
    // not know the alias host, so `remote` kept only the last two segments.
    let reparsed =
        ssh_path(url).and_then(|path| parse_remote_repo(&format!("ssh://git@{target}/{path}")));
    Some(reparsed.unwrap_or(RemoteRepo {
        host: canonical_host(&target),
        ..remote
    }))
}

/// The repository path of an SSH remote, without a leading `/`: the part
/// after the host of `ssh://[user@]host[:port]/path` (and its `git+ssh://`
/// and `ssh+git://` spellings), or after the colon of `[user@]host:path`.
fn ssh_path(url: &str) -> Option<String> {
    let text = url.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let path = SSH_URI_PATH
        .captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str())
        .or_else(|| scp_parts(text).map(|(_, path)| path))?;
    let path = path.trim_start_matches('/');
    (!path.is_empty()).then(|| path.to_string())
}

#[cfg(test)]
mod tests {
    use command_seam::testing::{FakeRunner, fake_never_exited};
    use command_seam::{CommandResult, StopReason};

    use super::*;

    #[test]
    fn same_repo_ignores_case_and_a_missing_host() {
        let a = RepoCoordinate {
            owner: "Acme".into(),
            repo: "Widgets".into(),
            host: Some("GitHub.com".into()),
        };
        let mut b = RepoCoordinate {
            owner: "acme".into(),
            repo: "widgets".into(),
            host: None,
        };
        assert!(same_repo(&a, &b));
        b.host = Some("github.com".into());
        assert!(same_repo(&a, &b));
        b.host = Some("gitlab.com".into());
        assert!(!same_repo(&a, &b));
        b.host = None;
        b.repo = "gadgets".into();
        assert!(!same_repo(&a, &b));
    }

    #[test]
    fn plain_host_names_only() {
        assert!(plain_host_name("github-work"));
        assert!(plain_host_name("github_work.example.com"));
        assert!(!plain_host_name("-oProxyCommand=x"));
        assert!(!plain_host_name("a$(id)"));
        assert!(!plain_host_name("a-"));
        assert!(!plain_host_name(""));
        assert!(!plain_host_name(&"a".repeat(64)));
        assert!(!plain_host_name(&["a"; 128].join(".")));
    }

    fn ssh_says(stdout: &str) -> Arc<FakeRunner> {
        let stdout = stdout.to_string();
        Arc::new(FakeRunner::from_fn(move |_args, _opts| {
            Some(CommandResult::exited(0).stdout(stdout.clone()))
        }))
    }

    #[test]
    fn the_resolver_reads_hostname_and_caches() {
        let fake = ssh_says("user git\r\nhostname ssh.github.com\r\nport 443\r\n");
        let resolver = ssh_alias_resolver(fake.clone());
        assert_eq!(
            resolver.resolve("github-work").as_deref(),
            Some("ssh.github.com")
        );
        assert_eq!(
            resolver.resolve("github-work").as_deref(),
            Some("ssh.github.com")
        );
        let calls = fake.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(
            calls[0].args,
            ["-G", "--", "github-work"].map(OsString::from)
        );
        assert_eq!(calls[0].opts.timeout, Some(SSH_TIMEOUT));
    }

    #[test]
    fn the_resolver_answers_none_for_itself_a_failure_or_shell_syntax() {
        let resolver = ssh_alias_resolver(ssh_says("hostname GitHub-Work\n"));
        assert_eq!(resolver.resolve("github-work"), None);

        let fake = Arc::new(FakeRunner::from_fn(|_, _| {
            Some(CommandResult::exited(255).stdout("hostname elsewhere\n"))
        }));
        assert_eq!(ssh_alias_resolver(fake).resolve("x"), None);

        let missing = Arc::new(FakeRunner::from_fn(|_, _| {
            Some(fake_never_exited(StopReason::Timeout))
        }));
        assert_eq!(ssh_alias_resolver(missing).resolve("x"), None);

        let fake = ssh_says("hostname evil\n");
        assert_eq!(ssh_alias_resolver(fake.clone()).resolve("a;b"), None);
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn ssh_is_asked_for_the_alias_as_the_url_writes_it() {
        let work = |alias: &str| (alias == "GitHub-Work").then(|| "github.com".to_string());
        for url in [
            "git@GitHub-Work:acme/widgets.git",
            "ssh://git@GitHub-Work:22/acme/widgets",
        ] {
            assert_eq!(read_remote_with(url, &work).unwrap().host, "github.com");
        }
        let other = read_remote_with("git@github-work:acme/widgets.git", &work).unwrap();
        assert_eq!(other.host, "github-work");
        // An alias ssh does not resolve still reads lower-cased.
        let other = read_remote_with("git@GitHub-Home:acme/widgets.git", &work).unwrap();
        assert_eq!(other.host, "github-home");
    }

    #[test]
    fn ssh_paths() {
        assert_eq!(
            ssh_path("ssh://git@h:22/a/b.git").as_deref(),
            Some("a/b.git")
        );
        assert_eq!(ssh_path(" git@h:/a/b ").as_deref(), Some("a/b"));
        assert_eq!(ssh_path("https://h/a/b"), None);
        assert_eq!(ssh_path("git@h:/"), None);
    }
}
