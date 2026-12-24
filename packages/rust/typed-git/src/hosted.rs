//! A port of the part of npm's `hosted-git-info` (10.x) that the TypeScript
//! twin's `parseGitUrl` uses: `fromUrl` for its five known hosts, reading
//! the input with the WHATWG URL parser as `new URL` does. Quirks are kept,
//! so both twins read a remote the same way.

use url::Url;

/// A known host's reading of a URL.
pub(crate) struct Hosted {
    pub(crate) kind: &'static str,
    pub(crate) domain: &'static str,
    pub(crate) user: Option<String>,
    pub(crate) project: String,
    /// Empty when the input named none.
    pub(crate) committish: String,
}

struct Host {
    name: &'static str,
    domain: &'static str,
    protocols: &'static [&'static str],
    extract: fn(&Url) -> Option<Segments>,
}

struct Segments {
    user: Option<String>,
    project: String,
    committish: String,
}

const HOSTS: [Host; 5] = [
    Host {
        name: "github",
        domain: "github.com",
        protocols: &["git:", "http:", "git+ssh:", "git+https:", "ssh:", "https:"],
        extract: extract_github,
    },
    Host {
        name: "bitbucket",
        domain: "bitbucket.org",
        protocols: &["git+ssh:", "git+https:", "ssh:", "https:"],
        extract: extract_bitbucket,
    },
    Host {
        name: "gitlab",
        domain: "gitlab.com",
        protocols: &["git+ssh:", "git+https:", "ssh:", "https:"],
        extract: extract_gitlab,
    },
    Host {
        name: "gist",
        domain: "gist.github.com",
        protocols: &["git:", "git+ssh:", "git+https:", "ssh:", "https:"],
        extract: extract_gist,
    },
    Host {
        name: "sourcehut",
        domain: "git.sr.ht",
        protocols: &["git+ssh:", "https:"],
        extract: extract_sourcehut,
    },
];

/// The protocols `hosted-git-info` knows, each host's shortcut included.
fn is_protocol(proto: &str) -> bool {
    matches!(
        proto,
        "git+ssh:" | "ssh:" | "git+https:" | "git:" | "http:" | "https:" | "git+http:"
    ) || HOSTS
        .iter()
        .any(|h| proto.strip_suffix(':') == Some(h.name))
}

/// JavaScript's `/\s/`.
fn js_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// GitHub shorthand such as `npm/cli`: see `isGitHubShorthand`.
fn is_github_shorthand(arg: &str) -> bool {
    let first_hash = arg.find('#');
    let first_slash = arg.find('/');
    let second_slash = first_slash.and_then(|i| arg[i + 1..].find('/').map(|j| i + 1 + j));
    let first_colon = arg.find(':');
    let first_space = arg.find(js_space);
    let first_at = arg.find('@');
    let only_after_hash = |at: Option<usize>| match (at, first_hash) {
        (None, _) => true,
        (Some(i), Some(hash)) => i > hash,
        (Some(_), None) => false,
    };
    let does_not_end_with_slash = match first_hash {
        Some(hash) => !arg[..hash].ends_with('/'),
        None => !arg.ends_with('/'),
    };
    only_after_hash(first_space)
        && first_slash.is_some_and(|i| i > 0)
        && does_not_end_with_slash
        && !arg.starts_with('.')
        && only_after_hash(first_at)
        && only_after_hash(first_colon)
        && only_after_hash(second_slash)
}

/// The last index of `c` before the first `before` (or in all of `s`).
fn last_index_before(s: &str, c: char, before: char) -> Option<usize> {
    let end = s.find(before).unwrap_or(s.len());
    s[..end].rfind(c)
}

/// `git:github.com:user/repo` and the like with `//` after the first `:`;
/// see `correctProtocol`.
fn correct_protocol(arg: &str) -> String {
    let first_colon = arg.find(':');
    let proto = first_colon.map_or("", |i| &arg[..=i]);
    if is_protocol(proto) {
        return arg.to_string();
    }
    if let Some(i) = first_colon
        && arg[i..].starts_with("://")
    {
        return arg.to_string();
    }
    if let Some(at) = arg.find('@') {
        // `<foo>:<bar>@<baz>` is git+ssh; `git@github.com:npm/x.git` stays.
        return if first_colon.is_none_or(|colon| at > colon) {
            format!("git+ssh://{arg}")
        } else {
            arg.to_string()
        };
    }
    match first_colon {
        Some(i) => format!("{}//{}", &arg[..=i], &arg[i + 1..]),
        None => format!("//{arg}"),
    }
}

