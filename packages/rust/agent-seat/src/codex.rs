//! codex's own on-disk session index: the rollout files under
//! `~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl`, read to find the id
//! of a codex session a host just opened.
//!
//! Harness-specific, not host-specific, so it lives on the harness axis.

use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use jiff::civil::{Date, DateTime};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};

use crate::util::{field, home_dir, now_ms, parse_json, real_resolve, same_path, str_of, time_ms};

/// How far before the launch instant a rollout's creation may fall and still
/// count as this launch's: the file name has one-second resolution, and file
/// times come from a coarser clock.
pub const ROLLOUT_CREATED_MARGIN_MS: i64 = 2_000;

/// How far a rollout's name time can sit from its real creation instant:
/// codex stamps the name from its own local clock, and two UTC offsets
/// differ by at most 26 hours.
const ROLLOUT_NAME_ZONE_SLACK_MS: i64 = 26 * 3_600_000;

/// A clock, in milliseconds since the epoch.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;
/// A blocking pause of the given milliseconds.
pub type Sleep = Arc<dyn Fn(u64) + Send + Sync>;

/// How long, and with which clock, a session-id lookup keeps looking for a
/// file not written yet.
#[derive(Clone, Default)]
pub struct SessionIdWait {
    /// How long to keep looking, ms; `None` or 0 looks once (but see
    /// [`wrapper_session`](crate::wrapper_session), which defaults it).
    pub wait_ms: Option<u64>,
    /// Pause between looks, ms; default 250.
    pub poll_ms: Option<u64>,
    /// Blocks for the given ms; default a thread sleep.
    pub sleep: Option<Sleep>,
    /// The clock; default the system clock.
    pub now: Option<Clock>,
    /// Codex's home directory; default `~/.codex`.
    pub codex_home: Option<PathBuf>,
}

impl std::fmt::Debug for SessionIdWait {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionIdWait")
            .field("wait_ms", &self.wait_ms)
            .field("poll_ms", &self.poll_ms)
            .field("codex_home", &self.codex_home)
            .finish_non_exhaustive()
    }
}

impl SessionIdWait {
    pub(crate) fn now_ms(&self) -> i64 {
        self.now.as_ref().map_or_else(now_ms, |f| f())
    }
}

/// `~/.codex/sessions`, or `<codex_home>/sessions`.
pub fn codex_sessions_dir(codex_home: Option<&Path>) -> PathBuf {
    codex_home
        .map_or_else(|| home_dir().join(".codex"), Path::to_path_buf)
        .join("sessions")
}

/// Every `rollout-*.jsonl` file under `dir`, recursively. A missing or
/// unreadable directory yields none.
pub fn walk_rollout_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let full = dir.join(entry.file_name());
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        if kind.is_dir() {
            files.extend(walk_rollout_files(&full));
        } else if kind.is_file() && name.starts_with("rollout-") && name.ends_with(".jsonl") {
            files.push(full);
        }
    }
    files
}

/// The cwd and session id a rollout file's first line (its `session_meta`
/// record) holds.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RolloutMeta {
    /// The directory codex ran in.
    pub cwd: String,
    /// The session id.
    pub session_id: String,
}

/// Reads a rollout file's first line: `payload.cwd` and `payload.session_id`
/// (else `payload.id`). `None` when it does not hold both.
pub fn parse_rollout_meta(first_line: &str) -> Option<RolloutMeta> {
    let parsed = parse_json(first_line.trim())?;
    let payload = field(Some(&parsed), "payload").filter(|p| p.is_object())?;
    let cwd = str_of(payload.get("cwd"))?;
    let session_id = str_of(payload.get("session_id")).or_else(|| str_of(payload.get("id")))?;
    Some(RolloutMeta {
        cwd: cwd.to_string(),
        session_id: session_id.to_string(),
    })
}

/// The instant in a rollout file name,
/// `rollout-<YYYY-MM-DDTHH-MM-SS>-<uuid>.jsonl`, read as local time, or
/// `None` when the name has none.
pub fn rollout_name_time_ms(path: &Path) -> Option<i64> {
    rollout_name_time_ms_in(path, &TimeZone::system())
}

