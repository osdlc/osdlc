//! Small private helpers the hosts share, plus the session-id slug the
//! public name builders are made of.

use std::path::{Path, PathBuf};

use path_guard::Guard;
use serde_json::Value;
use sha2::{Digest, Sha256};

/// `value[key]` when `value` is an object, else `None`.
pub(crate) fn field<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    value?.as_object()?.get(key)
}

/// `v` when it is a string.
pub(crate) fn str_of(v: Option<&Value>) -> Option<&str> {
    v?.as_str()
}

/// `v` when it is a non-empty string.
pub(crate) fn non_empty(v: Option<&Value>) -> Option<&str> {
    str_of(v).filter(|s| !s.is_empty())
}

/// `text` parsed as JSON, or `None` when it is not JSON.
pub(crate) fn parse_json(text: &str) -> Option<Value> {
    serde_json::from_str(text.trim_matches(is_js_space)).ok()
}

/// The characters `JSON.parse` skips around a value; `serde_json` skips
/// only the four JSON ones.
fn is_js_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r')
}

/// The JSON in the file at `path`, or `None` when it is missing, unreadable or not JSON.
pub(crate) fn read_json(path: &Path) -> Option<Value> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|t| parse_json(&t))
}

/// Writes `data` as two-space-indented JSON to `path` atomically.
pub(crate) fn write_json_atomic(path: &Path, data: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
    etag_write::write_atomic(path, text.as_bytes()).map_err(|e| e.to_string())
}

/// Blocks the thread for `ms` milliseconds.
pub(crate) fn sleep_ms(ms: u64) {
    std::thread::sleep(std::time::Duration::from_millis(ms));
}

/// Milliseconds since the Unix epoch.
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// A file time as milliseconds since the epoch (0 when unknown).
pub(crate) fn time_ms(t: std::io::Result<std::time::SystemTime>) -> f64 {
    t.ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

/// True when `pid` names a running process (one of another user counts).
/// Pids are recycled, so a reused pid reads as alive.
pub fn pid_alive(pid: i64) -> bool {
    #[cfg(unix)]
    {
        let Ok(raw) = i32::try_from(pid) else {
            return false;
        };
        let Some(pid) = rustix::process::Pid::from_raw(raw) else {
            return false;
        };
        match rustix::process::test_kill_process(pid) {
            Ok(()) => true,
            Err(e) => e == rustix::io::Errno::PERM,
        }
    }
    #[cfg(not(unix))]
    {
        // No signal-0 probe without `unsafe`; an entry's pid is trusted.
        pid > 0
    }
}

/// `bin`'s path on `PATH` (absolute entries only, as `@osdlc/detect-harness`
/// looks), or `None`.
pub(crate) fn which(bin: &str) -> Option<String> {
    detect_harness::which(
        bin,
        &detect_harness::process_env(),
        &detect_harness::Platform::current(),
    )
}

/// Whether `bin` is on `PATH`. Spawns nothing.
pub fn on_path(bin: &str) -> bool {
    which(bin).is_some()
}

/// The first `hex_chars` lowercase hex digits of the sha256 of `text`.
pub(crate) fn short_hash(text: &str, hex_chars: usize) -> String {
    let digest = Sha256::digest(text.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    hex[..hex_chars.min(hex.len())].to_string()
}

/// Whether a UTF-16 unit stays as is in a safe name.
fn safe_unit(u: u16) -> Option<char> {
    let c = char::from_u32(u32::from(u))?;
    (c.is_ascii_alphanumeric() || c == '_' || c == '-').then_some(c)
}

/// `text` with every UTF-16 unit outside `[A-Za-z0-9_-]` rewritten to `_`
/// (so a character outside the basic plane becomes `__`).
pub(crate) fn safe_name(text: &str) -> String {
    text.encode_utf16()
        .map(|u| safe_unit(u).unwrap_or('_'))
        .collect()
}

/// A collision-free stand-in for a session id where the id itself cannot go
/// (a tmux session name, a title tag, a file name): the id's first 12 UTF-16
/// units with anything outside `[A-Za-z0-9_-]` rewritten to `_`, then `-` and
/// the first `hash_chars` hex digits of the sha256 of the whole id.
pub fn session_id_slug(session_id: &str, hash_chars: usize) -> String {
    let head: String = session_id
        .encode_utf16()
        .take(12)
        .map(|u| safe_unit(u).unwrap_or('_'))
        .collect();
    format!("{head}-{}", short_hash(session_id, hash_chars))
}

/// `p` made absolute against the current directory.
fn absolute(p: &Path) -> PathBuf {
    if p.is_absolute() && !cfg!(windows) {
        p.to_path_buf()
    } else {
        std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf())
    }
}

/// The real path of `p`: symlinks in the part that exists resolved, the rest
/// re-attached.
pub(crate) fn real_resolve(p: &str) -> String {
    let abs = absolute(Path::new(p));
    Guard::std()
        .real_path(&abs)
        .unwrap_or(abs)
        .to_string_lossy()
        .into_owned()
}

/// Whether `a` and `b` are one place once symlinks are resolved.
pub(crate) fn same_path(a: &str, b: &str) -> bool {
    a == b || real_resolve(a) == real_resolve(b)
}

/// Whether `child` is `parent` or inside it, comparing real paths.
pub(crate) fn is_within(child: &str, parent: &str) -> bool {
    Guard::std()
        .contains(&absolute(Path::new(parent)), &absolute(Path::new(child)))
        .unwrap_or(false)
}

/// The length of `s` in UTF-16 units, as JavaScript counts a string.
pub(crate) fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The system temporary directory, as Node's `os.tmpdir()` gives it: without
/// a trailing separator (macOS's `TMPDIR` ends in `/`, Windows' temporary
/// path in `\`), except for a root such as `/` or `C:\`.
pub(crate) fn tmpdir() -> PathBuf {
    strip_trailing_separator(std::env::temp_dir())
}

fn strip_trailing_separator(dir: PathBuf) -> PathBuf {
    let text = dir.to_string_lossy();
    let trimmed = text.trim_end_matches(std::path::is_separator);
    let root = trimmed.is_empty() || (cfg!(windows) && trimmed.ends_with(':'));
    if root || trimmed.len() == text.len() {
        dir
    } else {
        PathBuf::from(trimmed)
    }
}

/// The home directory: `HOME` (or `USERPROFILE` on Windows), else `/`.
pub(crate) fn home_dir() -> PathBuf {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var)
        .filter(|v| !v.is_empty())
        .map_or_else(|| PathBuf::from("/"), PathBuf::from)
}

