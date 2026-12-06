//! Reset-time parsing for rate-limit messages: the three ways a CLI states
//! when a limit lifts. Each parser returns `None` when the text has none.
//!
//!   - an epoch-seconds stamp after a pipe: `usage limit reached|1760000000`
//!   - a duration: `try again in 2 hours 13 minutes`
//!   - a wall-clock time, with an optional date and IANA zone:
//!     `resets 3pm (America/Los_Angeles)`, `try again at Oct 20th, 2026 3:15 PM`
//!
//! A wall-clock time with no zone is in the local zone (the machine's, unless
//! the caller names one). With no date it is the next such time after `now`.
//!
//! Instants are JavaScript time values, milliseconds since the epoch as an
//! `f64`, with `NaN` for an invalid date, so the arithmetic, the day overflow
//! and the range match the TypeScript twin's `Date`.

use std::sync::LazyLock;

use jiff::Timestamp;
use jiff::civil::DateTime;
use jiff::tz::TimeZone;
use regex::Regex;

use crate::adapters::failure::re;

const MS_PER_DAY: f64 = 86_400_000.0;

/// `TimeClip`: `NaN` outside ±8.64e15 ms, else the time truncated.
pub(crate) fn time_clip(t: f64) -> f64 {
    if !t.is_finite() || t.abs() > 8.64e15 {
        return f64::NAN;
    }
    t.trunc() + 0.0
}

/// Days from 1970-01-01 to the given proleptic Gregorian date.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The date of a day count from 1970-01-01.
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `MakeDay`: a day number from a year, a 0-based month and a day, any of
/// which may overflow.
fn make_day(year: f64, month: f64, date: f64) -> f64 {
    if !(year.is_finite() && month.is_finite() && date.is_finite()) {
        return f64::NAN;
    }
    let (y, m, dt) = (year.trunc(), month.trunc(), date.trunc());
    let ym = y + (m / 12.0).floor();
    if ym.abs() > 400_000.0 {
        return f64::NAN;
    }
    let mn = m.rem_euclid(12.0);
    #[allow(clippy::cast_possible_truncation, reason = "bounded above")]
    let days = days_from_civil(ym as i64, mn as i64 + 1, 1);
    #[allow(clippy::cast_precision_loss, reason = "a day count fits a double")]
    let days = days as f64;
    days + dt - 1.0
}

/// The time value of civil fields: `Date.UTC(y, mo, d, h, mi)` before the
/// two-digit-year rule and the clip.
fn make_date(y: f64, mo: f64, d: f64, h: f64, mi: f64) -> f64 {
    make_day(y, mo, d) * MS_PER_DAY + h * 3_600_000.0 + mi * 60_000.0
}

/// A year from 0 to 99 means 1900 to 1999, in `Date.UTC` and `new Date(...)`.
fn full_year(y: f64) -> f64 {
    if (0.0..=99.0).contains(&y.trunc()) {
        1900.0 + y.trunc()
    } else {
        y
    }
}

/// `Date.UTC(y, mo, d, h, mi)`.
pub(crate) fn date_utc(y: f64, mo: f64, d: f64, h: f64, mi: f64) -> f64 {
    time_clip(make_date(full_year(y), mo, d, h, mi))
}

/// Civil fields of a time value: year, month (1-12), day, hour, minute,
/// second, millisecond.
fn fields(t: f64) -> (i64, i64, i64, i64, i64, i64, i64) {
    let day = (t / MS_PER_DAY).floor();
    let in_day = t - day * MS_PER_DAY;
    #[allow(clippy::cast_possible_truncation, reason = "a clipped time value")]
    let (day, in_day) = (day as i64, in_day as i64);
    let (y, m, d) = civil_from_days(day);
    (
        y,
        m,
        d,
        in_day / 3_600_000,
        in_day / 60_000 % 60,
        in_day / 1000 % 60,
        in_day % 1000,
    )
}

