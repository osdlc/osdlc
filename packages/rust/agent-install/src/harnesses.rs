//! What agent-install knows about each harness: the default version it pins,
//! the shape a version must have, and the checksums of the cursor builds it
//! trusts without being told.

use std::fmt;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

/// A coding-agent CLI that agent-install can install.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Harness {
    /// Anthropic's Claude Code, `claude`.
    Claude,
    /// OpenAI's Codex CLI, `codex`.
    Codex,
    /// Cursor's agent CLI, `agent` (also linked as `cursor-agent`).
    Cursor,
}

/// Every harness agent-install can install, in the order help lists them.
pub const HARNESSES: [Harness; 3] = [Harness::Claude, Harness::Codex, Harness::Cursor];

impl Harness {
    /// The harness named `name`, exactly (case-sensitive, untrimmed), or `None`.
    pub fn from_name(name: &str) -> Option<Self> {
        HARNESSES.into_iter().find(|h| h.as_str() == name)
    }

    /// The harness's name, as a command line and the JSON documents spell it.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Cursor => "cursor",
        }
    }

    /// The version installed when none is given. A release of this crate that
    /// moves one of these is a minor release, so pinning the crate pins them.
    pub const fn default_version(self) -> &'static str {
        match self {
            Self::Claude => "2.1.319",
            Self::Codex => "0.162.0",
            Self::Cursor => "2026.11.05-86047df",
        }
    }

    /// The regular expression a version of this harness must match, as its
    /// source text. A cursor build id is a date and a commit, as in
    /// `2026.11.05-86047df`.
    pub const fn version_pattern(self) -> &'static str {
        match self {
            Self::Claude | Self::Codex => SEMVER,
            Self::Cursor => CURSOR_BUILD,
        }
    }

    /// Whether `version` has the shape [`version_pattern`](Self::version_pattern)
    /// says. The whole string must match; nothing is trimmed.
    pub fn accepts_version(self, version: &str) -> bool {
        match self {
            Self::Claude | Self::Codex => SEMVER_RE.is_match(version),
            Self::Cursor => CURSOR_BUILD_RE.is_match(version),
        }
    }
}

impl fmt::Display for Harness {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Whether `name` is a harness agent-install can install.
pub fn is_harness(name: &str) -> bool {
    Harness::from_name(name).is_some()
}

const SEMVER: &str = r"^[0-9]+\.[0-9]+\.[0-9]+$";
const CURSOR_BUILD: &str = r"^[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9a-f]+$";

// The patterns are constants that compile, so the `expect`s cannot fire.
static SEMVER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(SEMVER).expect("the semver pattern compiles"));
static CURSOR_BUILD_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(CURSOR_BUILD).expect("the cursor build pattern compiles"));

/// An operating system agent-install runs on, as Node's `process.platform`
/// names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InstallPlatform {
    /// Linux, `linux`.
    Linux,
    /// macOS, `darwin`.
    Darwin,
}

impl InstallPlatform {
    /// The platform named `name` (`linux` or `darwin`, exactly), or `None`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "linux" => Some(Self::Linux),
            "darwin" => Some(Self::Darwin),
            _ => None,
        }
    }

    /// The platform's name, as cursor's download URLs spell it.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Linux => "linux",
            Self::Darwin => "darwin",
        }
    }
}

impl fmt::Display for InstallPlatform {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A CPU architecture agent-install runs on, as Node's `process.arch` names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InstallArch {
    /// 64-bit x86, `x64`.
    X64,
    /// 64-bit ARM, `arm64`.
    Arm64,
}

impl InstallArch {
    /// The architecture named `name`, taking the names Node, `uname -m` and
    /// Debian use (`x64`, `x86_64`, `amd64`; `arm64`, `aarch64`), or `None`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "x64" | "x86_64" | "amd64" => Some(Self::X64),
            "arm64" | "aarch64" => Some(Self::Arm64),
            _ => None,
        }
    }

    /// The architecture's name, as cursor's download URLs spell it.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::X64 => "x64",
            Self::Arm64 => "arm64",
        }
    }
}

impl fmt::Display for InstallArch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The built-in SHA-256 of one cursor build's tarball on one platform.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CursorChecksum {
    /// The cursor build, as in `2026.11.05-86047df`.
    pub version: &'static str,
    /// The operating system the tarball is for.
    pub platform: InstallPlatform,
    /// The CPU architecture the tarball is for.
    pub arch: InstallArch,
    /// The tarball's SHA-256, 64 lowercase hex characters.
    pub sha256: &'static str,
}

/// SHA-256 of the cursor tarball for each build and platform that has one
/// built in. Any other cursor build needs its checksum passed in.
pub const CURSOR_CHECKSUMS: &[CursorChecksum] = &[
    cursor(
        "2026.11.05-86047df",
        InstallPlatform::Linux,
        InstallArch::X64,
        "170b77786cbf4c93064d64fff12b71a178b968730561c64afc2e8e752535442e",
    ),
    cursor(
        "2026.11.05-86047df",
        InstallPlatform::Linux,
        InstallArch::Arm64,
        "131554bfdbf683d8ebfef83a2bb46ac4e5d060f198711040b07ed063c2471871",
    ),
    cursor(
        "2026.11.05-86047df",
        InstallPlatform::Darwin,
        InstallArch::X64,
        "75f345ce7638ff136e5cd09c45c3b2de4e73e5f590b50655e01e826c02bd7cfa",
    ),
    cursor(
        "2026.11.05-86047df",
        InstallPlatform::Darwin,
        InstallArch::Arm64,
        "67847e47e3ebd32b64c3fb4e6f36d475f1971b76e033b0ed6c9e01a3c1b440d7",
    ),
];

const fn cursor(
    version: &'static str,
    platform: InstallPlatform,
    arch: InstallArch,
    sha256: &'static str,
) -> CursorChecksum {
    CursorChecksum {
        version,
        platform,
        arch,
        sha256,
    }
}

/// The built-in checksum of a cursor build on a platform, if there is one.
pub fn cursor_checksum(
    version: &str,
    platform: InstallPlatform,
    arch: InstallArch,
) -> Option<&'static str> {
    CURSOR_CHECKSUMS
        .iter()
        .find(|c| c.version == version && c.platform == platform && c.arch == arch)
        .map(|c| c.sha256)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_default_version_has_its_harness_shape() {
        for h in HARNESSES {
            assert!(h.accepts_version(h.default_version()), "{h}");
        }
    }

    #[test]
    fn the_default_cursor_build_has_all_four_checksums() {
        let v = Harness::Cursor.default_version();
        for p in [InstallPlatform::Linux, InstallPlatform::Darwin] {
            for a in [InstallArch::X64, InstallArch::Arm64] {
                assert_eq!(cursor_checksum(v, p, a).map(str::len), Some(64));
            }
        }
    }
}
