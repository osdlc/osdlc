//! Harness version spellings and how they order.

use std::cmp::Ordering;
use std::fmt;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

/// How a harness spells its versions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Versioning {
    /// Semantic Versioning 2.0.0, compared by precedence.
    Semver,
    /// A calendar date, `YYYY-MM-DD`, compared as text.
    Date,
    /// No known scheme: a lookup accepts any version, and it fits every value.
    Unknown,
}

impl Versioning {
    /// The spelling the file uses: `semver`, `date` or `unknown`.
    pub fn as_str(self) -> &'static str {
        match self {
            Versioning::Semver => "semver",
            Versioning::Date => "date",
            Versioning::Unknown => "unknown",
        }
    }
}

impl fmt::Display for Versioning {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

fn semver_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        // Semantic Versioning 2.0.0: no leading zeros in numbers, no empty identifiers.
        let id = r"(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)";
        let num = r"(?:0|[1-9][0-9]*)";
        Regex::new(&format!(
            r"^{num}\.{num}\.{num}(?:-{id}(?:\.{id})*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
        ))
        .expect("the semver pattern compiles")
    })
}

fn is_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// Whether `v` is a real calendar date, spelled `YYYY-MM-DD`.
///
/// As in the TypeScript package, which checks the date with `Date.UTC`, a year
/// below 100 is not one: `Date.UTC` reads it as 1900 plus the year.
pub fn is_calendar_date(v: &str) -> bool {
    let b = v.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let (y, m, d) = (&v[0..4], &v[5..7], &v[8..10]);
    if !(is_digits(y) && is_digits(m) && is_digits(d)) {
        return false;
    }
    let (y, m, d): (u32, u32, u32) = (
        y.parse().unwrap_or(0),
        m.parse().unwrap_or(0),
        d.parse().unwrap_or(0),
    );
    if y < 100 || !(1..=12).contains(&m) || d == 0 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days = match m {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    d <= days
}

/// Whether `v` is spelled the way `versioning` says. False for `Unknown`, which
/// names no spelling.
pub fn valid_version(v: &str, versioning: Versioning) -> bool {
    match versioning {
        Versioning::Semver => semver_re().is_match(v),
        Versioning::Date => is_calendar_date(v),
        Versioning::Unknown => false,
    }
}

/// Compare two digit strings by value without losing precision. A string that
/// is not all digits counts as `0`.
fn compare_digits(a: &str, b: &str) -> Ordering {
    let strip = |s: &str| -> String {
        if !is_digits(s) {
            return "0".into();
        }
        let t = s.trim_start_matches('0');
        if t.is_empty() { "0".into() } else { t.into() }
    };
    let (x, y) = (strip(a), strip(b));
    x.len().cmp(&y.len()).then_with(|| x.cmp(&y))
}

/// Semver 2.0.0 precedence, build metadata ignored. Numbers of any size compare exactly.
pub fn compare_semver(a: &str, b: &str) -> Ordering {
    fn split(v: &str) -> (Vec<&str>, Vec<&str>) {
        let v = v.split('+').next().unwrap_or("");
        match v.split_once('-') {
            Some((core, pre)) => (core.split('.').collect(), pre.split('.').collect()),
            None => (v.split('.').collect(), Vec::new()),
        }
    }
    let (ca, pa) = split(a);
    let (cb, pb) = split(b);
    for i in 0..3 {
        let d = compare_digits(
            ca.get(i).copied().unwrap_or("0"),
            cb.get(i).copied().unwrap_or("0"),
        );
        if d != Ordering::Equal {
            return d;
        }
    }
    if pa.is_empty() || pb.is_empty() {
        // A release outranks its prereleases.
        return pb.len().cmp(&pa.len());
    }
    for i in 0..pa.len().max(pb.len()) {
        let (Some(x), Some(y)) = (pa.get(i), pb.get(i)) else {
            return pa.len().cmp(&pb.len());
        };
        if x == y {
            continue;
        }
        return match (is_digits(x), is_digits(y)) {
            (true, true) => compare_digits(x, y),
            (true, false) => Ordering::Less,
            (false, true) => Ordering::Greater,
            (false, false) => x.cmp(y),
        };
    }
    Ordering::Equal
}

/// Order two versions of one harness. Dates, and versions with no known
/// scheme, compare as text.
pub fn compare_versions(a: &str, b: &str, versioning: Versioning) -> Ordering {
    match versioning {
        Versioning::Semver => compare_semver(a, b),
        _ => a.cmp(b),
    }
}

/// Whether `version` lies in `[since, until)`; `None` is no limit.
pub fn in_range(
    version: &str,
    since: Option<&str>,
    until: Option<&str>,
    versioning: Versioning,
) -> bool {
    if since.is_some_and(|s| compare_versions(version, s, versioning) == Ordering::Less) {
        return false;
    }
    if until.is_some_and(|u| compare_versions(version, u, versioning) != Ordering::Less) {
        return false;
    }
    true
}
