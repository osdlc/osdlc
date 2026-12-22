//! Schedule specs: a schedule as data, validated, and when it next fires.
//!
//! DST (`croner`'s documented, OCPS-aligned behaviour, fixed by the tests below): a fixed-time cron
//! whose local time falls in a spring-forward gap runs at the first valid instant after the gap;
//! one inside a fall-back overlap runs once, at its first occurrence. An `every` spec counts real
//! seconds, so DST does not touch it.

use std::str::FromStr;

use chrono::{DateTime, Duration, Utc};
use chrono_tz::Tz;
use croner::Cron;
use serde::{Deserialize, Serialize};

/// Shortest `every` interval: one minute.
pub const MIN_EVERY_SECS: u64 = 60;
/// Longest `every` interval: 366 days.
pub const MAX_EVERY_SECS: u64 = 366 * 86_400;
const MAX_EXPR_LEN: usize = 120;

/// A schedule as data: a cron, a fixed interval or one time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Spec {
    /// Five fields (minute hour day-of-month month day-of-week), in `tz`, an IANA zone name.
    Cron {
        /// The cron expression.
        expr: String,
        /// The IANA time zone name, such as `America/New_York`.
        tz: String,
    },
    /// Every `secs` seconds counted from `anchor`, which [`Spec::normalize`] fills in if left out.
    Every {
        /// The interval in seconds.
        secs: u64,
        /// The instant the interval is counted from.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        anchor: Option<DateTime<Utc>>,
    },
    /// One occurrence, at `at`. Built in code only: its JSON is not read, so a spec read from JSON
    /// is a `cron` or an `every`.
    #[serde(skip_deserializing)]
    Once {
        /// The one occurrence.
        at: DateTime<Utc>,
    },
}

/// Why [`Spec::validate`] refused a spec.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct SpecError(pub String);

fn bad<T>(why: impl Into<String>) -> Result<T, SpecError> {
    Err(SpecError(why.into()))
}

impl Spec {
    /// Check that the spec can run. An `every` anchor is not checked; [`Spec::normalize`] sets it.
    /// A `once` always passes, its time past or not.
    ///
    /// # Errors
    ///
    /// A cron expression over 120 bytes, without five fields or that croner rejects, a `tz` that is
    /// not an IANA name, or an `every` interval outside [`MIN_EVERY_SECS`]..=[`MAX_EVERY_SECS`].
    pub fn validate(&self) -> Result<(), SpecError> {
        match self {
            Self::Cron { expr, tz } => {
                if expr.len() > MAX_EXPR_LEN {
                    return bad("cron expression is too long");
                }
                if expr.split_whitespace().count() != 5 {
                    return bad("cron expression must have exactly 5 fields");
                }
                Cron::from_str(expr).map_err(|e| SpecError(format!("cron expression: {e}")))?;
                tz.parse::<Tz>()
                    .map_err(|_| SpecError("tz is not an IANA zone name".into()))?;
                Ok(())
            }
            Self::Every { secs, .. } => {
                if !(MIN_EVERY_SECS..=MAX_EVERY_SECS).contains(secs) {
                    return bad(format!(
                        "every.secs must be {MIN_EVERY_SECS} to {MAX_EVERY_SECS}"
                    ));
                }
                Ok(())
            }
            Self::Once { .. } => Ok(()),
        }
    }

    /// Fill in a missing `every` anchor: `previous`'s when it has the same interval, so
    /// re-registering on every start keeps the phase, else `now`.
    pub fn normalize(self, previous: Option<&Spec>, now: DateTime<Utc>) -> Self {
        match self {
            Self::Every { secs, anchor: None } => {
                let kept = match previous {
                    Some(Self::Every {
                        secs: s,
                        anchor: Some(a),
                    }) if *s == secs => Some(*a),
                    _ => None,
                };
                Self::Every {
                    secs,
                    anchor: Some(kept.unwrap_or(now)),
                }
            }
            other => other,
        }
    }

