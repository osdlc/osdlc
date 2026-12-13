//! The git version: `git --version` parsed, and probed at most once per
//! runner and `PATH`.
//!
//! Only a verb that declares a feature (see [`crate::features`]) asks for it,
//! so a client that never runs such a verb never spawns `git --version`. The
//! answer is cached in the client's runner binding: a [`Git`](crate::Git) and
//! every client made from it with [`at`](crate::Git::at),
//! [`with_call`](crate::Git::with_call) or `clone` share one cache, until
//! [`with_runner`](crate::Git::with_runner) gives a client a runner of its
//! own. The cache key within it is the effective `PATH`, because the default
//! runner runs whichever git that `PATH` finds. A failed probe is not cached.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::fmt;
use std::str::FromStr;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use regex::Regex;

use crate::verb::{GitVerb, Unreadable};

/// A git release: the three leading numbers of a version, which compare as
/// versions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct GitRelease {
    /// The major number: the 2 of 2.34.1.
    pub major: u32,
    /// The minor number: the 34 of 2.34.1.
    pub minor: u32,
    /// The patch number: the 1 of 2.34.1; 0 when git printed none.
    pub patch: u32,
}

impl GitRelease {
    /// The release `major.minor.patch`.
    pub const fn new(major: u32, minor: u32, patch: u32) -> Self {
        Self {
            major,
            minor,
            patch,
        }
    }
}

/// `2.34.1`: the numbers only.
impl fmt::Display for GitRelease {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)
    }
}

/// A git version, read from `git --version`.
///
/// [`release`](Self::release) holds the leading numbers, so versions compare
/// as releases. Everything after them is in [`text`](Self::text) only. A
/// release candidate (`2.47.0.rc1`) reads as the release it leads to
/// (2.47.0). A vendor build (`2.39.3 (Apple Git-146)`, `2.45.1.windows.1`)
/// reads as the git release it is built from.
///
/// It parses from a pinned version string with [`FromStr`]: either
/// `"2.55.0"` or a whole `"git version 2.39.3 (Apple Git-146)"` line.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct GitVersion {
    /// The release numbers.
    pub release: GitRelease,
    /// What git printed after `git version `, trimmed: `2.39.3 (Apple Git-146)`.
    pub text: String,
}

impl GitVersion {
    /// The major number.
    pub fn major(&self) -> u32 {
        self.release.major
    }

    /// The minor number.
    pub fn minor(&self) -> u32 {
        self.release.minor
    }

    /// The patch number.
    pub fn patch(&self) -> u32 {
        self.release.patch
    }
}

impl PartialOrd for GitVersion {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// By release, then by text, so two builds of one release still order.
impl Ord for GitVersion {
    fn cmp(&self, other: &Self) -> Ordering {
        self.release
            .cmp(&other.release)
            .then_with(|| self.text.cmp(&other.text))
    }
}

static VERSION_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^git version ([0-9]+)\.([0-9]+)(?:\.([0-9]+))?\S*(?:\s.*)?$")
        .expect("the version pattern compiles")
});

/// The version in one `git --version` output, or `None` when it is not one.
/// Only the first line is read, so trailing build details do not matter. A
/// number too large for `u32` is not a version.
pub fn parse_git_version(output: &str) -> Option<GitVersion> {
    let line = output.trim().split('\n').next().unwrap_or("");
    let line = line.strip_suffix('\r').unwrap_or(line).trim();
    let m = VERSION_LINE.captures(line)?;
    let number = |i: usize| m.get(i).map(|n| n.as_str().parse::<u32>());
    let major = number(1)?.ok()?;
    let minor = number(2)?.ok()?;
    let patch = match number(3) {
        Some(n) => n.ok()?,
        None => 0,
    };
    Some(GitVersion {
        release: GitRelease::new(major, minor, patch),
        text: line["git version ".len()..].to_string(),
    })
}

/// A pinned version string that is not a git version.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("a git version such as '2.55.0' was expected; got '{0}'")]
pub struct ParseGitVersionError(String);

impl FromStr for GitVersion {
    type Err = ParseGitVersionError;

    /// `"2.55.0"`, or `git --version`'s whole line.
    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let text = value.trim();
        let line = if text.starts_with("git version ") {
            text.to_string()
        } else {
            format!("git version {text}")
        };
        parse_git_version(&line).ok_or_else(|| ParseGitVersionError(value.to_string()))
    }
}

/// The time limit on the `git --version` probe itself: the call's own
/// timeout when that is shorter.
pub(crate) const PROBE_TIMEOUT: Duration = Duration::from_secs(15);

