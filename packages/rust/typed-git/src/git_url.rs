//! Reading a git repository reference (https, ssh, scp-style, `owner/repo`
//! shorthand, `github:owner/repo`, …) into its host, owner and project.
//!
//! Known hosts (GitHub, GitLab, Bitbucket, Sourcehut and gists) are read as
//! npm's `hosted-git-info` reads them, the parser the TypeScript twin uses;
//! any other clone URL is read host-agnostically by
//! [`parse_remote_url`](crate::parse_remote_url).

use std::sync::LazyLock;

use regex::Regex;

use crate::hosted;
use crate::remote_url::{ANY, parse_remote_url};

/// A parsed reference to a repository on a known git host.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitHostInfo {
    /// Short host name: `github`, `gitlab`, `bitbucket`, `gist` or `sourcehut`.
    pub kind: String,
    /// The host's domain, such as `github.com`.
    pub domain: String,
    /// The owner, or `None` where the reference names none (`gist:abc123`).
    pub user: Option<String>,
    /// The project, without a `.git` suffix.
    pub project: String,
    /// A branch, tag or sha the reference named (`#v1.0.0`), or `None`.
    pub committish: Option<String>,
}

/// `ref_` as a reference to a known git host, or `None` when it names none.
///
/// ```
/// let info = typed_git::parse_git_url("git@github.com:acme/widgets.git#v1").unwrap();
/// assert_eq!(info.kind, "github");
/// assert_eq!(info.user.as_deref(), Some("acme"));
/// assert_eq!(info.project, "widgets");
/// assert_eq!(info.committish.as_deref(), Some("v1"));
/// assert_eq!(typed_git::parse_git_url("/srv/git/widgets"), None);
/// ```
#[must_use]
pub fn parse_git_url(ref_: &str) -> Option<GitHostInfo> {
    let info = hosted::from_url(ref_)?;
    Some(GitHostInfo {
        kind: info.kind.to_string(),
        domain: info.domain.to_string(),
        user: info.user,
        project: info.project,
        committish: Some(info.committish).filter(|c| !c.is_empty()),
    })
}

/// `ref_` as a scp-style SSH clone URL (`git@github.com:owner/repo.git`), or
/// `None` when it names no known git host: `hosted-git-info`'s `ssh()`, as
/// the twin's `gitSshUrl` returns it. A committish stays on as `#<ref>`, and
/// a gist has no owner in the URL.
///
/// ```
/// assert_eq!(
///     typed_git::git_ssh_url("https://github.com/acme/widgets").as_deref(),
///     Some("git@github.com:acme/widgets.git")
/// );
/// assert_eq!(typed_git::git_ssh_url("not a git url"), None);
/// ```
#[must_use]
pub fn git_ssh_url(ref_: &str) -> Option<String> {
    let info = hosted::from_url(ref_)?;
    let fragment = if info.committish.is_empty() {
        String::new()
    } else {
        format!("#{}", info.committish)
    };
    Some(if info.kind == "gist" {
        format!("git@{}:{}.git{fragment}", info.domain, info.project)
    } else {
        // The library's template writes a missing owner as `null`
        // (`github:widgets`); kept, so both twins answer alike.
        let user = info.user.as_deref().unwrap_or("null");
        format!("git@{}:{user}/{}.git{fragment}", info.domain, info.project)
    })
}

/// The protocol [`parse_repo_ref`] gives a clone URL for input that names
/// none (`owner/repo`, `github:owner/repo`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum CloneProtocol {
    /// `https://<host>/<owner>/<repo>.git`.
    #[default]
    Https,
    /// `git@<host>:<owner>/<repo>.git`.
    Ssh,
}

/// A hosted repository named by any reference a person might paste: one
/// coordinate and one clone URL.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub struct RepoRef {
    /// `github.com`, `gitlab.com`, …, as the host table names it.
    pub host: String,
    /// The owner; a GitLab nested group stays whole (`group/sub`).
    pub owner: String,
    /// The repository, without `.git`.
    pub repo: String,
    /// What `git clone` is given.
    pub clone_url: String,
    /// A branch or tag the input named (`#v1`, `/tree/<branch>`), or `None`.
    /// A `/tree/` path is read to its first segment, so `feat/x` arrives as
    /// `feat`.
    pub committish: Option<String>,
}

static SSH_INPUT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:ssh://|[A-Za-z0-9._-]+@)").expect("valid regex"));
static HTTP_INPUT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^https?://").expect("valid regex"));
/// A GitLab page, `https://host/group/sub/repo/-/…`, cut at its `/-/`.
static GITLAB_PAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^(https?://[^/?#]+(?:/[^/?#]+){{2,}}?)/-(?:[/?#]{ANY}*)?$"
    ))
    .expect("valid regex")
});
/// `https://host/a/b/anything…`, cut to `https://host/a/b`.
static WEB_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^(https?://[^/?#]+/[^/?#]+/[^/?#]+)(?:[/?#]{ANY}*)?$"
    ))
    .expect("valid regex")
});