/// An scp-style URL rewritten so the URL parser reads it; see `correctUrl`.
fn correct_url(giturl: &str) -> String {
    let mut giturl = giturl.to_string();
    let first_at = last_index_before(&giturl, '@', '#');
    let last_colon = last_index_before(&giturl, ':', '#');
    if let Some(colon) = last_colon
        && first_at.is_none_or(|at| colon > at)
    {
        giturl.replace_range(colon..=colon, "/");
    }
    if last_index_before(&giturl, ':', '#').is_none() && !giturl.contains("//") {
        giturl = format!("git+ssh://{giturl}");
    }
    giturl
}

fn parse_url(giturl: &str) -> Option<Url> {
    let with_protocol = correct_protocol(giturl);
    Url::parse(&with_protocol)
        .ok()
        .or_else(|| Url::parse(&correct_url(&with_protocol)).ok())
}

/// JavaScript's `decodeURIComponent`, `None` where it throws `URIError`.
fn decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            // Two hex digits: `from_str_radix` alone would take `+1`.
            let hex = text
                .get(i + 1..i + 3)
                .filter(|hex| hex.bytes().all(|b| b.is_ascii_hexdigit()))?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// `url.hash.slice(1)`: the fragment, empty when there is none.
fn hash(url: &Url) -> String {
    url.fragment().unwrap_or("").to_string()
}

/// `pathname.split('/', n)`, the first element (before the leading `/`)
/// dropped.
fn segments(url: &Url, n: usize) -> Vec<&str> {
    url.path().split('/').take(n).skip(1).collect()
}

fn strip_git(project: &str) -> &str {
    project.strip_suffix(".git").unwrap_or(project)
}

fn extract_github(url: &Url) -> Option<Segments> {
    let s = segments(url, 5);
    let (user, project, kind) = (s.first(), s.get(1), s.get(2));
    if kind.is_some_and(|k| !k.is_empty() && *k != "tree") {
        return None;
    }
    let committish = if kind.is_none_or(|k| k.is_empty()) {
        hash(url)
    } else {
        // A `/tree` with nothing after it: the original decodes `undefined`.
        s.get(3)
            .map_or_else(|| "undefined".to_string(), |c| c.to_string())
    };
    let project = strip_git(project.copied().unwrap_or(""));
    let user = user.copied().unwrap_or("");
    if user.is_empty() || project.is_empty() {
        return None;
    }
    Some(Segments {
        user: Some(user.to_string()),
        project: project.to_string(),
        committish,
    })
}

fn extract_bitbucket(url: &Url) -> Option<Segments> {
    let s = segments(url, 4);
    if s.get(2) == Some(&"get") {
        return None;
    }
    let user = s.first().copied().unwrap_or("");
    let project = strip_git(s.get(1).copied().unwrap_or(""));
    if user.is_empty() || project.is_empty() {
        return None;
    }
    Some(Segments {
        user: Some(user.to_string()),
        project: project.to_string(),
        committish: hash(url),
    })
}

fn extract_gitlab(url: &Url) -> Option<Segments> {
    let path = url.path().get(1..).unwrap_or("");
    if path.contains("/-/") || path.contains("/archive.tar.gz") {
        return None;
    }
    let mut parts: Vec<&str> = path.split('/').collect();
    let project = strip_git(parts.pop().unwrap_or(""));
    let user = parts.join("/");
    if user.is_empty() || project.is_empty() {
        return None;
    }
    Some(Segments {
        user: Some(user),
        project: project.to_string(),
        committish: hash(url),
    })
}

fn extract_gist(url: &Url) -> Option<Segments> {
    let s = segments(url, 4);
    if s.get(2) == Some(&"raw") {
        return None;
    }
    let mut user = s.first().copied().filter(|u| !u.is_empty());
    let project = match s.get(1).copied().filter(|p| !p.is_empty()) {
        Some(project) => project,
        None => user.take()?,
    };
    Some(Segments {
        user: user.map(str::to_string),
        project: strip_git(project).to_string(),
        committish: hash(url),
    })
}

fn extract_sourcehut(url: &Url) -> Option<Segments> {
    let s = segments(url, 4);
    if s.get(2) == Some(&"archive") {
        return None;
    }
    let user = s.first().copied().unwrap_or("");
    let project = strip_git(s.get(1).copied().unwrap_or(""));
    if user.is_empty() || project.is_empty() {
        return None;
    }
    Some(Segments {
        user: Some(user.to_string()),
        project: project.to_string(),
        committish: hash(url),
    })
}

