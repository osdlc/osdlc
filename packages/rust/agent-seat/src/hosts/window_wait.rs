//! The `window` host's wait ([`WaitRequest`]). The host opens a window through
//! another app and gets no handle on it, so the window's own shell line
//! reports back through two files in a folder made for that one wait: `pid`,
//! the shell that runs the command, and `exit`, the command's exit status once
//! it has ended.

use std::collections::BTreeSet;
use std::fs::DirBuilder;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use command_seam::{ran, shell_quote};

use crate::codex::{Clock, Sleep};
use crate::contract::{WAIT_TIMEOUT_EXIT, WaitRequest};
use crate::hosts::{opts, resolve_runner, run, stdout, strs};
use crate::util::{now_ms, pid_alive, read_text, sleep_ms, tmpdir};

/// How long the wait pauses between looks at the folder.
const POLL_MS: u64 = 500;
/// How long the command has to end after a hangup, at the deadline, before it
/// is killed.
const HANGUP_GRACE_MS: i64 = 3_000;
/// The pause between looks during that time.
const GRACE_POLL_MS: u64 = 100;

/// `shell_command` as a line that reports to `dir`, for a POSIX shell. It runs
/// in a subshell, not under `sh -c`, so a harness that is an alias or a
/// function of the person's shell still runs. The subshell outlives the
/// signals that end the command (Ctrl-C, or the hangup of a closed window), so
/// it can still write the status. When `dir` is gone the command does not
/// start.
pub fn window_wait_command(shell_command: &str, dir: &Path) -> String {
    let file = |name: &str| shell_quote(&dir.join(name).to_string_lossy());
    // `$PPID` of a child is the subshell; its own `$$` is the shell around it.
    format!(
        "( trap : HUP INT QUIT TERM; sh -c 'echo $PPID' > {} && {shell_command}; echo $? > {} )",
        file("pid"),
        file("exit"),
    )
}

/// The pause and the clock of a wait; tests replace them.
#[derive(Default)]
pub(crate) struct WaitClock {
    pub(crate) sleep: Option<Sleep>,
    pub(crate) now: Option<Clock>,
}

impl WaitClock {
    fn sleep(&self, ms: u64) {
        match &self.sleep {
            Some(f) => f(ms),
            None => sleep_ms(ms),
        }
    }

    fn now(&self) -> i64 {
        self.now.as_ref().map_or_else(now_ms, |f| f())
    }
}

/// A folder only this user can read, for one wait; removed with this value.
pub(crate) struct WaitDir(PathBuf);

