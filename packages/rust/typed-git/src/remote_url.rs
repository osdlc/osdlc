//! Host-agnostic reading of a git remote URL into its coordinate.
//!
//! [`parse_git_url`](crate::parse_git_url) knows only a fixed list of hosts
//! and answers `None` for a self-hosted Forgejo or Gitea. A remote read from
//! a checkout's own config is always a clone URL (scp-style or `scheme://`),
//! so [`parse_remote_url`] parses that shape for any host.

use std::sync::LazyLock;

use regex::Regex;

/// A remote clone URL split into where it lives and what it names.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RemoteCoordinate {
    /// The owner: the second to last path segment.
    pub owner: String,
    /// The repository: the last path segment, without `.git`.
    pub repo: String,
    /// The host, as written.
    pub host: String,
    /// The port of an `http(s)://` remote, or `None`. scp-style has none, and
    /// an `ssh://` port is not carried. A port too large for `u32` is `None`.
    pub port: Option<u32>,
}

// JavaScript's `.`: anything but a line terminator.
pub(crate) const ANY: &str = r"[^\n\r\x{2028}\x{2029}]";

static SCP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"^(?:([^@/:\\]+)@)?([^@/:\\]+):({ANY}+)$"))
        .expect("the scp pattern compiles")
});
static URI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^[a-z][a-z0-9+.-]*://(?:[^/]*@)?([^@/:]+)(?::([0-9]+))?/({ANY}+)$"
    ))
    .expect("the uri pattern compiles")
});

/// The host and path of git's scp-like form, `[user@]host:path`, or `None`.
/// git reads a remote as that form when a colon comes before any slash and
/// no `://` follows it. With no user, a single letter before the colon is a
/// Windows drive (`C:/x`, `C:\x`), not a host: git reads it so on Windows
/// only, and this reads it so on every platform, so a remote means the same
/// wherever it is read.
pub(crate) fn scp_parts(url: &str) -> Option<(&str, &str)> {
    if url.contains("://") {
        return None;
    }
    let m = SCP.captures(url)?;
    let host = m.get(2)?.as_str();
    let path = m.get(3)?.as_str();
    if m.get(1).is_none() && host.len() == 1 && host.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    Some((host, path))
}

