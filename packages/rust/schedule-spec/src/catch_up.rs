//! The catch-up policy: what a scheduler does about occurrences missed while nothing was running.

use serde::{Deserialize, Serialize};

/// Most occurrences `skip` and `once` list and count; a longer outage plans from its newest.
pub const MISSED_SCAN_CAP: usize = 1_000;
/// Most runs the `all` catch-up policy creates.
pub const CATCH_UP_ALL_CAP: usize = 10;

/// What to do about occurrences missed while nothing was running.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CatchUp {
    /// Run an on-time occurrence; otherwise record one `missed` run.
    Skip,
    /// Run once now when the newest time is on time or within the grace period; otherwise record
    /// one `missed` run.
    Once,
    /// Run each time, the newest [`CATCH_UP_ALL_CAP`] at most, however late.
    All,
}

impl CatchUp {
    /// The name a store writes: `skip`, `once` or `all`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Skip => "skip",
            Self::Once => "once",
            Self::All => "all",
        }
    }

    /// `skip` and `all` by name; anything else is `Once`.
    pub fn parse(s: &str) -> Self {
        match s {
            "skip" => Self::Skip,
            "all" => Self::All,
            _ => Self::Once,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strings_round_trip_and_unknown_is_once() {
        for v in [CatchUp::Skip, CatchUp::Once, CatchUp::All] {
            assert_eq!(CatchUp::parse(v.as_str()), v);
        }
        assert_eq!(CatchUp::parse("nonsense"), CatchUp::Once);
    }

    #[test]
    fn the_json_names_are_snake_case() {
        for (v, text) in [
            (CatchUp::Skip, r#""skip""#),
            (CatchUp::Once, r#""once""#),
            (CatchUp::All, r#""all""#),
        ] {
            assert_eq!(serde_json::to_string(&v).unwrap(), text);
            assert_eq!(serde_json::from_str::<CatchUp>(text).unwrap(), v);
        }
    }
}