/// This process's uid, or `None` where there is none (Windows).
pub(crate) fn current_uid() -> Option<u32> {
    #[cfg(unix)]
    {
        Some(rustix::process::getuid().as_raw())
    }
    #[cfg(not(unix))]
    {
        None
    }
}

/// This machine's host name, or empty when it cannot be read.
pub(crate) fn hostname() -> String {
    #[cfg(unix)]
    {
        rustix::system::uname()
            .nodename()
            .to_string_lossy()
            .into_owned()
    }
    #[cfg(not(unix))]
    {
        std::env::var("COMPUTERNAME").unwrap_or_default()
    }
}

/// `value` as JavaScript's `String(value)` writes a JSON value.
pub(crate) fn js_string(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => js_number(n),
        Value::Array(items) => items
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// A JSON number as JavaScript writes it: `15`, not `15.0`.
pub(crate) fn js_number(n: &serde_json::Number) -> String {
    if let Some(i) = n.as_i64() {
        return i.to_string();
    }
    if let Some(u) = n.as_u64() {
        return u.to_string();
    }
    let f = n.as_f64().unwrap_or(0.0);
    if f.fract() == 0.0 && f.abs() < 1e21 {
        format!("{f:.0}")
    } else {
        f.to_string()
    }
}

/// Whether a JSON value is an integer, as `Number.isInteger` reads it.
pub(crate) fn as_integer(v: Option<&Value>) -> Option<i64> {
    let Value::Number(n) = v? else {
        return None;
    };
    if let Some(i) = n.as_i64() {
        return Some(i);
    }
    let f = n.as_f64()?;
    (f.fract() == 0.0 && f.abs() < 9.007_199_254_740_992e15).then_some(f as i64)
}

/// `p` made absolute against the current directory with `.` and `..`
/// folded as text and no trailing separator: Node's `path.resolve`.
pub(crate) fn resolve_lexical(p: &str) -> String {
    use std::path::Component;
    let joined = if Path::new(p).is_absolute() {
        PathBuf::from(p)
    } else {
        std::env::current_dir().unwrap_or_default().join(p)
    };
    let mut out = PathBuf::new();
    for c in joined.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out.to_string_lossy().into_owned()
}

/// A string as JavaScript's `Number(text)` reads it: trimmed, empty is 0,
/// decimal (with an exponent), `Infinity`, or `0x`/`0o`/`0b` integers; NaN
/// for anything else.
pub(crate) fn js_to_number(text: &str) -> f64 {
    let t = text.trim();
    if t.is_empty() {
        return 0.0;
    }
    let (sign, body) = match t.as_bytes()[0] {
        b'-' => (-1.0, &t[1..]),
        b'+' => (1.0, &t[1..]),
        _ => (1.0, t),
    };
    if body == "Infinity" {
        return sign * f64::INFINITY;
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(digits) = t.strip_prefix(prefix) {
            return u64::from_str_radix(digits, radix).map_or(f64::NAN, |n| n as f64);
        }
    }
    let decimal = !body.is_empty()
        && body
            .bytes()
            .all(|c| c.is_ascii_digit() || matches!(c, b'.' | b'e' | b'E' | b'+' | b'-'))
        && body
            .bytes()
            .next()
            .is_some_and(|c| c.is_ascii_digit() || c == b'.');
    if !decimal {
        return f64::NAN;
    }
    body.parse::<f64>().map_or(f64::NAN, |n| sign * n)
}

/// A number as JavaScript's `String(n)` writes it, for the integers and
/// short decimals pane ids are.
pub(crate) fn js_num_str(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if n == 0.0 {
        return "0".into();
    }
    if n.fract() == 0.0 && n.abs() < 1e21 {
        return format!("{n:.0}");
    }
    n.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_trailing_separator_is_dropped_but_a_root_is_kept() {
        assert_eq!(
            strip_trailing_separator("/var/T/".into()),
            PathBuf::from("/var/T")
        );
        assert_eq!(
            strip_trailing_separator("/tmp".into()),
            PathBuf::from("/tmp")
        );
        assert_eq!(strip_trailing_separator("/".into()), PathBuf::from("/"));
    }
}