/// Whether `text` starts with `prefix`, in any ASCII letter case.
pub(crate) fn starts_with_ci(text: &str, prefix: &str) -> bool {
    text.get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

/// Reads `[user@]host:owner/repo.git` (scp-style) and
/// `scheme://[user@]host[:port]/owner/repo[.git]`. The last two path
/// segments are the owner and repo, so a nested group (`group/sub/repo`)
/// answers owner `sub`. `None` for anything else: a local path, a Windows
/// drive path such as `C:/x` on any platform, a `file://` URL, a single path
/// segment.
///
/// In the `scheme://` form the host starts after the last `@` before the
/// path, so an unescaped `@` in a user or password puts no part of it in
/// `host`. An unescaped `/` ends the user part, as in any URL. A URL with
/// nothing between that `@` and the path names no host, and is `None`.
///
/// ```
/// use typed_git::parse_remote_url;
///
/// let r = parse_remote_url("https://forge.example.com:3000/team/app.git").unwrap();
/// assert_eq!((r.host.as_str(), r.owner.as_str(), r.repo.as_str(), r.port), ("forge.example.com", "team", "app", Some(3000)));
/// assert_eq!(parse_remote_url("/srv/git/repo.git"), None);
/// ```
pub fn parse_remote_url(url: &str) -> Option<RemoteCoordinate> {
    let trimmed = url.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    // `file://localhost/srv/git/a/b.git` is a local path, not a forge
    // coordinate.
    if starts_with_ci(trimmed, "file:") {
        return None;
    }
    let scp = scp_parts(trimmed);
    let uri = URI.captures(trimmed);
    let (host, port, rest) = match (scp, &uri) {
        (Some((host, path)), _) => (host, None, path),
        (None, Some(m)) => {
            let host = m.get(1)?.as_str();
            // `scp` has no port syntax: its `:` separates host and path.
            let port = if starts_with_ci(trimmed, "http:") || starts_with_ci(trimmed, "https:") {
                m.get(2).and_then(|p| p.as_str().parse().ok())
            } else {
                None
            };
            (host, port, m.get(3)?.as_str())
        }
        (None, None) => return None,
    };
    // Trim the slashes first, so `repo.git/` loses its `.git` too.
    let path = rest.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    let [.., owner, repo] = parts[..] else {
        return None;
    };
    Some(RemoteCoordinate {
        owner: owner.to_string(),
        repo: repo.to_string(),
        host: host.to_string(),
        port,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn coordinate(url: &str) -> Option<(String, String, String, Option<u32>)> {
        parse_remote_url(url).map(|r| (r.host, r.owner, r.repo, r.port))
    }

    fn c(
        host: &str,
        owner: &str,
        repo: &str,
        port: Option<u32>,
    ) -> Option<(String, String, String, Option<u32>)> {
        Some((host.into(), owner.into(), repo.into(), port))
    }

    #[test]
    fn reads_scp_and_scheme_urls_for_any_host() {
        assert_eq!(
            coordinate("git@github.com:acme/widgets.git"),
            c("github.com", "acme", "widgets", None)
        );
        assert_eq!(
            coordinate("https://forge.example.com:3000/team/app.git"),
            c("forge.example.com", "team", "app", Some(3000))
        );
        assert_eq!(
            coordinate("ssh://git@forge.example.com:2222/team/app"),
            c("forge.example.com", "team", "app", None)
        );
        assert_eq!(
            coordinate("https://user:pw@host/a/b/"),
            c("host", "a", "b", None)
        );
        assert_eq!(
            coordinate("https://gitlab.com/g/sub/repo.git"),
            c("gitlab.com", "sub", "repo", None)
        );
        assert_eq!(
            coordinate("https://github.com/acme/widgets.git/"),
            c("github.com", "acme", "widgets", None)
        );
        assert_eq!(
            coordinate("git@github.com:acme/widgets.git/"),
            c("github.com", "acme", "widgets", None)
        );
        assert_eq!(
            coordinate("github.com:acme/widgets.git"),
            c("github.com", "acme", "widgets", None)
        );
        assert_eq!(
            coordinate("github-work:acme/widgets.git"),
            c("github-work", "acme", "widgets", None)
        );
        assert_eq!(
            coordinate("git@c:acme/widgets.git"),
            c("c", "acme", "widgets", None)
        );
        assert_eq!(coordinate("HTTP://h:80/a/b"), c("h", "a", "b", Some(80)));
        assert_eq!(coordinate("httpx://h:80/a/b"), c("h", "a", "b", None));
    }

    #[test]
    fn the_host_starts_after_the_last_at() {
        let host = "git.example.com";
        // Made-up secrets.
        for user in [
            "user:made@up",
            "made@up",
            "user:made@up@",
            "user:m@d@e:up",
            "",
        ] {
            assert_eq!(
                coordinate(&format!("https://{user}@{host}/a/b.git")),
                c(host, "a", "b", None)
            );
            assert_eq!(
                coordinate(&format!("https://{user}@{host}:8443/a/b.git")),
                c(host, "a", "b", Some(8443))
            );
            assert_eq!(
                coordinate(&format!("ssh://{user}@{host}:22/a/b.git")),
                c(host, "a", "b", None)
            );
        }
        // With no host there is none to report.
        assert_eq!(coordinate("https://user:made@up@/a/b.git"), None);
        assert_eq!(coordinate("https://user:made@up@:8443/a/b.git"), None);
        // An `@` in the path belongs to the path.
        assert_eq!(
            coordinate("https://git.example.com/a@x/b@y.git"),
            c(host, "a@x", "b@y", None)
        );
    }

    #[test]
    fn refuses_local_paths_drives_and_single_segments() {
        for url in [
            "C:/src/acme/widgets.git",
            "C:\\src\\acme\\widgets.git",
            "c:acme/widgets.git",
            "/srv/git/repo.git",
            "file://localhost/srv/git/a/b.git",
            "file:///srv/git/a/b.git",
            "https://host/only",
            "",
        ] {
            assert_eq!(coordinate(url), None, "{url}");
        }
    }
}
