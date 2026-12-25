//! The process scan: which running processes carry a session tag. It reads
//! each process's environment (Linux `/proc/<pid>/environ`, macOS `ps -E`)
//! and keeps only the session and task tags. Other platforms report "could
//! not tell".

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use command_seam::{CommandRunner, RunOptions, SpawnRunner, args, which_absolute};
use regex::Regex;
use serde::{Deserialize, Serialize};

use super::env::TASK_ENV_VAR;
use crate::envelope::{SESSION_ENV_VAR, legacy_name, read_tag};
use crate::js;
use crate::platform::Platform;

/// A running process that carries a session tag.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaggedProcess {
    /// Its pid.
    pub pid: u32,
    /// The session id it carries.
    pub session_id: String,
    /// The task it carries; `None` when the tag is unset or empty.
    pub task: Option<String>,
}

/// The patterns for a tag under its `OBSERVE_*` and legacy `SDLC_*` names,
/// for `ps -E` text, which joins the environment with spaces.
struct TagPatterns {
    current: Regex,
    legacy: Regex,
}

impl TagPatterns {
    fn new(name: &str) -> Self {
        let pattern = |n: &str| {
            #[allow(clippy::unwrap_used, reason = "a fixed pattern")]
            Regex::new(&format!(
                "(?:^|[{ws}]){}=([^{ws}]*)",
                regex::escape(n),
                ws = js::WS
            ))
            .unwrap()
        };
        Self {
            current: pattern(name),
            legacy: pattern(&legacy_name(name)),
        }
    }

    /// The tag's value in `environment`; `None` when neither name is set.
    /// When the two differ the legacy one wins, as in `read_tag`.
    fn value<'a>(&self, environment: &'a str) -> Option<&'a str> {
        let find = |re: &Regex| {
            re.captures(environment)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str())
        };
        let old = find(&self.legacy);
        let value = find(&self.current);
        match old {
            Some(o) if Some(o) != value => Some(o),
            _ => value,
        }
    }
}

static SESSION_TAGS: LazyLock<TagPatterns> = LazyLock::new(|| TagPatterns::new(SESSION_ENV_VAR));
static TASK_TAGS: LazyLock<TagPatterns> = LazyLock::new(|| TagPatterns::new(TASK_ENV_VAR));
static PS_LINE: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used, reason = "a fixed pattern")]
    Regex::new(&format!(
        r"^[{ws}]*([0-9]+) ([^\n\r\x{{2028}}\x{{2029}}]*)$",
        ws = js::WS
    ))
    .unwrap()
});

/// Whether `text` carries a non-empty session tag under either name.
fn has_session_tag(text: &str) -> bool {
    SESSION_TAGS.value(text).is_some_and(|v| !v.is_empty())
}

/// Reads the tags from a process's environment only. An empty session tag
/// counts as no tag, and an empty task tag as no task.
fn tagged(pid: u32, environment: &str) -> Option<TaggedProcess> {
    let session_id = SESSION_TAGS.value(environment).filter(|v| !v.is_empty())?;
    Some(TaggedProcess {
        pid,
        session_id: session_id.to_string(),
        task: TASK_TAGS
            .value(environment)
            .filter(|v| !v.is_empty())
            .map(str::to_string),
    })
}

/// Reads the tags from a NUL-separated `/proc/<pid>/environ`. Each entry is
/// one exact `NAME=value`, so a tag is looked up by name, and text inside
/// another variable's value (`CMD=run OBSERVE_SESSION=x`) is never a tag.
fn tagged_environ(pid: u32, environ: &str) -> Option<TaggedProcess> {
    let mut env: HashMap<String, String> = HashMap::new();
    for entry in environ.split('\0') {
        if let Some(eq) = entry.find('=').filter(|&eq| eq > 0) {
            env.insert(entry[..eq].to_string(), entry[eq + 1..].to_string());
        }
    }
    let session_id = read_tag(&env, SESSION_ENV_VAR).filter(|v| !v.is_empty())?;
    Some(TaggedProcess {
        pid,
        session_id,
        task: read_tag(&env, TASK_ENV_VAR).filter(|v| !v.is_empty()),
    })
}