/// `Date.prototype.toISOString()`; `None` for an invalid date.
pub(crate) fn iso_string(t: f64) -> Option<String> {
    if t.is_nan() {
        return None;
    }
    let (y, m, d, h, mi, s, ms) = fields(t);
    let year = if (0..=9999).contains(&y) {
        format!("{y:04}")
    } else if y < 0 {
        format!("-{:06}", -y)
    } else {
        format!("+{y:06}")
    };
    Some(format!(
        "{year}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{ms:03}Z"
    ))
}

/// `new Date(ms).toISOString()`, which throws a `RangeError` for a time out
/// of range.
pub(crate) fn iso_from_ms(ms: f64) -> Result<String, crate::adapters::ParseError> {
    iso_string(time_clip(ms)).ok_or_else(|| crate::adapters::ParseError::new("Invalid time value"))
}

/// The zone's offset at instant `t`, in milliseconds, taken at whole
/// seconds as `Intl.DateTimeFormat` gives the fields.
fn offset_ms(t: f64, zone: &TimeZone) -> Option<f64> {
    if t.is_nan() {
        return None;
    }
    #[allow(clippy::cast_possible_truncation, reason = "a clipped time value")]
    let seconds = (t / 1000.0).floor() as i64;
    let ts = Timestamp::from_second(seconds).ok()?;
    Some(f64::from(zone.to_offset(ts).seconds()) * 1000.0)
}

/// The year, month and day of instant `t` in `zone`.
fn zone_date(t: f64, zone: &TimeZone) -> Option<(f64, f64, f64)> {
    if t.is_nan() {
        return None;
    }
    #[allow(clippy::cast_possible_truncation, reason = "a clipped time value")]
    let ts = Timestamp::from_millisecond(t as i64).ok()?;
    let dt = zone.to_datetime(ts);
    Some((
        f64::from(dt.year()),
        f64::from(dt.month()),
        f64::from(dt.day()),
    ))
}

/// Where a wall-clock time with no zone is read: the local zone, or an IANA
/// zone the text names.
enum Wall<'a> {
    Local(&'a TimeZone),
    Named(&'a TimeZone),
}

/// The instant the wall-clock fields read in the zone. For a named zone this
/// is the TypeScript twin's two-step offset guess; for the local zone it is
/// `new Date(y, mo - 1, d, h, mi)`.
fn at_wall_clock(y: f64, mo: f64, d: f64, h: f64, mi: f64, wall: &Wall<'_>) -> Option<f64> {
    match wall {
        Wall::Named(zone) => {
            let guess = date_utc(y, mo - 1.0, d, h, mi);
            let first = guess - offset_ms(guess, zone)?;
            Some(guess - offset_ms(first, zone)?)
        }
        Wall::Local(zone) => {
            let local = make_date(full_year(y), mo - 1.0, d, h, mi);
            if !local.is_finite() || local.abs() > 8.64e15 + MS_PER_DAY {
                return Some(f64::NAN);
            }
            let (y, m, d, h, mi, ..) = fields(local);
            let dt = DateTime::new(
                i16::try_from(y).ok()?,
                i8::try_from(m).ok()?,
                i8::try_from(d).ok()?,
                i8::try_from(h).ok()?,
                i8::try_from(mi).ok()?,
                0,
                0,
            )
            .ok()?;
            let ts = zone.to_timestamp(dt).ok()?;
            #[allow(clippy::cast_precision_loss, reason = "a clipped time value")]
            Some(time_clip(ts.as_millisecond() as f64))
        }
    }
}

const UNITS: [(&str, f64); 11] = [
    ("d", 86_400_000.0),
    ("day", 86_400_000.0),
    ("h", 3_600_000.0),
    ("hr", 3_600_000.0),
    ("hour", 3_600_000.0),
    ("m", 60_000.0),
    ("min", 60_000.0),
    ("minute", 60_000.0),
    ("s", 1_000.0),
    ("sec", 1_000.0),
    ("second", 1_000.0),
];

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

static EPOCH: LazyLock<Regex> = LazyLock::new(|| re(r"\|\s*([0-9]{10})(?-u:\b)"));
static LEAD: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)(?-u:\b)(?:try again|retry|resets?|available again)(?-u:\b)[^.\n]*?(?-u:\b)(?:in|after)\s+",
    )
});
static PART: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)^([0-9]+(?:\.[0-9]+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?-u:\b)[\s,]*(?:and\s+)?",
    )
});
static WALL: LazyLock<Regex> = LazyLock::new(|| {
    re(concat!(
        r"(?i)(?-u:\b)(?:resets?|try again|available again)\s+(?:at\s+)?",
        r"(?:(?:on\s+)?([A-Za-z]{3})[a-z]*\.?\s+([0-9]{1,2})(?:st|nd|rd|th)?(?:,?\s+([0-9]{4}))?,?\s+(?:at\s+)?)?",
        r"([0-9]{1,2})(?::([0-9]{2}))?\s*([ap]m)(?-u:\b)",
        r"(?:\s*\(([A-Za-z_]+(?:/[A-Za-z_+\-0-9]+)+|UTC)\))?",
    ))
});

