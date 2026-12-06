//! The platforms this crate tells apart, named as Node's `process.platform`
//! names them so the conformance suite can name one for both twins.

/// An operating system as the probes see it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum Platform {
    /// Linux (`linux`).
    Linux,
    /// macOS (`darwin`).
    MacOs,
    /// Windows (`win32`).
    Windows,
    /// Any other platform: the probes report "could not tell" there.
    Other,
}

impl Platform {
    /// The platform this crate was built for.
    pub fn current() -> Self {
        if cfg!(target_os = "linux") {
            Self::Linux
        } else if cfg!(target_os = "macos") {
            Self::MacOs
        } else if cfg!(windows) {
            Self::Windows
        } else {
            Self::Other
        }
    }

    /// The platform Node calls `name` (`linux`, `darwin`, `win32`); any
    /// other name is [`Platform::Other`].
    pub fn from_node_name(name: &str) -> Self {
        match name {
            "linux" => Self::Linux,
            "darwin" => Self::MacOs,
            "win32" => Self::Windows,
            _ => Self::Other,
        }
    }

    /// Node's name for the platform; `None` for [`Platform::Other`].
    pub fn node_name(self) -> Option<&'static str> {
        match self {
            Self::Linux => Some("linux"),
            Self::MacOs => Some("darwin"),
            Self::Windows => Some("win32"),
            Self::Other => None,
        }
    }
}
