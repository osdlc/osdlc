//! Schedule math: a cron in a time zone, a fixed interval or one time, its next occurrence, the
//! occurrences in a span, and what to do about missed ones. It has no clock, no store and no I/O:
//! the caller passes in the time and saves the result.
//!
//! # Example
//!
//! ```
//! use chrono::{Duration, TimeZone, Utc};
//! use schedule_spec::{plan_missed, CatchUp, Spec};
//!
//! // A cron schedule: 09:00 every day, New York time.
//! let spec = Spec::Cron { expr: "0 9 * * *".into(), tz: "America/New_York".into() };
//! spec.validate().unwrap();
//!
//! // The job last ran at 14:00 UTC on 1 March. Now it is 15:30 UTC on 2 March.
//! let after = Utc.with_ymd_and_hms(2026, 3, 1, 14, 0, 0).unwrap();
//! let now = Utc.with_ymd_and_hms(2026, 3, 2, 15, 30, 0).unwrap();
//!
//! // The 09:00 run on 2 March (14:00 UTC) was missed by 90 minutes.
//! // With a two-hour grace, the `Once` policy still runs it, marked late.
//! let plan = plan_missed(&spec, after, now, CatchUp::Once, Duration::hours(2));
//! assert_eq!(plan.due.len(), 1);
//! assert!(plan.due[0].run);
//! assert!(plan.due[0].late);
//!
//! // The next occurrence is 09:00 New York time on 3 March (14:00 UTC).
//! assert_eq!(plan.next, Some(Utc.with_ymd_and_hms(2026, 3, 3, 14, 0, 0).unwrap()));
//! ```
#![forbid(unsafe_code)]

mod catch_up;
mod plan;
mod spec;

use spec::newest_n;

pub use catch_up::{CATCH_UP_ALL_CAP, CatchUp, MISSED_SCAN_CAP};
pub use plan::{Due, ON_TIME_SECS, Plan, plan_missed};
pub use spec::{
    MAX_EVERY_SECS, MIN_EVERY_SECS, Spec, SpecError, newest_through, occurrences_through,
};
