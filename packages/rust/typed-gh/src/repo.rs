//! The repository and host a call talks to.

use std::fmt;

/// A repository on GitHub. Its `Display` is `owner/name`. Only [`parse`]
/// makes one, so it is always safe to put in an argument or a path.
///
/// GitHub's names do not differ by case, but `==` does.
///
/// ```compile_fail,E0451
/// // No literal: it would skip the checks.
/// typed_gh::RepoSlug { owner: "-R".to_owned(), name: "x/../y".to_owned() };
/// ```
///
/// [`parse`]: RepoSlug::parse
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoSlug {
    owner: String,
    name: String,
}

impl RepoSlug {
    /// `owner/name` as GitHub spells it, once surrounding ASCII space and one
    /// trailing `.git` are dropped; `None` for anything else. The owner starts
    /// with a letter or digit, so neither part can read as a flag.
    pub fn parse(text: &str) -> Option<RepoSlug> {
        let text = text.trim_ascii();
        let text = text.strip_suffix(".git").unwrap_or(text);
        let (owner, name) = text.split_once('/')?;
        let spelled = |part: &str| {
            part.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        };
        (owner.starts_with(|c: char| c.is_ascii_alphanumeric())
            && !name.is_empty()
            && !name.starts_with('-')
            && !matches!(name, "." | "..")
            && spelled(owner)
            && spelled(name))
        .then(|| RepoSlug {
            owner: owner.to_owned(),
            name: name.to_owned(),
        })
    }

    /// The user or organization.
    pub fn owner(&self) -> &str {
        &self.owner
    }

    /// The repository's name.
    pub fn name(&self) -> &str {
        &self.name
    }
}

impl fmt::Display for RepoSlug {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}", self.owner, self.name)
    }
}

/// The repository and host a call talks to.
///
/// A call about a repository needs `repo`, and is refused without one.
/// Otherwise gh would take the repository from the clone, while some commands,
/// `gh api` among them, would still go to gh's default host and not the
/// clone's. With no `hostname`, gh asks `GH_HOST`, else its default host.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct Target {
    /// The repository.
    pub repo: Option<RepoSlug>,
    /// A GitHub host, such as `github.acme.com`. A call with one that is not
    /// a bare host is refused. An empty one means none, so a value read from
    /// config can be passed as it is.
    pub hostname: Option<String>,
}

impl Target {
    /// The target for `repo` on gh's default host.
    pub fn repo(repo: RepoSlug) -> Target {
        Target {
            repo: Some(repo),
            hostname: None,
        }
    }

    /// This target on `hostname`.
    #[must_use]
    pub fn with_hostname(mut self, hostname: impl Into<String>) -> Target {
        self.hostname = Some(hostname.into());
        self
    }

    /// The host named, if any: an empty `hostname` names none.
    pub(crate) fn host(&self) -> Option<&str> {
        self.hostname.as_deref().filter(|host| !host.is_empty())
    }

    /// Why `hostname` cannot be given to gh, if it cannot.
    pub(crate) fn problem(&self) -> Option<String> {
        let host = self.host()?;
        let (name, port) = match host.split_once(':') {
            Some((name, port)) => (name, Some(port)),
            None => (host, None),
        };
        let ends = |c: char| c.is_ascii_alphanumeric();
        let bare = name.starts_with(ends)
            && name.ends_with(ends)
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
            && port.is_none_or(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
        (!bare).then(|| format!("hostname must be a bare host, got '{host}'"))
    }

    /// `[host/]owner/name`, the form `--repo` takes.
    pub(crate) fn qualified(&self) -> Option<String> {
        let repo = self.repo.as_ref()?;
        Some(match self.host() {
            Some(host) => format!("{host}/{repo}"),
            None => repo.to_string(),
        })
    }

    /// `endpoint` with `{owner}` and `{repo}` filled from the repository.
    pub(crate) fn fill(&self, endpoint: &str) -> String {
        match &self.repo {
            Some(repo) => endpoint
                .replace("{owner}", &repo.owner)
                .replace("{repo}", &repo.name),
            None => endpoint.to_owned(),
        }
    }
}

/// The first placeholder in `endpoint` that gh fills from the clone, if any:
/// `{owner}`, `{repo}` or `{branch}`, or the older `:owner`, `:repo` or
/// `:branch` where no letter, digit or `_` follows.
pub(crate) fn gh_placeholder(endpoint: &str) -> Option<&str> {
    endpoint.match_indices(['{', ':']).find_map(|(at, opener)| {
        let braced = opener == "{";
        ["owner", "repo", "branch"].into_iter().find_map(|name| {
            let after = endpoint[at + 1..].strip_prefix(name)?;
            let ends = if braced {
                after.starts_with('}')
            } else {
                !after.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            };
            ends.then(|| &endpoint[at..at + 1 + name.len() + usize::from(braced)])
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slug(owner: &str, name: &str) -> Option<RepoSlug> {
        Some(RepoSlug {
            owner: owner.to_owned(),
            name: name.to_owned(),
        })
    }

    #[test]
    fn a_slug_is_trimmed_and_loses_one_dot_git() {
        assert_eq!(RepoSlug::parse(" o/r "), slug("o", "r"));
        assert_eq!(RepoSlug::parse("o/r\n"), slug("o", "r"));
        assert_eq!(RepoSlug::parse("o/r.git"), slug("o", "r"));
        assert_eq!(RepoSlug::parse("o/r.git.git"), slug("o", "r.git"));
        assert_eq!(RepoSlug::parse("my_org/.github"), slug("my_org", ".github"));
        for bad in [
            "o/.git", "o/r/x", "/r", "o/", "o", "-o/r", "o/-r", "o /r", "o/r?x", "o/.", "o/..",
            "o/...git",
        ] {
            assert_eq!(RepoSlug::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn gh_placeholders_are_found_as_gh_finds_them() {
        for (endpoint, found) in [
            ("repos/o/r/branches/{branch}", Some("{branch}")),
            ("repos/{owner}/r", Some("{owner}")),
            ("repos/:owner/:repo", Some(":owner")),
            ("repos/o/r/branches/:branch", Some(":branch")),
            ("repos/o/r/compare/main...alice:branch-x", Some(":branch")),
            ("repos/o/r/compare/main...alice:branches", None),
            ("repos/o/r/compare/main...alice:repo_x", None),
            ("repos/o/r/{branches}", None),
            ("repos/o/r/{sha}", None),
            ("repos/o/r", None),
        ] {
            assert_eq!(gh_placeholder(endpoint), found, "{endpoint}");
        }
    }

    #[test]
    fn only_a_bare_host_passes() {
        let at = |host: &str| Target {
            repo: None,
            hostname: Some(host.to_owned()),
        };
        for good in ["github.com", "ghe.acme.com", "localhost:8080", ""] {
            assert_eq!(at(good).problem(), None, "{good}");
        }
        for bad in [" ", "-x", "https://x", "a/b", "x:", "x:y", "a b"] {
            assert!(at(bad).problem().is_some(), "{bad}");
        }
    }
}