    /// The first occurrence strictly after `t`. `None` when there is none, as for a `once` at or
    /// before `t`, when the cron expression or zone does not parse, or when an `every` has no
    /// anchor or zero `secs`.
    pub fn next_after(&self, t: DateTime<Utc>) -> Option<DateTime<Utc>> {
        match self {
            Self::Cron { expr, tz } => {
                let tz: Tz = tz.parse().ok()?;
                let cron = Cron::from_str(expr).ok()?;
                let local = t.with_timezone(&tz);
                cron.find_next_occurrence(&local, false)
                    .ok()
                    .map(|d| d.with_timezone(&Utc))
            }
            Self::Every { secs, anchor } => {
                let anchor = (*anchor)?;
                let secs = i64::try_from(*secs).ok().filter(|s| *s > 0)?;
                if t < anchor {
                    return Some(anchor);
                }
                let n = (t - anchor).num_seconds() / secs + 1;
                anchor.checked_add_signed(Duration::try_seconds(n.checked_mul(secs)?)?)
            }
            Self::Once { at } => (*at > t).then_some(*at),
        }
    }
}

/// The occurrences from `first` (itself one) through `last`, oldest first, at most `cap` of them.
/// The bool is true when more were left unlisted.
pub fn occurrences_through(
    spec: &Spec,
    first: DateTime<Utc>,
    last: DateTime<Utc>,
    cap: usize,
) -> (Vec<DateTime<Utc>>, bool) {
    let mut out = Vec::new();
    let mut at = Some(first);
    while let Some(t) = at.filter(|t| *t <= last) {
        if out.len() == cap {
            return (out, true);
        }
        out.push(t);
        at = spec.next_after(t);
    }
    (out, false)
}

/// Like [`occurrences_through`], but over `cap` the list is the newest occurrences, at most `cap`,
/// oldest first, ending at the true newest at or before `last`, and the bool is true. Each window
/// the narrowing tries costs up to `cap + 1` `next_after` calls; when none fits, `newest_in`
/// bisects to the newest and the narrowing runs again from it.
pub fn newest_through(
    spec: &Spec,
    first: DateTime<Utc>,
    last: DateTime<Utc>,
    cap: usize,
) -> (Vec<DateTime<Utc>>, bool) {
    let (occ, more) = occurrences_through(spec, first, last, cap);
    if !more {
        return (occ, false);
    }
    if let Some(tail) = narrow(spec, first, last, cap) {
        return (tail, true);
    }
    // No window ending at `last` held one to `cap`: narrow from the true newest instead.
    let newest = newest_in(spec, first, last);
    let tail = narrow(spec, first, newest, cap).unwrap_or_else(|| vec![newest]);
    (tail, true)
}

/// The newest occurrence at or before `last`, given `first`, an occurrence at or before it. A
/// bisection keeping `lo` an occurrence and `(hi, last]` empty; each round is two `next_after`
/// and at least halves `hi - lo`, so a year's span takes about 25 rounds. Occurrences under two
/// seconds apart are stepped through one at a time; no `Spec` that validates has them.
fn newest_in(spec: &Spec, first: DateTime<Utc>, last: DateTime<Utc>) -> DateTime<Utc> {
    let (mut lo, mut hi) = (first, last);
    loop {
        let Some(next) = spec.next_after(lo).filter(|t| *t <= hi) else {
            return lo;
        };
        if hi - lo < Duration::seconds(2) {
            lo = next;
            continue;
        }
        let mid = lo + (hi - lo) / 2;
        match spec.next_after(mid).filter(|t| *t <= hi) {
            Some(t) => lo = t,
            None => hi = mid,
        }
    }
}