/// [`rollout_name_time_ms`] in the time zone `tz`.
#[doc(hidden)]
pub fn rollout_name_time_ms_in(path: &Path, tz: &TimeZone) -> Option<i64> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    let rest = name.strip_prefix("rollout-")?;
    // YYYY-MM-DDTHH-MM-SS- : 20 bytes, all ASCII.
    let b = rest.as_bytes();
    if b.len() < 20 {
        return None;
    }
    let digits = |r: std::ops::Range<usize>| -> Option<i64> {
        let s = rest.get(r)?;
        s.bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| s.parse().ok())?
    };
    let seps = [
        (4, b'-'),
        (7, b'-'),
        (10, b'T'),
        (13, b'-'),
        (16, b'-'),
        (19, b'-'),
    ];
    if seps.iter().any(|&(i, c)| b[i] != c) {
        return None;
    }
    let fields = [
        digits(0..4)?,
        digits(5..7)?,
        digits(8..10)?,
        digits(11..13)?,
        digits(14..16)?,
        digits(17..19)?,
    ];
    let dt = DateTime::new(
        i16::try_from(fields[0]).ok()?,
        i8::try_from(fields[1]).ok()?,
        i8::try_from(fields[2]).ok()?,
        i8::try_from(fields[3]).ok()?,
        i8::try_from(fields[4]).ok()?,
        i8::try_from(fields[5]).ok()?,
        0,
    )
    .ok()?;
    let zoned = dt.to_zoned(tz.clone()).ok()?;
    // A local time skipped by a clock change has no instant of its own.
    let back = zoned.datetime();
    if back != dt {
        return None;
    }
    Some(zoned.timestamp().as_millisecond())
}

/// When a rollout file was created: its birth time when the file system
/// records one (non-zero), else the time in its name, else its mtime. A
/// name time later than the last write (beyond the margin) falls through to
/// the mtime.
pub fn rollout_created_ms(path: &Path, birthtime_ms: f64, mtime_ms: f64) -> f64 {
    rollout_created_ms_in(path, birthtime_ms, mtime_ms, &TimeZone::system())
}

/// [`rollout_created_ms`] in the time zone `tz`.
#[doc(hidden)]
pub fn rollout_created_ms_in(path: &Path, birthtime_ms: f64, mtime_ms: f64, tz: &TimeZone) -> f64 {
    if birthtime_ms > 0.0 {
        return birthtime_ms;
    }
    match rollout_name_time_ms_in(path, tz) {
        Some(named) if (named as f64) <= mtime_ms + ROLLOUT_CREATED_MARGIN_MS as f64 => {
            named as f64
        }
        _ => mtime_ms,
    }
}

/// One rollout file a lookup weighs: its first line and creation instant.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RolloutCandidate {
    /// The file's first line.
    pub first_line: String,
    /// When it was created, ms.
    pub created_ms: f64,
}

/// The session id of the newest candidate (by creation) created no more
/// than [`ROLLOUT_CREATED_MARGIN_MS`] before `since_ms` whose rollout cwd is
/// the same directory as `cwd` (as real paths), or `None`.
pub fn newest_rollout_session_id_since(
    candidates: &[RolloutCandidate],
    since_ms: i64,
    cwd: &str,
) -> Option<String> {
    let cutoff = (since_ms - ROLLOUT_CREATED_MARGIN_MS) as f64;
    let mut best: Option<(String, f64)> = None;
    for c in candidates {
        if c.created_ms < cutoff {
            continue;
        }
        let Some(meta) = parse_rollout_meta(&c.first_line) else {
            continue;
        };
        if !same_path(&meta.cwd, cwd) {
            continue;
        }
        if best.as_ref().is_none_or(|(_, t)| c.created_ms > *t) {
            best = Some((meta.session_id, c.created_ms));
        }
    }
    best.map(|(id, _)| id)
}

/// The `yyyy/mm/dd` folders under `sessions_dir` a rollout created between
/// `from_ms` and `to_ms` can sit in, widened on each side by the 26 hours two
/// UTC offsets can differ by.
pub fn rollout_day_dirs(sessions_dir: &Path, from_ms: i64, to_ms: i64) -> Vec<PathBuf> {
    rollout_day_dirs_in(sessions_dir, from_ms, to_ms, &TimeZone::system())
}

/// [`rollout_day_dirs`] in the time zone `tz`.
#[doc(hidden)]
pub fn rollout_day_dirs_in(
    sessions_dir: &Path,
    from_ms: i64,
    to_ms: i64,
    tz: &TimeZone,
) -> Vec<PathBuf> {
    let date = |ms: i64| -> Option<Date> {
        Some(
            Timestamp::from_millisecond(ms)
                .ok()?
                .to_zoned(tz.clone())
                .date(),
        )
    };
    let (Some(mut day), Some(last)) = (
        date(from_ms - ROLLOUT_NAME_ZONE_SLACK_MS),
        date(to_ms + ROLLOUT_NAME_ZONE_SLACK_MS),
    ) else {
        return Vec::new();
    };
    let mut dirs = Vec::new();
    while day <= last {
        dirs.push(
            sessions_dir
                .join(day.year().to_string())
                .join(format!("{:02}", day.month()))
                .join(format!("{:02}", day.day())),
        );
        match day.checked_add(1.day()) {
            Ok(next) => day = next,
            Err(_) => break,
        }
    }
    dirs
}

