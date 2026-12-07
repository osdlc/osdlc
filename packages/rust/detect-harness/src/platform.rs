//! The operating system a detection reads for, in Node's spelling.

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// An operating system, spelled as Node's `process.platform`: `darwin`,
/// `linux`, `win32`, or another name. It picks the managed-settings folder
/// and how `PATH` is read.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum Platform {
    /// macOS.
    Darwin,
    /// Linux.
    Linux,
    /// Windows.
    Win32,
    /// Any other, by name (`freebsd`, `openbsd`, ...). Treated as Linux where
    /// a table has no entry for it.
    Other(String),
}

impl Platform {
    /// The platform this program runs on.
    pub fn current() -> Self {
        match std::env::consts::OS {
            "macos" => Platform::Darwin,
            "linux" => Platform::Linux,
            "windows" => Platform::Win32,
            other => Platform::Other(other.to_owned()),
        }
    }

    /// The platform named `name`, in Node's spelling.
    pub fn from_name(name: &str) -> Self {
        match name {
            "darwin" => Platform::Darwin,
            "linux" => Platform::Linux,
            "win32" => Platform::Win32,
            other => Platform::Other(other.to_owned()),
        }
    }

    /// The name, in Node's spelling.
    pub fn as_str(&self) -> &str {
        match self {
            Platform::Darwin => "darwin",
            Platform::Linux => "linux",
            Platform::Win32 => "win32",
            Platform::Other(name) => name,
        }
    }

    /// Whether this is Windows.
    pub fn is_windows(&self) -> bool {
        *self == Platform::Win32
    }
}

impl Default for Platform {
    fn default() -> Self {
        Self::current()
    }
}

impl fmt::Display for Platform {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl Serialize for Platform {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for Platform {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(Platform::from_name(&String::deserialize(d)?))
    }
}