/// The occurrences up to `end` in the first window `(end - span, end]` that holds between one and
/// `cap` of them, `span` halving from half the distance to `first` down to one second. `None`
/// when no window does.
fn narrow(
    spec: &Spec,
    first: DateTime<Utc>,
    end: DateTime<Utc>,
    cap: usize,
) -> Option<Vec<DateTime<Utc>>> {
    let mut span = (end - first) / 2;
    while span >= Duration::seconds(1) {
        if let Some(start) = spec.next_after(end - span) {
            let (tail, more) = occurrences_through(spec, start, end, cap);
            if !more && !tail.is_empty() {
                return Some(tail);
            }
        }
        span = span / 2;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn utc(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, mo, d, h, mi, 0).unwrap()
    }

    fn cron(expr: &str, tz: &str) -> Spec {
        let s = Spec::Cron {
            expr: expr.into(),
            tz: tz.into(),
        };
        s.validate().unwrap();
        s
    }

    #[test]
    fn spring_forward_runs_at_the_first_valid_instant_after_the_gap() {
        // New York, 2026-03-08: 02:00 -> 03:00 (07:00Z). 02:30 does not exist.
        let s = cron("30 2 * * *", "America/New_York");
        // 02:30 EST on the 8th is in the gap; croner runs it at 03:00 EDT = 07:00Z.
        assert_eq!(
            s.next_after(utc(2026, 3, 7, 12, 0)),
            Some(utc(2026, 3, 8, 7, 0))
        );
        // The day after is an ordinary 02:30 EDT = 06:30Z.
        assert_eq!(
            s.next_after(utc(2026, 3, 8, 7, 0)),
            Some(utc(2026, 3, 9, 6, 30))
        );
    }

    #[test]
    fn fall_back_runs_once_at_the_first_occurrence() {
        // New York, 2026-11-01: 02:00 EDT -> 01:00 EST. 01:30 happens twice: 05:30Z, then 06:30Z.
        let s = cron("30 1 * * *", "America/New_York");
        assert_eq!(
            s.next_after(utc(2026, 11, 1, 0, 0)),
            Some(utc(2026, 11, 1, 5, 30))
        );
        // Searching from the first occurrence skips the repeat and lands on the next day (06:30Z).
        assert_eq!(
            s.next_after(utc(2026, 11, 1, 5, 30)),
            Some(utc(2026, 11, 2, 6, 30))
        );
    }

    #[test]
    fn month_end_and_leap_day() {
        let s = cron("0 0 31 * *", "UTC");
        // February and April have no 31st.
        assert_eq!(
            s.next_after(utc(2026, 1, 31, 0, 0)),
            Some(utc(2026, 3, 31, 0, 0))
        );
        assert_eq!(
            s.next_after(utc(2026, 3, 31, 0, 0)),
            Some(utc(2026, 5, 31, 0, 0))
        );
        let leap = cron("0 12 29 2 *", "UTC");
        assert_eq!(
            leap.next_after(utc(2026, 1, 1, 0, 0)),
            Some(utc(2028, 2, 29, 12, 0))
        );
        assert_eq!(
            leap.next_after(utc(2028, 2, 29, 12, 0)),
            Some(utc(2032, 2, 29, 12, 0))
        );
    }

    #[test]
    fn a_half_hour_offset_zone() {
        // India is UTC+5:30 all year: 09:00 local is 03:30Z.
        let s = cron("0 9 * * *", "Asia/Kolkata");
        assert_eq!(
            s.next_after(utc(2026, 6, 1, 0, 0)),
            Some(utc(2026, 6, 1, 3, 30))
        );
        assert_eq!(
            s.next_after(utc(2026, 6, 1, 3, 30)),
            Some(utc(2026, 6, 2, 3, 30))
        );
        // Adelaide is UTC+10:30 in summer (DST), +9:30 in winter.
        let a = cron("0 9 * * *", "Australia/Adelaide");
        assert_eq!(
            a.next_after(utc(2026, 1, 10, 0, 0)),
            Some(utc(2026, 1, 10, 22, 30))
        );
        assert_eq!(
            a.next_after(utc(2026, 7, 10, 0, 0)),
            Some(utc(2026, 7, 10, 23, 30))
        );
    }

    #[test]
    fn a_huge_every_interval_has_no_next_occurrence_and_does_not_panic() {
        let s = Spec::Every {
            secs: 10_000_000_000_000_000,
            anchor: Some(utc(2026, 1, 1, 0, 0)),
        };
        assert_eq!(s.next_after(utc(2026, 1, 2, 0, 0)), None);
    }

    #[test]
    fn paraguay_stays_on_utc_minus_3_all_year() {
        let s = cron("0 9 * * *", "America/Asuncion");
        assert_eq!(
            s.next_after(utc(2027, 7, 1, 0, 0)),
            Some(utc(2027, 7, 1, 12, 0))
        );
    }

    #[test]
    fn every_counts_from_its_anchor() {
        let anchor = utc(2026, 1, 1, 0, 0);
        let s = Spec::Every {
            secs: 3600,
            anchor: Some(anchor),
        };
        assert_eq!(s.next_after(utc(2025, 12, 31, 0, 0)), Some(anchor));
        assert_eq!(s.next_after(anchor), Some(utc(2026, 1, 1, 1, 0)));
        assert_eq!(
            s.next_after(utc(2026, 1, 1, 1, 59)),
            Some(utc(2026, 1, 1, 2, 0))
        );
        assert_eq!(
            s.next_after(utc(2026, 1, 1, 2, 0)),
            Some(utc(2026, 1, 1, 3, 0))
        );
    }

    #[test]
    fn normalize_keeps_the_phase_of_an_unchanged_interval() {
        let now = utc(2026, 2, 1, 0, 0);
        let old = Spec::Every {
            secs: 3600,
            anchor: Some(utc(2026, 1, 1, 0, 17)),
        };
        let same = Spec::Every {
            secs: 3600,
            anchor: None,
        }
        .normalize(Some(&old), now);
        assert_eq!(same, old);
        let changed = Spec::Every {
            secs: 7200,
            anchor: None,
        }
        .normalize(Some(&old), now);
        assert_eq!(
            changed,
            Spec::Every {
                secs: 7200,
                anchor: Some(now)
            }
        );
        let fresh = Spec::Every {
            secs: 3600,
            anchor: None,
        }
        .normalize(None, now);
        assert_eq!(
            fresh,
            Spec::Every {
                secs: 3600,
                anchor: Some(now)
            }
        );
    }

    #[test]
    fn validation_refuses_what_it_cannot_run() {
        for bad in [
            Spec::Cron {
                expr: "* * * *".into(),
                tz: "UTC".into(),
            },
            Spec::Cron {
                expr: "* * * * * *".into(),
                tz: "UTC".into(),
            },
            Spec::Cron {
                expr: "61 * * * *".into(),
                tz: "UTC".into(),
            },
            Spec::Cron {
                expr: "* * * * *".into(),
                tz: "Mars/Olympus".into(),
            },
            Spec::Cron {
                expr: "x".repeat(200),
                tz: "UTC".into(),
            },
            Spec::Every {
                secs: 59,
                anchor: None,
            },
            Spec::Every {
                secs: MAX_EVERY_SECS + 1,
                anchor: None,
            },
        ] {
            assert!(bad.validate().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn occurrences_are_listed_oldest_first_and_capped() {
        let s = Spec::Every {
            secs: 3600,
            anchor: Some(utc(2026, 1, 1, 0, 0)),
        };
        let (all, more) = occurrences_through(&s, utc(2026, 1, 1, 1, 0), utc(2026, 1, 1, 4, 0), 10);
        assert_eq!(all.len(), 4);
        assert!(!more);
        let (some, more) = occurrences_through(&s, utc(2026, 1, 1, 1, 0), utc(2026, 1, 1, 4, 0), 2);
        assert_eq!(some.len(), 2);
        assert!(more);
    }

    #[test]
    fn newest_through_ends_at_the_true_newest_occurrence() {
        let hourly = Spec::Every {
            secs: 3600,
            anchor: Some(utc(2026, 1, 1, 0, 0)),
        };
        let first = utc(2026, 1, 1, 1, 0);
        // Under the cap it is `occurrences_through`.
        let last = utc(2026, 1, 1, 4, 0);
        assert_eq!(
            newest_through(&hourly, first, last, 10),
            (occurrences_through(&hourly, first, last, 10).0, false)
        );
        // Over the cap: the newest ones, ending at the true last occurrence, not the oldest ones.
        assert_eq!(
            newest_through(&hourly, first, utc(2026, 1, 1, 10, 30), 3),
            (vec![utc(2026, 1, 1, 9, 0), utc(2026, 1, 1, 10, 0)], true)
        );
        // A long outage at the real scan cap: exactly `cap` items, the last the true newest.
        let minutely = Spec::Every {
            secs: 60,
            anchor: Some(utc(2026, 1, 1, 0, 0)),
        };
        let last = Utc.with_ymd_and_hms(2026, 1, 2, 9, 20, 30).unwrap();
        let (occ, more) = newest_through(&minutely, utc(2026, 1, 1, 0, 1), last, 1000);
        assert_eq!(occ.len(), 1000);
        assert_eq!(occ.first(), Some(&utc(2026, 1, 1, 16, 41)));
        assert_eq!(occ.last(), Some(&utc(2026, 1, 2, 9, 20)));
        assert!(more);
    }

    #[test]
    fn newest_through_finds_the_newest_when_the_overflow_is_at_the_start() {
        // A per-minute cron on Mondays, and a span from a Monday to the Sunday after: 1440
        // occurrences, all in the first day. Every window ending at `last` is empty.
        let mondays = cron("* * * * 1", "UTC");
        let first = utc(2026, 1, 5, 0, 0);
        let last = utc(2026, 1, 11, 23, 59);
        let (occ, more) = newest_through(&mondays, first, last, 1000);
        assert_eq!(occ.len(), 720);
        assert_eq!(occ.first(), Some(&utc(2026, 1, 5, 12, 0)));
        assert_eq!(occ.last(), Some(&utc(2026, 1, 5, 23, 59)));
        assert!(more);
        // A cap of one: the true newest alone.
        assert_eq!(
            newest_through(&mondays, first, last, 1),
            (vec![utc(2026, 1, 5, 23, 59)], true)
        );
        // The same day as an interval, with `last` the newest occurrence: the narrowing from
        // `last` finds the same 720.
        let minutely = Spec::Every {
            secs: 60,
            anchor: Some(first),
        };
        let (every, more) = newest_through(&minutely, first, utc(2026, 1, 5, 23, 59), 1000);
        assert_eq!(every, occ);
        assert!(more);
    }

    #[test]
    fn once_has_one_occurrence_and_none_after_it() {
        let at = utc(2026, 11, 23, 21, 0);
        let s = Spec::Once { at };
        assert_eq!(s.validate(), Ok(()));
        assert_eq!(s.next_after(utc(2026, 1, 1, 0, 0)), Some(at));
        assert_eq!(s.next_after(at - Duration::seconds(1)), Some(at));
        assert_eq!(s.next_after(at), None);
        assert_eq!(s.next_after(utc(2027, 1, 1, 0, 0)), None);
        assert_eq!(
            occurrences_through(&s, at, utc(2027, 1, 1, 0, 0), 10),
            (vec![at], false)
        );
        assert_eq!(
            newest_through(&s, at, utc(2027, 1, 1, 0, 0), 1),
            (vec![at], false)
        );
        // A time already past is not refused, and normalize leaves it.
        let past = Spec::Once {
            at: utc(2020, 1, 1, 0, 0),
        };
        assert_eq!(past.validate(), Ok(()));
        assert_eq!(past.clone().normalize(Some(&s), at), past);
    }

    #[test]
    fn once_is_built_in_code_only() {
        for text in [
            r#"{"kind":"once","at":"2026-11-23T21:00:00Z"}"#,
            r#"{"kind":"once"}"#,
        ] {
            assert!(serde_json::from_str::<Spec>(text).is_err(), "{text}");
        }
    }

    #[test]
    fn the_json_shape_is_fixed() {
        for text in [
            r#"{"kind":"cron","expr":"0 15 * * *","tz":"UTC"}"#,
            r#"{"kind":"every","secs":3600}"#,
        ] {
            let spec: Spec = serde_json::from_str(text).unwrap();
            assert_eq!(serde_json::to_string(&spec).unwrap(), text);
        }
        let anchored = Spec::Every {
            secs: 3600,
            anchor: Some(utc(2026, 1, 1, 0, 0)),
        };
        assert_eq!(
            serde_json::to_string(&anchored).unwrap(),
            r#"{"kind":"every","secs":3600,"anchor":"2026-01-01T00:00:00Z"}"#
        );
        assert!(
            serde_json::from_str::<Spec>(r#"{"kind":"cron","expr":"* * * * *","tz":"UTC","x":1}"#)
                .is_err()
        );
    }
}