/// `...|1760000000`: epoch seconds after a pipe.
fn parse_epoch(text: &str) -> Option<f64> {
    let m = EPOCH.captures(text)?;
    let seconds: f64 = m[1].parse().ok()?;
    Some(time_clip(seconds * 1000.0))
}

/// `in 2 hours 13 minutes`, `in 90s`, `in 1.5 hours`: that long after `now`.
fn parse_relative(text: &str, now: f64) -> Option<f64> {
    let lead = LEAD.find(text)?;
    let mut remaining = &text[lead.end()..];
    let mut ms = 0.0;
    let mut matched = false;
    while let Some(m) = PART.captures(remaining) {
        let word = m[2].to_lowercase();
        let key = if word.len() > 1 {
            word.strip_suffix('s').unwrap_or(&word)
        } else {
            &word
        };
        let Some((_, per)) = UNITS.iter().find(|(name, _)| *name == key) else {
            break;
        };
        let amount: f64 = m[1].parse().ok()?;
        ms += amount * per;
        matched = true;
        remaining = &remaining[m[0].len()..];
    }
    (matched && ms > 0.0).then(|| time_clip(now + ms))
}

fn to_24(hour: f64, meridiem: &str) -> f64 {
    hour % 12.0
        + if meridiem.eq_ignore_ascii_case("pm") {
            12.0
        } else {
            0.0
        }
}

/// `resets 3pm (America/Los_Angeles)`, `try again at Oct 20th, 2026 3:15 PM`.
/// A bad zone name makes the whole parse `None`.
fn parse_wall_clock(text: &str, now: f64, local: &TimeZone) -> Option<f64> {
    let m = WALL.captures(text)?;
    let hour: f64 = m[4].parse().ok()?;
    if !(1.0..=12.0).contains(&hour) {
        return None;
    }
    let h = to_24(hour, &m[6]);
    let mi: f64 = m.get(5).map_or(Some(0.0), |x| x.as_str().parse().ok())?;
    let named;
    let wall = match m.get(7) {
        Some(zone) => {
            named = TimeZone::get(zone.as_str()).ok()?;
            Wall::Named(&named)
        }
        None => Wall::Local(local),
    };
    let month = match m.get(1) {
        Some(mon) => Some(
            MONTHS
                .iter()
                .position(|x| *x == mon.as_str().to_lowercase())?,
        ),
        None => None,
    };
    let today = match &wall {
        Wall::Local(zone) | Wall::Named(zone) => zone_date(now, zone)?,
    };
    if let Some(index) = month {
        #[allow(clippy::cast_precision_loss, reason = "a month index")]
        let mo = index as f64 + 1.0;
        let day: f64 = m[2].parse().ok()?;
        let year = m.get(3).and_then(|y| y.as_str().parse::<f64>().ok());
        let y = year.unwrap_or(today.0);
        let mut at = at_wall_clock(y, mo, day, h, mi, &wall)?;
        // A dated reset with no year that already passed means next year.
        if year.is_none() && at <= now {
            at = at_wall_clock(y + 1.0, mo, day, h, mi, &wall)?;
        }
        return Some(at);
    }
    let mut at = at_wall_clock(today.0, today.1, today.2, h, mi, &wall)?;
    if at <= now {
        let next = date_utc(today.0, today.1 - 1.0, today.2 + 1.0, 0.0, 0.0);
        if next.is_nan() {
            return Some(f64::NAN);
        }
        let (ny, nm, nd, ..) = fields(next);
        #[allow(clippy::cast_precision_loss, reason = "civil fields")]
        let (ny, nm, nd) = (ny as f64, nm as f64, nd as f64);
        at = at_wall_clock(ny, nm, nd, h, mi, &wall)?;
    }
    Some(at)
}