/// JavaScript's `String.prototype.trim`: white space, line terminators and
/// the byte-order mark.
fn js_trim(text: &str) -> &str {
    text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// Reduces `input` to a [`RepoRef`], or `None` when it names no hosted
/// repository (a local path, an unknown host).
///
/// [`parse_git_url`] reads clone URLs and shorthand but refuses the web pages
/// people often copy, such as a pull request, an issue or a file, because it
/// takes `/pull/12` as part of the project path. So an http(s) input that
/// fails to parse is retried with its path cut to `/<owner>/<repo>` (a GitLab
/// page first at its `/-/`, which keeps a nested group whole).
///
/// `protocol` decides the clone URL only for an input that carries none
/// (`owner/repo`, `github:owner/repo`); an explicit `https://…` or `git@…:`
/// input is cloned the way it was reached.
///
/// ```
/// use typed_git::{CloneProtocol, parse_repo_ref};
/// let r = parse_repo_ref("https://github.com/acme/widgets/pull/12", CloneProtocol::Https).unwrap();
/// assert_eq!((r.owner.as_str(), r.repo.as_str()), ("acme", "widgets"));
/// assert_eq!(r.clone_url, "https://github.com/acme/widgets.git");
/// let r = parse_repo_ref("acme/widgets", CloneProtocol::Ssh).unwrap();
/// assert_eq!(r.clone_url, "git@github.com:acme/widgets.git");
/// ```
#[must_use]
pub fn parse_repo_ref(input: &str, protocol: CloneProtocol) -> Option<RepoRef> {
    let text = js_trim(input);
    if text.is_empty() {
        return None;
    }
    let info = parse_git_url(text).or_else(|| parse_web_page(text))?;
    let owner = info.user.filter(|u| !u.is_empty())?;
    if info.project.is_empty() {
        return None;
    }
    let kind = if SSH_INPUT.is_match(text) {
        CloneProtocol::Ssh
    } else if HTTP_INPUT.is_match(text) {
        CloneProtocol::Https
    } else {
        protocol
    };
    let (host, repo) = (info.domain, info.project);
    let clone_url = match kind {
        CloneProtocol::Ssh => format!("git@{host}:{owner}/{repo}.git"),
        CloneProtocol::Https => format!("https://{host}/{owner}/{repo}.git"),
    };
    Some(RepoRef {
        host,
        owner,
        repo,
        clone_url,
        committish: info.committish,
    })
}

/// A web page under a project, read as the project. A GitLab page is first
/// cut at its `/-/`, which keeps a nested group whole. When that names no
/// project (a GitHub path can hold a `-` segment too), the page is cut to its
/// first two path segments instead.
fn parse_web_page(text: &str) -> Option<GitHostInfo> {
    if let Some(m) = GITLAB_PAGE.captures(text)
        && let Some(info) = parse_git_url(&m[1])
        && info.user.as_deref().is_some_and(|u| !u.is_empty())
        && !info.project.is_empty()
    {
        return Some(info);
    }
    let trimmed = WEB_PATH
        .captures(text)
        .map_or(text, |m| m.get(1).map_or(text, |g| g.as_str()));
    parse_git_url(trimmed)
}

/// The repository a git remote names, and the host it is on.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct RemoteRepo {
    /// The host, lower-cased and without a port: `github.com`, `git.example.com`.
    pub host: String,
    /// The owner; a GitLab nested group stays whole (`group/sub`).
    pub owner: String,
    /// The repository, without a `.git` suffix.
    pub repo: String,
}

/// The repository a git remote reference names, or `None` when it names no
/// project (a local path, a single path segment).
///
/// A known host is read with [`parse_git_url`] first, so `owner/repo` and
/// `github:owner/repo` shorthand read as GitHub and a GitLab nested group
/// stays whole in `owner`. Any other clone URL, such as a GitHub Enterprise
/// or a self-hosted Forgejo remote, is read by
/// [`parse_remote_url`](crate::parse_remote_url): `host/owner/repo`,
/// scp-style or `scheme://`, where `owner` is the second to last path
/// segment. With no user, a single letter before an scp colon is a Windows
/// drive (`C:/x`) on every platform, so a drive path is `None`.
///
/// `ssh.github.com` (GitHub's SSH over port 443) and `www.github.com` read
/// as `github.com`. To decide which forge a host is, compare `host`, never
/// the URL text.
///
/// ```
/// let repo = typed_git::parse_remote_repo("ssh://git@Git.Example.com:2222/team/app.git").unwrap();
/// assert_eq!((repo.host.as_str(), repo.owner.as_str(), repo.repo.as_str()),
///            ("git.example.com", "team", "app"));
/// ```
#[must_use]
pub fn parse_remote_repo(url: &str) -> Option<RemoteRepo> {
    if let Some(info) = parse_git_url(url)
        && let Some(user) = info.user.filter(|u| !u.is_empty())
        && !info.project.is_empty()
    {
        return Some(RemoteRepo {
            host: canonical_host(&info.domain),
            owner: user,
            repo: info.project,
        });
    }
    let remote = parse_remote_url(url)?;
    Some(RemoteRepo {
        host: canonical_host(&remote.host),
        owner: remote.owner,
        repo: remote.repo,
    })
}

/// `host` lower-cased, with GitHub's other names (`ssh.github.com`, its
/// SSH-over-443 endpoint, and `www.github.com`) read as `github.com`.
pub(crate) fn canonical_host(host: &str) -> String {
    let lower = host.to_lowercase();
    match lower.as_str() {
        "ssh.github.com" | "www.github.com" => "github.com".to_string(),
        _ => lower,
    }
}