/// `pid -> rest of line` for `ps -o pid=,command=` output, in first-seen
/// order; a repeated pid keeps its place and takes the later line.
fn ps_lines(stdout: &str) -> Vec<(u32, &str)> {
    let mut lines: Vec<(u32, &str)> = Vec::new();
    for line in stdout.split('\n') {
        let Some(c) = PS_LINE.captures(line) else {
            continue;
        };
        let (Some(pid), Some(rest)) = (c.get(1), c.get(2)) else {
            continue;
        };
        let Ok(pid) = pid.as_str().parse::<u32>() else {
            continue;
        };
        match lines.iter_mut().find(|(p, _)| *p == pid) {
            Some(slot) => slot.1 = rest.as_str(),
            None => lines.push((pid, rest.as_str())),
        }
    }
    lines
}

/// Parses `ps -axww -E -o pid=,command=` output, given the plain command
/// lines of (at least) the pids that carry a tag. Each `-E` line is the
/// command line plus the environment, so only the part after the command
/// line is read. A process whose arguments contain `OBSERVE_SESSION=` is not
/// taken as tagged.
///
/// `None` means "could not tell": a tagged pid is still running but its
/// command line no longer matches (it re-exec'd between the two snapshots).
/// A pid missing from `without_env` has exited and is skipped.
///
/// Internal in the TypeScript twin; public here so the conformance suite can
/// run it.
pub fn parse_ps_environment(with_env: &str, without_env: &str) -> Option<Vec<TaggedProcess>> {
    let commands = ps_lines(without_env);
    let mut found = Vec::new();
    for (pid, line) in ps_lines(with_env) {
        let Some((_, command)) = commands.iter().find(|(p, _)| *p == pid) else {
            continue;
        };
        let Some(environment) = line.strip_prefix(command) else {
            if has_session_tag(line) {
                return None;
            }
            continue;
        };
        found.extend(tagged(pid, environment));
    }
    Some(found)
}

/// The pids of `ps -E` lines that contain a session tag anywhere. A quick
/// filter before the second `ps`.
fn candidate_pids(with_env: &str) -> Vec<u32> {
    ps_lines(with_env)
        .into_iter()
        .filter(|(_, line)| has_session_tag(line))
        .map(|(pid, _)| pid)
        .collect()
}

fn scan_proc(proc_dir: &Path) -> Option<Vec<TaggedProcess>> {
    let names = fs::read_dir(proc_dir).ok()?;
    scan_entries(proc_dir, names.map(|entry| entry.map(|e| e.file_name())))
}

/// [`scan_proc`] over the names in `proc_dir`. `None` when a name could not
/// be read: the names after it are lost, and with them any session they hold.
fn scan_entries(
    proc_dir: &Path,
    names: impl Iterator<Item = io::Result<OsString>>,
) -> Option<Vec<TaggedProcess>> {
    let mut found = Vec::new();
    for name in names {
        let name = name.ok()?;
        let Some(name) = name.to_str() else { continue };
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(pid) = name.parse::<u32>() else {
            continue;
        };
        // Exited, or owned by another user.
        let Ok(bytes) = fs::read(proc_dir.join(name).join("environ")) else {
            continue;
        };
        found.extend(tagged_environ(pid, &String::from_utf8_lossy(&bytes)));
    }
    Some(found)
}

/// Whether [`scan_tagged_processes`] can read process environments on
/// `platform`: Linux and macOS.
pub fn process_scan_supported(platform: Platform) -> bool {
    matches!(platform, Platform::Linux | Platform::MacOs)
}

