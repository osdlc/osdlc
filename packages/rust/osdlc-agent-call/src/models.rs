//! The reasoning-effort levels. This crate does not decide which levels a
//! given model accepts.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// One reasoning-effort level, least to most reasoning. Effort is set
/// separately from the model; each agent's mapping is in the README
/// capability map.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EffortLevel {
    /// No reasoning.
    None,
    /// The least reasoning a model offers.
    Minimal,
    /// Low.
    Low,
    /// Medium.
    Medium,
    /// High.
    High,
    /// Above high.
    Xhigh,
    /// The most.
    Max,
}

/// The levels the adapters translate, ordered least to most reasoning.
pub const EFFORT_LEVELS: [EffortLevel; 7] = [
    EffortLevel::None,
    EffortLevel::Minimal,
    EffortLevel::Low,
    EffortLevel::Medium,
    EffortLevel::High,
    EffortLevel::Xhigh,
    EffortLevel::Max,
];

impl EffortLevel {
    /// The level as the CLIs spell it, such as `xhigh`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
        }
    }
}

impl fmt::Display for EffortLevel {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A string that is not one of [`EFFORT_LEVELS`].
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("unknown effort level \"{0}\"")]
pub struct UnknownEffort(pub String);

impl FromStr for EffortLevel {
    type Err = UnknownEffort;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        EFFORT_LEVELS
            .iter()
            .copied()
            .find(|level| level.as_str() == s)
            .ok_or_else(|| UnknownEffort(s.to_string()))
    }
}

/// True for the levels below `low` (`none`, `minimal`). Agents whose lowest
/// level is `low` raise these to `low`.
pub(crate) fn is_below_low(effort: &str) -> bool {
    effort == "none" || effort == "minimal"
}