/// The first reset time the text states, in the order epoch, duration, wall
/// clock, as a time value (`NaN` for one out of range).
pub(crate) fn parse_reset(text: &str, now: f64, local: &TimeZone) -> Option<f64> {
    parse_epoch(text)
        .or_else(|| parse_relative(text, now))
        .or_else(|| parse_wall_clock(text, now, local))
}

static WEEKLY: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)weekly"));
static HOURS: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)([0-9]+)-hour"));
static SESSION: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)session limit|hit your session"));
static MODEL: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?-u:\b)(opus|sonnet) limit"));
static USAGE: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)usage limit|hit your (?:usage )?limit"));
static TOO_MANY: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)(?-u:\b)429(?-u:\b)|too many requests|rate_limit"));

/// A short label for the limit the text names.
pub(crate) fn limit_label(text: &str) -> String {
    if WEEKLY.is_match(text) {
        return "weekly limit".into();
    }
    if let Some(m) = HOURS.captures(text) {
        return format!("{}-hour limit", &m[1]);
    }
    if SESSION.is_match(text) {
        return "session limit".into();
    }
    if let Some(m) = MODEL.captures(text) {
        return format!("{} limit", m[1].to_lowercase());
    }
    if USAGE.is_match(text) {
        return "usage limit".into();
    }
    if TOO_MANY.is_match(text) {
        return "rate limited (429)".into();
    }
    "rate limit".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_791_374_400_000.0; // 2026-10-07T12:00:00Z

    #[test]
    fn iso_strings_match_javascript() {
        assert_eq!(iso_string(0.0).as_deref(), Some("1970-01-01T00:00:00.000Z"));
        assert_eq!(iso_string(NOW).as_deref(), Some("2026-10-07T12:00:00.000Z"));
        assert_eq!(
            iso_string(-1.0).as_deref(),
            Some("1969-12-31T23:59:59.999Z")
        );
        assert_eq!(
            iso_string(8.64e15).as_deref(),
            Some("+275760-09-13T00:00:00.000Z")
        );
    }

    #[test]
    fn date_utc_overflows_days_and_months() {
        assert_eq!(
            date_utc(2026.0, 1.0, 31.0, 0.0, 0.0),
            date_utc(2026.0, 2.0, 3.0, 0.0, 0.0)
        );
        assert_eq!(
            date_utc(2026.0, 11.0, 32.0, 0.0, 0.0),
            date_utc(2027.0, 0.0, 1.0, 0.0, 0.0)
        );
        assert_eq!(
            date_utc(50.0, 0.0, 1.0, 0.0, 0.0),
            date_utc(1950.0, 0.0, 1.0, 0.0, 0.0)
        );
    }

    #[test]
    fn a_zoned_wall_clock_reset() {
        let at = parse_reset("resets 3pm (America/Los_Angeles)", NOW, &TimeZone::UTC).unwrap();
        assert_eq!(iso_string(at).as_deref(), Some("2026-10-07T22:00:00.000Z"));
        assert!(parse_reset("resets 3pm (Nowhere/Zone)", NOW, &TimeZone::UTC).is_none());
    }

    #[test]
    fn a_relative_reset() {
        let at = parse_reset("try again in 2 hours 13 minutes", NOW, &TimeZone::UTC).unwrap();
        assert_eq!(iso_string(at).as_deref(), Some("2026-10-07T14:13:00.000Z"));
    }
}