impl WaitDir {
    pub(crate) fn make() -> io::Result<Self> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let mut builder = DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        loop {
            let path = Path::new(&tmpdir()).join(format!(
                "agent-seat-window-{}-{}-{}",
                std::process::id(),
                now_ms(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            // It fails for a path that exists, so the folder is never another's.
            match builder.create(&path) {
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                made => return made.map(|()| Self(path)),
            }
        }
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }

    /// The number a line of the window wrote, or `None` while it is not there
    /// in full.
    fn number(&self, name: &str) -> Option<i32> {
        let text = read_text(&self.0.join(name))?;
        let digits = text.strip_suffix('\n')?;
        digits
            .bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| digits.parse().ok())
            .flatten()
    }

    fn remove(&self) {
        // What stays is left for the system to clear, with the rest of its
        // temp folder.
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl Drop for WaitDir {
    fn drop(&mut self) {
        self.remove();
    }
}

fn alive(pid: i32) -> bool {
    pid_alive(i64::from(pid))
}

/// The processes under `root` in the process table, without it; none when the
/// table cannot be read.
fn descendants(root: i32) -> BTreeSet<i32> {
    let ps = resolve_runner("ps", None);
    let res = run(
        &*ps,
        &strs(["-A", "-o", "pid=,ppid="]),
        &opts(tmpdir(), 15_000),
    );
    let text = if ran(&res) {
        stdout(&res)
    } else {
        String::new()
    };
    let rows: Vec<(i32, i32)> = text
        .lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            Some((words.next()?.parse().ok()?, words.next()?.parse().ok()?))
        })
        .collect();
    let mut found = BTreeSet::from([root]);
    // A table can list a child before its parent, so go over it until nothing
    // is added.
    let mut before = 0;
    while before != found.len() {
        before = found.len();
        for (pid, ppid) in &rows {
            if found.contains(ppid) {
                found.insert(*pid);
            }
        }
    }
    found.remove(&root);
    found
}

#[derive(Clone, Copy)]
enum Stop {
    Hangup,
    Kill,
}

/// Signals each process; one that has ended is passed over.
fn signal(pids: impl IntoIterator<Item = i32>, stop: Stop) {
    #[cfg(unix)]
    for pid in pids {
        use rustix::process::{Pid, Signal, kill_process};
        let name = match stop {
            Stop::Hangup => Signal::HUP,
            Stop::Kill => Signal::KILL,
        };
        // Zero and a negative number would name a group of processes.
        if let Some(pid) = Some(pid).filter(|p| *p > 0).and_then(Pid::from_raw) {
            let _ = kill_process(pid, name);
        }
    }
    #[cfg(not(unix))]
    let _ = (pids.into_iter().count(), stop);
}

/// Ends the command of the window reporting to `dir`: a hangup, as closing the
/// window sends, and a kill for what is left after [`HANGUP_GRACE_MS`]. The
/// window itself stays. A window that has not started its command never will,
/// since the folder it reports to goes.
fn stop_command(dir: &WaitDir, clock: &WaitClock) {
    let Some(shell) = dir.number("pid") else {
        dir.remove();
        return;
    };
    let running = descendants(shell);
    signal(running.iter().copied(), Stop::Hangup);
    let until = clock.now().saturating_add(HANGUP_GRACE_MS);
    // The subshell has ended once it has reported; until then it may be about
    // to start the command.
    let open = || dir.number("exit").is_none() && alive(shell);
    while (open() || running.iter().any(|p| alive(*p))) && clock.now() < until {
        clock.sleep(GRACE_POLL_MS);
    }
    let left = running.into_iter().filter(|p| alive(*p));
    let left: BTreeSet<i32> = left.chain(descendants(shell)).collect();
    // The subshell first, so that it starts nothing more.
    signal(open().then_some(shell), Stop::Kill);
    signal(left, Stop::Kill);
}

/// Holds until the command of the window reporting to `dir` ends, and returns
/// its exit status. A window whose shell was killed before it could report
/// gives 1. At `wait.timeout_ms` the command is stopped and
/// [`WAIT_TIMEOUT_EXIT`] comes back.
pub(crate) fn wait_for_window(dir: &WaitDir, wait: &WaitRequest, clock: &WaitClock) -> i32 {
    let deadline = wait
        .timeout_ms
        .map(|t| clock.now().saturating_add_unsigned(t));
    loop {
        // Asked before the status is read: a shell that ended after reporting
        // is then not "killed".
        let gone = dir.number("pid").is_some_and(|shell| !alive(shell));
        if let Some(status) = dir.number("exit") {
            return status;
        }
        if gone {
            return 1;
        }
        let left = deadline.map(|d| d.saturating_sub(clock.now()));
        if left.is_some_and(|l| l <= 0) {
            stop_command(dir, clock);
            if let Some(f) = &wait.on_deadline {
                f();
            }
            return WAIT_TIMEOUT_EXIT;
        }
        let left = left.and_then(|l| u64::try_from(l).ok());
        clock.sleep(left.map_or(POLL_MS, |l| l.min(POLL_MS)));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::sync::Arc;
    use std::sync::atomic::AtomicU32;
    use std::time::{Duration, Instant};

    use super::*;
    use crate::contract::{CommandRequest, HostError, TerminalPart};
    use crate::hosts::window::{WindowOpener, WindowOptions, make_window_host};

    /// A window stand-in: a shell in the background, with no terminal and no
    /// tie to this process. `before` runs in it first.
    struct Background {
        before: &'static str,
    }

    impl WindowOpener for Background {
        fn available(&self) -> bool {
            true
        }
        fn argv(&self, line: &str, _: &CommandRequest) -> Vec<String> {
            let open = "(sh -c \"$1\" &) </dev/null >/dev/null 2>&1";
            let mut argv = strs(["sh", "-c", open, "open"]);
            argv.push(format!("{}{line}", self.before));
            argv
        }
    }

    fn launch(
        cwd: &Path,
        script: &str,
        wait: WaitRequest,
        before: &'static str,
    ) -> Result<i32, HostError> {
        make_window_host(WindowOptions {
            opener: Some(Arc::new(Background { before })),
            ..Default::default()
        })
        .terminal(&CommandRequest {
            cwd: cwd.to_string_lossy().into_owned(),
            argv: strs(["sh", "-c", script]),
            title: "t".into(),
            wait: Some(wait),
            ..Default::default()
        })
    }

    fn within(timeout_ms: u64) -> WaitRequest {
        WaitRequest {
            timeout_ms: Some(timeout_ms),
            ..Default::default()
        }
    }

    #[test]
    fn a_wait_returns_the_commands_own_exit_code() {
        let dir = tempfile::tempdir().expect("tempdir");
        let code = launch(dir.path(), "sleep 0.7; exit 7", WaitRequest::default(), "");
        assert_eq!(code.ok(), Some(7));
        let code = launch(dir.path(), "kill -HUP $$", WaitRequest::default(), "");
        assert_eq!(code.ok(), Some(129));
    }

    #[test]
    fn a_window_killed_outright_ends_the_wait() {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = "kill -KILL $PPID; sleep 0.2";
        let code = launch(dir.path(), script, within(20_000), "");
        assert_eq!(code.ok(), Some(1));
    }

    #[test]
    fn at_the_deadline_the_command_and_its_children_are_stopped() {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = "trap '' HUP; (echo $PPID > child; sleep 6; echo late > late) & sleep 6; echo late > late";
        let calls = Arc::new(AtomicU32::new(0));
        let seen = calls.clone();
        let wait = WaitRequest {
            on_deadline: Some(Arc::new(move || {
                seen.fetch_add(1, Ordering::Relaxed);
            })),
            ..within(800)
        };
        let from = Instant::now();
        let code = launch(dir.path(), script, wait, "");
        assert_eq!(code.ok(), Some(WAIT_TIMEOUT_EXIT));
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        assert!(dir.path().join("child").exists(), "the command had started");
        // Past the time either would have written.
        std::thread::sleep(Duration::from_millis(6_500).saturating_sub(from.elapsed()));
        assert!(!dir.path().join("late").exists());
    }

    #[test]
    fn a_window_that_starts_after_the_deadline_does_not_run_the_command() {
        let dir = tempfile::tempdir().expect("tempdir");
        let code = launch(dir.path(), "echo ran > ran", within(100), "sleep 1; ");
        assert_eq!(code.ok(), Some(WAIT_TIMEOUT_EXIT));
        std::thread::sleep(Duration::from_millis(1_500));
        assert!(!dir.path().join("ran").exists());
    }

    #[test]
    fn a_wait_folder_is_private_and_goes_with_the_wait() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = WaitDir::make().expect("a folder");
        let path = dir.path().to_path_buf();
        let mode = fs::metadata(&path).expect("metadata").permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        fs::write(path.join("exit"), "12").expect("write");
        assert_eq!(dir.number("exit"), None, "not written in full");
        fs::write(path.join("exit"), "12\n").expect("write");
        assert_eq!(dir.number("exit"), Some(12));
        drop(dir);
        assert!(!path.exists());
    }
}
