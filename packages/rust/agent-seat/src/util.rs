//! Small private helpers the hosts share, plus the session-id slug the
//! public name builders are made of.

use std::ffi::OsString;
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
    serde_json::from_str(text).ok()
}

/// The text of the file at `path`, or `None` when it cannot be read. A byte
/// sequence that is not UTF-8 becomes U+FFFD, as Node reads a file as text:
/// one such byte does not hide the rest.
pub(crate) fn read_text(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The JSON in the file at `path`, or `None` when it is missing, unreadable or not JSON.
pub(crate) fn read_json(path: &Path) -> Option<Value> {
    parse_json(&read_text(path)?)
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
/// Pids are recycled, so a reused pid reads as alive. Zero and a negative
/// number name no process.
pub fn pid_alive(pid: i64) -> bool {
    #[cfg(unix)]
    {
        // `kill` reads zero and a negative number as a group of processes.
        let Some(raw) = i32::try_from(pid).ok().filter(|raw| *raw > 0) else {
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

/// `text` on one line: each run of control characters becomes a space, and
/// spaces at the ends go.
pub(crate) fn one_line(text: &str) -> String {
    let mut out = String::new();
    let mut in_run = false;
    for c in text.chars() {
        let control = c.is_control();
        if !control {
            out.push(c);
        } else if !in_run {
            out.push(' ');
        }
        in_run = control;
    }
    out.trim_matches(' ').to_string()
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
/// re-attached. `p` made absolute and otherwise as given when it is or leads
/// to a path too long for the operating system.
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

/// The folder a command that is about no folder runs in: the system
/// temporary directory, or, except on Windows, `/` when that is not a folder
/// this process can enter, where nothing would start.
pub(crate) fn tmpdir() -> PathBuf {
    let dir = if cfg!(windows) {
        strip_trailing_separator(std::env::temp_dir())
    } else {
        temp_dir_of(|name| std::env::var_os(name))
    };
    if cfg!(windows) || can_enter(&dir) {
        dir
    } else {
        PathBuf::from("/")
    }
}

/// The temporary directory on a POSIX system, as Node's `os.tmpdir()` gives
/// it: the first of `TMPDIR`, `TMP` and `TEMP` that is set and not empty,
/// else `/tmp`, without a trailing `/` (macOS's `TMPDIR` has one).
fn temp_dir_of(var: impl Fn(&str) -> Option<OsString>) -> PathBuf {
    ["TMPDIR", "TMP", "TEMP"]
        .into_iter()
        .filter_map(var)
        .find(|v| !v.is_empty())
        .map_or_else(
            || PathBuf::from("/tmp"),
            |v| strip_trailing_separator(PathBuf::from(v)),
        )
}

/// Whether `dir` is a folder this process can enter: looking up `.` in it
/// needs that.
fn can_enter(dir: &Path) -> bool {
    std::fs::metadata(dir.join(".")).is_ok_and(|m| m.is_dir())
}

/// `dir` without a trailing separator, except for a root such as `/` or
/// `C:\`.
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

/// The home directory: `HOME` (`USERPROFILE` on Windows), else, when that is
/// not set, the one the system has on record for the user. `/` when that
/// leaves none or an empty one.
pub(crate) fn home_dir() -> PathBuf {
    std::env::home_dir()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or_else(|| PathBuf::from("/"))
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
            // `from_str_radix` also takes a sign, which `Number` does not.
            return u64::from_str_radix(digits, radix)
                .ok()
                .filter(|_| !digits.starts_with('+'))
                .map_or(f64::NAN, |n| n as f64);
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

    #[test]
    fn the_temporary_directory_is_the_first_variable_that_names_one() {
        let of = |vars: &[(&str, &str)]| {
            temp_dir_of(|name| {
                let (_, value) = vars.iter().find(|(n, _)| *n == name)?;
                Some(OsString::from(value))
            })
        };
        assert_eq!(of(&[]), PathBuf::from("/tmp"));
        assert_eq!(of(&[("TMPDIR", "/var/T/")]), PathBuf::from("/var/T"));
        assert_eq!(
            of(&[("TMPDIR", ""), ("TMP", "/t"), ("TEMP", "/u")]),
            PathBuf::from("/t")
        );
        assert_eq!(of(&[("TEMP", "/u")]), PathBuf::from("/u"));
        assert_eq!(of(&[("TMPDIR", "")]), PathBuf::from("/tmp"));
    }

    #[cfg(unix)]
    #[test]
    fn only_a_folder_that_is_there_can_be_entered() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert!(can_enter(dir.path()));
        assert!(!can_enter(&dir.path().join("gone")));
        let file = dir.path().join("file");
        std::fs::write(&file, "x").expect("write");
        assert!(!can_enter(&file));
        // Root enters any folder, so ask only when the mode counts.
        use std::os::unix::fs::PermissionsExt;
        let shut = dir.path().join("shut");
        std::fs::create_dir(&shut).expect("mkdir");
        std::fs::set_permissions(&shut, std::fs::Permissions::from_mode(0o600)).expect("chmod");
        if current_uid() != Some(0) {
            assert!(!can_enter(&shut));
        }
    }

    /// Holds the test's name in the process [`in_a_process`] starts.
    #[cfg(unix)]
    const ALONE: &str = "AGENT_SEAT_TEST_ALONE";

    /// Runs the test `name` of this module again in a process of its own, so
    /// that it can have another environment, and tells whether this is that
    /// process.
    #[cfg(unix)]
    fn in_a_process(name: &str, env: impl FnOnce(&mut std::process::Command)) -> bool {
        if std::env::var(ALONE).is_ok_and(|v| v == name) {
            return true;
        }
        let mut command = std::process::Command::new(std::env::current_exe().expect("this test"));
        command
            .args(["--exact", &format!("util::tests::{name}")])
            .env(ALONE, name);
        env(&mut command);
        let out = command.output().expect("the test runs");
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success() && stdout.contains("1 passed"),
            "{}\n{stdout}\n{}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        );
        false
    }

    #[cfg(unix)]
    #[test]
    fn with_no_temporary_directory_a_command_runs_in_the_root() {
        use command_seam::CommandResult;
        use command_seam::testing::FakeRunner;
        use std::sync::Arc;

        let name = "with_no_temporary_directory_a_command_runs_in_the_root";
        if !in_a_process(name, |c| {
            c.env("TMPDIR", "/no/such/folder");
        }) {
            return;
        }
        let ps = Arc::new(FakeRunner::from_fn(|_, _| Some(CommandResult::exited(0))));
        let listing = crate::list_harness_processes(
            &[],
            &crate::ListHarnessProcessesOptions {
                ps: Some(ps.clone()),
                platform: Some(crate::Platform::Linux),
                ..Default::default()
            },
        );
        assert!(listing.complete);
        let ran_in: Vec<_> = ps.calls().into_iter().map(|c| c.opts.cwd).collect();
        assert_eq!(ran_in, [Some(PathBuf::from("/"))]);
    }

    #[cfg(unix)]
    #[test]
    fn the_home_directory_is_known_without_the_variable() {
        let name = "the_home_directory_is_known_without_the_variable";
        if !in_a_process(name, |c| {
            c.env_remove("HOME");
        }) {
            return;
        }
        // `~name` in a shell is what the system has on record.
        let sh = |script: &str| {
            let out = std::process::Command::new("sh")
                .args(["-c", script])
                .output();
            String::from_utf8_lossy(&out.expect("sh runs").stdout)
                .trim()
                .to_string()
        };
        let user = sh("id -un");
        let home = sh(&format!("echo ~{user}"));
        if !home.starts_with('~') {
            assert_eq!(home_dir(), PathBuf::from(home));
        }
    }

    #[test]
    fn a_pid_that_is_not_positive_is_no_process() {
        assert!(pid_alive(i64::from(std::process::id())));
        for pid in [0, -1, -i64::from(std::process::id()), i64::MIN] {
            assert!(!pid_alive(pid), "{pid}");
        }
        // Windows trusts any positive number.
        #[cfg(unix)]
        assert!(!pid_alive(i64::MAX));
    }

    #[test]
    fn a_file_that_is_not_utf8_is_still_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("f.json");
        std::fs::write(&path, b"{\"a\":\"x\xffy\"}").expect("write");
        assert_eq!(read_text(&path).as_deref(), Some("{\"a\":\"x\u{fffd}y\"}"));
        assert_eq!(
            read_json(&path),
            Some(serde_json::json!({ "a": "x\u{fffd}y" }))
        );
        assert_eq!(read_text(&dir.path().join("gone")), None);
    }

    #[test]
    fn a_sign_inside_a_hex_number_is_not_a_number() {
        assert_eq!(js_to_number("0x1f"), 31.0);
        assert!(js_to_number("0x+5").is_nan());
        assert!(js_to_number("0x").is_nan());
    }
}