/// Where [`scan_tagged_processes`] looks.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct ScanOptions {
    /// The platform to scan as; `None` for this one.
    pub platform: Option<Platform>,
    /// The `/proc` directory to read on Linux; `None` for `/proc`.
    pub proc_dir: Option<PathBuf>,
}

impl ScanOptions {
    /// These options with the platform set.
    #[must_use]
    pub fn platform(mut self, platform: Platform) -> Self {
        self.platform = Some(platform);
        self
    }

    /// These options with the `/proc` directory set.
    #[must_use]
    pub fn proc_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.proc_dir = Some(dir.into());
        self
    }
}

/// Running processes tagged by a launcher ([`session_env`](super::session_env)),
/// found by reading each process's environment. Read-only. On macOS it runs
/// `ps` through `runner` (`ps -axww -E`, then `ps -p` for the tagged pids). On
/// Linux it reads the `/proc` directory and does not use `runner`. Only the
/// same user's processes are visible.
///
/// `None` means the scan could not run (unsupported platform, `ps` failed or
/// never exited, `/proc` unreadable). That is "could not tell", which differs
/// from an empty list, "none running".
pub fn scan_tagged_processes(
    runner: &(impl CommandRunner + ?Sized),
    opts: &ScanOptions,
) -> Option<Vec<TaggedProcess>> {
    let platform = opts.platform.unwrap_or_else(Platform::current);
    if !process_scan_supported(platform) {
        return None;
    }
    if platform == Platform::Linux {
        return scan_proc(opts.proc_dir.as_deref().unwrap_or(Path::new("/proc")));
    }
    // `ps -E` appends the environment to each command line. It leaves it out
    // for other users' processes and SIP-protected system binaries.
    let in_root = RunOptions::in_dir("/");
    let with_env = runner.run(&args(["-axww", "-E", "-o", "pid=,command="]), &in_root);
    if with_env.exit_code() != Some(0) {
        return None;
    }
    let with_env_text = with_env.stdout_lossy();
    // Read the plain command lines only for the pids that carry a tag, to
    // split each command from its environment.
    let pids = candidate_pids(&with_env_text);
    if pids.is_empty() {
        return Some(Vec::new());
    }
    let list = pids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let without_env = runner.run(
        &args(["-ww", "-p", list.as_str(), "-o", "pid=,command="]),
        &in_root,
    );
    let without_env_text = without_env.stdout_lossy();
    // `ps -p` exits 1 when none of the pids is left: they all exited, so none
    // is running. A run that never exited has no exit code and tells nothing.
    match without_env.exit_code() {
        Some(0) => {}
        Some(1) if js::js_trim(&without_env_text).is_empty() => {}
        _ => return None,
    }
    parse_ps_environment(&with_env_text, &without_env_text)
}

/// The ids of running sessions: one [`scan_tagged_processes`] with the
/// system `ps`, found only on an absolute `PATH` entry. `None` when the scan
/// could not run.
pub fn live_session_ids() -> Option<HashSet<String>> {
    let path = std::env::var_os("PATH");
    let runner = match which_absolute("ps", path.as_deref()) {
        Some(ps) => SpawnRunner::new(ps),
        // Linux reads /proc and never runs `ps`.
        None if Platform::current() == Platform::Linux => SpawnRunner::new("ps"),
        None => return None,
    };
    let found = scan_tagged_processes(&runner, &ScanOptions::default())?;
    Some(found.into_iter().map(|p| p.session_id).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_that_cannot_be_read_makes_the_scan_untold() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("7")).unwrap();
        fs::write(dir.path().join("7/environ"), "OBSERVE_SESSION=s-7\0").unwrap();
        let name = || Ok(OsString::from("7"));
        let found = scan_entries(dir.path(), [name()].into_iter()).unwrap();
        assert_eq!(found[0].session_id, "s-7");
        let names = [name(), Err(io::Error::other("readdir failed"))];
        assert_eq!(scan_entries(dir.path(), names.into_iter()), None);
    }
}