/// `hostedGitInfo.fromUrl(giturl)`, or `None` where it is `undefined`.
pub(crate) fn from_url(giturl: &str) -> Option<Hosted> {
    if giturl.is_empty() {
        return None;
    }
    let corrected = if is_github_shorthand(giturl) {
        format!("github:{giturl}")
    } else {
        giturl.to_string()
    };
    let parsed = parse_url(&corrected)?;
    let protocol = format!("{}:", parsed.scheme());
    let hostname = parsed.host_str().unwrap_or("");
    let hostname = hostname.strip_prefix("www.").unwrap_or(hostname);
    let shortcut = HOSTS
        .iter()
        .find(|h| protocol.strip_suffix(':') == Some(h.name));
    let host = shortcut.or_else(|| HOSTS.iter().find(|h| h.domain == hostname))?;

    if shortcut.is_some() {
        let path = parsed.path();
        let mut path = path.strip_prefix('/').unwrap_or(path);
        // Auth is ignored for shortcuts, so it is cut out.
        if let Some(at) = path.find('@') {
            path = &path[at + 1..];
        }
        let (user, project) = match path.rfind('/') {
            Some(slash) => (
                Some(decode(&path[..slash])?).filter(|u| !u.is_empty()),
                decode(&path[slash + 1..])?,
            ),
            None => (None, decode(path)?),
        };
        let fragment = hash(&parsed);
        let committish = if fragment.is_empty() {
            String::new()
        } else {
            decode(&fragment)?
        };
        return Some(Hosted {
            kind: host.name,
            domain: host.domain,
            user,
            project: strip_git(&project).to_string(),
            committish,
        });
    }

    if !host.protocols.contains(&protocol.as_str()) {
        return None;
    }
    let segments = (host.extract)(&parsed)?;
    Some(Hosted {
        kind: host.name,
        domain: host.domain,
        user: match segments.user {
            Some(user) => Some(decode(&user)?),
            None => None,
        },
        project: decode(&segments.project)?,
        committish: decode(&segments.committish)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(url: &str) -> Option<(&'static str, Option<String>, String, String)> {
        from_url(url).map(|h| (h.kind, h.user, h.project, h.committish))
    }

    fn h(
        kind: &'static str,
        user: Option<&str>,
        project: &str,
        committish: &str,
    ) -> Option<(&'static str, Option<String>, String, String)> {
        Some((
            kind,
            user.map(str::to_string),
            project.into(),
            committish.into(),
        ))
    }

    // Expected values from hosted-git-info 10.1.1.
    #[test]
    fn matches_hosted_git_info() {
        let cases = [
            (
                "https://github.com/acme/widgets/tree",
                h("github", Some("acme"), "widgets", "undefined"),
            ),
            (
                "https://github.com/acme/widgets/tree/",
                h("github", Some("acme"), "widgets", ""),
            ),
            ("git@github.com:acme/wid%zz.git", None),
            ("github:acme/wid%+1", None),
            ("github:acme/wid%E0", None),
            (
                "https://github.com/acme/widgets#",
                h("github", Some("acme"), "widgets", ""),
            ),
            ("github:/acme/w", h("github", Some("acme"), "w", "")),
            ("github:@x/acme/w", h("github", Some("x/acme"), "w", "")),
            ("gist:a/b/raw", h("gist", Some("a/b"), "raw", "")),
            ("https://gitlab.com/g/r/archive.tar.gz", None),
            ("https://GITLAB.com/a/b", h("gitlab", Some("a"), "b", "")),
            ("git+ssh://git@GitLab.com/a/b", None),
            ("ssh://git@Gitlab.COM/a/b", None),
            ("https://gitlab.com/a", None),
            ("https://bitbucket.org/a/b/get", None),
            ("https://gist.github.com/u/abc/raw", None),
            (
                "https://gist.github.com/u/abc",
                h("gist", Some("u"), "abc", ""),
            ),
            ("https://www.github.com.evil/a/b", None),
            ("git://gitlab.com/a/b", None),
            ("git+http://github.com/a/b", None),
            ("acme/widgets#", h("github", Some("acme"), "widgets", "")),
            ("#a/b", h("github", None, "", "a/b")),
            ("a/b c", None),
            ("a/b#c d", h("github", Some("a"), "b", "c d")),
            (
                "user@github.com/acme/widgets",
                h("github", Some("acme"), "widgets", ""),
            ),
            ("https://github.com/a/b/c/d/e#x", None),
            ("GitHub:acme/w", h("github", None, "w", "")),
        ];
        for (url, want) in cases {
            assert_eq!(read(url), want, "{url}");
        }
    }
}