/// `git --version`, parsed. Output that is not a version line is a failure,
/// not a guess. It runs in the C locale: `git version` is not translated
/// today, and this keeps it so.
pub(crate) fn version_verb() -> GitVerb<GitVersion> {
    GitVerb::new(["--version"], &[], |r| {
        let stdout = r.stdout_lossy();
        parse_git_version(&stdout).ok_or_else(|| {
            // Exit 0 with no version line has no git error to show, so say
            // what was wrong in the failure's own words.
            let first = stdout.trim().lines().next().unwrap_or("");
            let said = if first.is_empty() {
                "nothing".to_string()
            } else {
                format!("{first:?}")
            };
            Unreadable::saying(format!("git --version printed {said}, not a version"))
        })
    })
    .env("LC_ALL", "C")
}

/// The versions one runner binding has found, by effective `PATH`.
#[derive(Debug, Default)]
pub(crate) struct VersionCache(Mutex<HashMap<OsString, GitVersion>>);

impl VersionCache {
    pub(crate) fn get(&self, key: &OsString) -> Option<GitVersion> {
        self.lock().get(key).cloned()
    }

    pub(crate) fn remember(&self, key: OsString, version: GitVersion) {
        self.lock().insert(key, version);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<OsString, GitVersion>> {
        // A panic elsewhere while holding it leaves a map that is still whole.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// The cache key: the effective `PATH` (and `PATHEXT` on Windows), the call's
/// environment over the process's. A runner that looks git up on `PATH` runs
/// whichever git that `PATH` names.
pub(crate) fn path_key(env: &BTreeMap<OsString, Option<OsString>>) -> OsString {
    let mut key = effective(env, "PATH").unwrap_or_else(|| OsString::from("\0unset"));
    if cfg!(windows) {
        key.push("\0");
        key.push(effective(env, "PATHEXT").unwrap_or_default());
    }
    key
}

/// `name` as the child sees it: the call's entry when it has one (removed is
/// `None`), else the process's. Without case on Windows.
pub(crate) fn effective(
    env: &BTreeMap<OsString, Option<OsString>>,
    name: &str,
) -> Option<OsString> {
    let entry = env.iter().rev().find(|(key, _)| {
        if cfg!(windows) {
            key.to_string_lossy().eq_ignore_ascii_case(name)
        } else {
            key.as_os_str() == name
        }
    });
    match entry {
        Some((_, value)) => value.clone(),
        None => std::env::var_os(name),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(text: &str) -> Option<(u32, u32, u32, String)> {
        parse_git_version(text).map(|v| (v.major(), v.minor(), v.patch(), v.text))
    }

    #[test]
    fn parses_plain_vendor_and_candidate_versions() {
        assert_eq!(v("git version 2.43.0\n"), Some((2, 43, 0, "2.43.0".into())));
        assert_eq!(
            v("git version 2.39.3 (Apple Git-146)\n"),
            Some((2, 39, 3, "2.39.3 (Apple Git-146)".into()))
        );
        assert_eq!(
            v("git version 2.45.1.windows.1\r\n"),
            Some((2, 45, 1, "2.45.1.windows.1".into()))
        );
        assert_eq!(
            v("git version 2.47.0.rc1"),
            Some((2, 47, 0, "2.47.0.rc1".into()))
        );
        assert_eq!(v("git version 3.0"), Some((3, 0, 0, "3.0".into())));
        assert_eq!(
            v("  git version 2.34.1\nbuild details"),
            Some((2, 34, 1, "2.34.1".into()))
        );
    }

    #[test]
    fn refuses_what_is_not_a_version_line() {
        assert_eq!(v(""), None);
        assert_eq!(v("hub version 2.14"), None);
        assert_eq!(v("git version two"), None);
        assert_eq!(v("git version 2"), None);
        assert_eq!(v("git version 99999999999.1"), None);
    }

    #[test]
    fn a_pin_takes_a_bare_version_or_a_whole_line() {
        let pinned: GitVersion = "2.55.0".parse().unwrap();
        assert_eq!(pinned.release, GitRelease::new(2, 55, 0));
        let line: GitVersion = " git version 2.39.3 (Apple Git-146) ".parse().unwrap();
        assert_eq!(line.text, "2.39.3 (Apple Git-146)");
        let err = "latest".parse::<GitVersion>().unwrap_err();
        assert_eq!(
            err.to_string(),
            "a git version such as '2.55.0' was expected; got 'latest'"
        );
    }

    #[test]
    fn releases_compare_as_versions() {
        assert!(GitRelease::new(2, 9, 0) < GitRelease::new(2, 10, 0));
        assert!(GitRelease::new(2, 34, 1) > GitRelease::new(2, 34, 0));
        assert_eq!(GitRelease::new(2, 34, 1).to_string(), "2.34.1");
    }

    #[test]
    fn the_path_key_follows_the_calls_env_over_the_process() {
        let mut env = BTreeMap::new();
        env.insert(OsString::from("PATH"), Some(OsString::from("/opt/git/bin")));
        assert!(path_key(&env).to_string_lossy().starts_with("/opt/git/bin"));
        env.insert(OsString::from("PATH"), None);
        assert!(path_key(&env).to_string_lossy().starts_with("\0unset"));
    }
}