/// The first line of the file at `path`, without its newline.
fn read_first_line(path: &Path) -> std::io::Result<String> {
    let mut line = Vec::new();
    BufReader::new(fs::File::open(path)?).read_until(b'\n', &mut line)?;
    if line.last() == Some(&b'\n') {
        line.pop();
    }
    Ok(String::from_utf8_lossy(&line).into_owned())
}

/// The codex session started in `cwd` at or after `since_ms`, or `None`.
///
/// Scans the rollout files in the date folders from the launch through now
/// ([`rollout_day_dirs`]) for the newest one created at or after the launch
/// whose `session_meta` names `cwd` (as real paths). Selection is by the
/// rollout's creation instant, not its mtime. Best-effort: two codex
/// sessions launched from one cwd within a couple of seconds can be
/// mistaken for each other.
///
/// With `wait.wait_ms`, keeps looking that long for a file codex has not
/// written yet; a file ruled out once is not read again. `list_files`
/// replaces the folder walk.
pub fn find_codex_session_id(
    since_ms: i64,
    cwd: &str,
    wait: &SessionIdWait,
    list_files: Option<&dyn Fn() -> Vec<PathBuf>>,
) -> Option<String> {
    find_codex_session_id_in(since_ms, cwd, wait, list_files, &TimeZone::system())
}

/// [`find_codex_session_id`] reading codex's local times in `tz`.
#[doc(hidden)]
pub fn find_codex_session_id_in(
    since_ms: i64,
    cwd: &str,
    wait: &SessionIdWait,
    list_files: Option<&dyn Fn() -> Vec<PathBuf>>,
    tz: &TimeZone,
) -> Option<String> {
    let tz = tz.clone();
    let sessions = codex_sessions_dir(wait.codex_home.as_deref());
    let list = || match list_files {
        Some(f) => f(),
        None => rollout_day_dirs_in(&sessions, since_ms, wait.now_ms(), &tz)
            .iter()
            .flat_map(|d| walk_rollout_files(d))
            .collect(),
    };
    let cutoff = since_ms - ROLLOUT_CREATED_MARGIN_MS;
    let real_cwd = real_resolve(cwd);
    let mut ruled_out: HashSet<PathBuf> = HashSet::new();
    let mut look = || -> Option<String> {
        let mut candidates = Vec::new();
        for path in list() {
            if ruled_out.contains(&path) {
                continue;
            }
            if let Some(named) = rollout_name_time_ms_in(&path, &tz)
                && named < cutoff - ROLLOUT_NAME_ZONE_SLACK_MS
            {
                ruled_out.insert(path);
                continue;
            }
            let Ok(meta) = fs::metadata(&path) else {
                continue;
            };
            let created = rollout_created_ms_in(
                &path,
                time_ms(meta.created()),
                time_ms(meta.modified()),
                &tz,
            );
            if created < cutoff as f64 {
                ruled_out.insert(path);
                continue;
            }
            let Ok(first_line) = read_first_line(&path) else {
                continue;
            };
            match parse_rollout_meta(&first_line) {
                Some(m) if !same_path(&m.cwd, &real_cwd) => {
                    ruled_out.insert(path);
                }
                _ => candidates.push(RolloutCandidate {
                    first_line,
                    created_ms: created,
                }),
            }
        }
        newest_rollout_session_id_since(&candidates, since_ms, &real_cwd)
    };
    poll_for(&mut look, wait)
}

/// `look()` until it gives a value or `wait.wait_ms` runs out.
fn poll_for<T>(look: &mut dyn FnMut() -> Option<T>, wait: &SessionIdWait) -> Option<T> {
    let poll = wait.poll_ms.unwrap_or(250);
    let deadline = wait
        .now_ms()
        .saturating_add_unsigned(wait.wait_ms.unwrap_or(0));
    loop {
        if let Some(found) = look() {
            return Some(found);
        }
        let left = deadline.saturating_sub(wait.now_ms());
        if left <= 0 {
            return None;
        }
        let pause = poll.min(u64::try_from(left).unwrap_or(0));
        match &wait.sleep {
            Some(sleep) => sleep(pause),
            None => crate::util::sleep_ms(pause),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicI64, Ordering};

    #[test]
    fn the_longest_wait_is_a_wait_and_not_an_overflow() {
        let clock = Arc::new(AtomicI64::new(1_796_560_200_000));
        let (read, slept) = (clock.clone(), clock);
        let wait = SessionIdWait {
            wait_ms: Some(u64::MAX),
            now: Some(Arc::new(move || read.load(Ordering::Relaxed))),
            sleep: Some(Arc::new(move |ms| {
                slept.fetch_add(i64::try_from(ms).expect("a short pause"), Ordering::Relaxed);
            })),
            ..Default::default()
        };
        let mut looks = 0;
        let found = poll_for(
            &mut || {
                looks += 1;
                (looks == 3).then_some("found")
            },
            &wait,
        );
        assert_eq!(found, Some("found"));
    }
}
