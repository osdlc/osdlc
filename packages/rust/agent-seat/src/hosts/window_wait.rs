//! The `window` host's wait ([`WaitRequest`]). The host opens a window through
//! another app and gets no handle on it, so the window's own shell line
//! reports back through two files in a folder made for that one wait: `pid`,
//! the shell that runs the command, and `exit`, the command's exit status once
//! it has ended.

use std::collections::BTreeSet;
use std::fs::DirBuilder;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use command_seam::{ran, shell_quote};

use crate::codex::{Clock, Sleep};
use crate::contract::{HostError, WAIT_TIMEOUT_EXIT, WaitRequest};
use crate::hosts::{opts, resolve_runner, run, stdout, strs};
use crate::util::{now_ms, pid_alive, read_text, sleep_ms, tmpdir};

/// How long the wait pauses between looks at the folder.
const POLL_MS: u64 = 500;
/// How long the command has to end after a hangup, at the deadline, before it
/// is killed.
const HANGUP_GRACE_MS: i64 = 3_000;
/// How long a process table that cannot be read is tried again.
const TABLE_RETRY_MS: i64 = 3_000;
/// The pause between looks during either.
const GRACE_POLL_MS: u64 = 100;

/// `shell_command` as a line that reports to `dir`, for a POSIX shell. It runs
/// in a subshell, not under `sh -c`, so a harness that is an alias or a
/// function of the person's shell still runs. The subshell outlives the
/// signals that end the command (Ctrl-C, or the hangup of a closed window), so
/// it can still write the status. When `dir` is gone the command does not
/// start: the look at `pid` after writing it is for a `dir` that went while it
/// was being written.
pub fn window_wait_command(shell_command: &str, dir: &Path) -> String {
    let file = |name: &str| shell_quote(&dir.join(name).to_string_lossy());
    // `$PPID` of a child is the subshell; its own `$$` is the shell around it.
    let (pid, exit) = (file("pid"), file("exit"));
    format!(
        "( trap : HUP INT QUIT TERM; sh -c 'echo $PPID' > {pid} && [ -e {pid} ] && {shell_command}; echo $? > {exit} )"
    )
}

/// Every process with its parent, or `None` when they cannot be read.
type ReadTable = Arc<dyn Fn() -> Option<Vec<(i32, i32)>> + Send + Sync>;

/// Sends a signal, and says whether that was refused, as [`signal`] does.
type SendSignal = Arc<dyn Fn(i32, Stop) -> bool + Send + Sync>;

/// What a wait asks of the system; tests replace it.
#[derive(Default)]
pub(crate) struct WaitClock {
    pub(crate) sleep: Option<Sleep>,
    pub(crate) now: Option<Clock>,
    pub(crate) table: Option<ReadTable>,
    pub(crate) signal: Option<SendSignal>,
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

    /// Signals each process, and returns those this user may not signal.
    fn signal(&self, pids: impl IntoIterator<Item = i32>, stop: Stop) -> Vec<i32> {
        let send = |pid: &i32| match &self.signal {
            Some(f) => f(*pid, stop),
            None => signal(*pid, stop),
        };
        pids.into_iter().filter(send).collect()
    }

    /// The processes under `root`, without it; `None` when the table cannot be
    /// read.
    fn descendants(&self, root: i32) -> Option<BTreeSet<i32>> {
        let rows = match &self.table {
            Some(f) => f(),
            None => read_table(),
        }?;
        let mut found = BTreeSet::from([root]);
        // A table can list a child before its parent, so go over it until
        // nothing is added.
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
        Some(found)
    }

    /// [`WaitClock::descendants`] of the window's `shell`, trying again for
    /// [`TABLE_RETRY_MS`]; none when the shell has ended.
    ///
    /// # Errors
    ///
    /// When the table cannot be read and the shell runs on, since what it runs
    /// is then unknown.
    fn find_command(&self, shell: i32) -> Result<BTreeSet<i32>, HostError> {
        let until = self.now().saturating_add(TABLE_RETRY_MS);
        loop {
            if let Some(found) = self.descendants(shell) {
                return Ok(found);
            }
            if !alive(shell) {
                return Ok(BTreeSet::new());
            }
            if self.now() >= until {
                return Err(HostError::launch(format!(
                    "the wait reached its deadline, but the process table could not be read, so what runs under the window's shell (pid {shell}) was not stopped"
                )));
            }
            self.sleep(GRACE_POLL_MS);
        }
    }
}

/// A folder only this user can read, for one wait; removed with this value.
pub(crate) struct WaitDir(PathBuf);

impl WaitDir {
    pub(crate) fn make() -> io::Result<Self> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        #[cfg_attr(not(unix), expect(unused_mut, reason = "only Unix sets a mode"))]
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

    /// Takes the folder away from a window that has not reported, so that it
    /// does not start its command, and returns the shell of one that did just
    /// before. The folder is moved, not removed: the shell looks for its `pid`
    /// after writing it, so one that found it there has left it to be read
    /// here.
    fn close(&self) -> Option<i32> {
        let mut moved = self.0.clone().into_os_string();
        moved.push("-ended");
        std::fs::rename(&self.0, &moved).ok()?;
        Self(moved.into()).number("pid")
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

fn read_table() -> Option<Vec<(i32, i32)>> {
    let ps = resolve_runner("ps", None);
    let res = run(
        &*ps,
        &strs(["-A", "-o", "pid=,ppid="]),
        &opts(tmpdir(), 15_000),
    );
    ran(&res).then(|| {
        stdout(&res)
            .lines()
            .filter_map(|line| {
                let mut words = line.split_whitespace();
                Some((words.next()?.parse().ok()?, words.next()?.parse().ok()?))
            })
            .collect()
    })
}

#[derive(Clone, Copy)]
pub(crate) enum Stop {
    Hangup,
    Kill,
}

/// Signals a process, and says whether this user may not signal it. One that
/// has ended is passed over.
fn signal(pid: i32, stop: Stop) -> bool {
    #[cfg(unix)]
    {
        use rustix::process::{Pid, Signal, kill_process};
        let name = match stop {
            Stop::Hangup => Signal::HUP,
            Stop::Kill => Signal::KILL,
        };
        // Zero and a negative number would name a group of processes.
        Some(pid)
            .filter(|p| *p > 0)
            .and_then(Pid::from_raw)
            .is_some_and(|p| kill_process(p, name) == Err(rustix::io::Errno::PERM))
    }
    #[cfg(not(unix))]
    {
        let _ = (pid, stop);
        false
    }
}

/// Ends the command of the window reporting to `dir`: a hangup, as closing the
/// window sends, and a kill for what is left after [`HANGUP_GRACE_MS`]. The
/// window itself stays. `known` is the shell that runs the command, or `None`
/// when it has not reported.
///
/// # Errors
///
/// When the command cannot be found ([`WaitClock::find_command`]). Its shell is
/// left alone then: without it nothing would lead to the command. Also when a
/// process of it is another user's, as under `sudo`, and could not be killed.
fn stop_command(dir: &WaitDir, known: Option<i32>, clock: &WaitClock) -> Result<(), HostError> {
    let Some(shell) = known.or_else(|| dir.close()) else {
        return Ok(());
    };
    let running = clock.find_command(shell)?;
    clock.signal(running.iter().copied(), Stop::Hangup);
    let until = clock.now().saturating_add(HANGUP_GRACE_MS);
    // The subshell has ended once it has reported; until then it may be about
    // to start the command.
    let open = || dir.number("exit").is_none() && alive(shell);
    while (open() || running.iter().any(|p| alive(*p))) && clock.now() < until {
        clock.sleep(GRACE_POLL_MS);
    }
    let mut refused = BTreeSet::new();
    if open() {
        let found = clock.find_command(shell)?;
        // The subshell first, so that it starts nothing more.
        refused.extend(clock.signal([shell], Stop::Kill));
        refused.extend(clock.signal(found, Stop::Kill));
    }
    refused.extend(clock.signal(running.into_iter().filter(|p| alive(*p)), Stop::Kill));
    if !refused.is_empty() {
        let pids: Vec<String> = refused.iter().map(i32::to_string).collect();
        return Err(HostError::launch(format!(
            "the wait reached its deadline, but this user may not stop what the window's command started (pid {})",
            pids.join(", ")
        )));
    }
    Ok(())
}

/// Holds until the command of the window reporting to `dir` ends, and returns
/// its exit status. A window whose shell was killed before it could report
/// gives 1. At `wait.timeout_ms` the command is stopped and
/// [`WAIT_TIMEOUT_EXIT`] comes back.
///
/// # Errors
///
/// When the command could not be stopped at the deadline.
pub(crate) fn wait_for_window(
    dir: &WaitDir,
    wait: &WaitRequest,
    clock: &WaitClock,
) -> Result<i32, HostError> {
    let deadline = wait
        .timeout_ms
        .map(|t| clock.now().saturating_add_unsigned(t));
    // Kept once read, so that the command is still found when something clears
    // the temp folder.
    let mut shell = None;
    loop {
        // Asked before the status is read: a shell that ended after reporting
        // is then not "killed".
        shell = shell.or_else(|| dir.number("pid"));
        let gone = shell.is_some_and(|pid| !alive(pid));
        if let Some(status) = dir.number("exit") {
            return Ok(status);
        }
        if gone {
            return Ok(1);
        }
        let left = deadline.map(|d| d.saturating_sub(clock.now()));
        if left.is_some_and(|l| l <= 0) {
            stop_command(dir, shell, clock)?;
            if let Some(f) = &wait.on_deadline {
                f();
            }
            return Ok(WAIT_TIMEOUT_EXIT);
        }
        let left = left.and_then(|l| u64::try_from(l).ok());
        clock.sleep(left.map_or(POLL_MS, |l| l.min(POLL_MS)));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::sync::atomic::AtomicU32;
    use std::time::{Duration, Instant};

    use super::*;
    use crate::contract::{CommandRequest, TerminalPart};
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

    /// A window's shell line running `script` in the background, reporting to `dir`.
    fn started(dir: &WaitDir, script: &str) {
        let line = window_wait_command(script, dir.path());
        let argv = Background { before: "" }.argv(&line, &CommandRequest::default());
        let ok = std::process::Command::new(&argv[0])
            .args(&argv[1..])
            .status();
        assert!(ok.expect("a shell").success());
        while dir.number("pid").is_none() {
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Whether `pid` ends: a kill takes a moment to show.
    fn ends(pid: i32) -> bool {
        let from = Instant::now();
        while alive(pid) && from.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        !alive(pid)
    }

    #[test]
    fn a_command_that_cannot_be_found_at_the_deadline_is_an_error() {
        let dir = WaitDir::make().expect("a folder");
        started(&dir, "sleep 5");
        let clock = WaitClock {
            table: Some(Arc::new(|| None)),
            ..Default::default()
        };
        let err = wait_for_window(&dir, &within(100), &clock).expect_err("not stopped");
        let shell = dir.number("pid").expect("the shell");
        assert!(err.to_string().contains(&format!("(pid {shell})")), "{err}");
        assert!(alive(shell), "the shell still leads to the command");
        assert!(stop_command(&dir, Some(shell), &WaitClock::default()).is_ok());
        assert!(ends(shell));
    }

    #[test]
    fn a_table_that_can_be_read_again_leaves_the_command_its_time_to_end() {
        let dir = WaitDir::make().expect("a folder");
        let ended = dir.path().join("ended");
        let quoted = shell_quote(&ended.to_string_lossy());
        started(
            &dir,
            &format!("sh -c \"trap 'sleep 0.5; echo x > {quoted}; exit 3' HUP; sleep 20 & wait\""),
        );
        let reads = AtomicU32::new(0);
        // The clock runs past the time for the hangup before the table is read.
        let ahead = Arc::new(AtomicU32::new(0));
        let skip = ahead.clone();
        let clock = WaitClock {
            now: Some(Arc::new(move || {
                now_ms() + i64::from(ahead.load(Ordering::Relaxed))
            })),
            table: Some(Arc::new(move || {
                if reads.fetch_add(1, Ordering::Relaxed) == 0 {
                    return None;
                }
                skip.store(10_000, Ordering::Relaxed);
                read_table()
            })),
            ..Default::default()
        };
        let code = wait_for_window(&dir, &within(300), &clock);
        assert_eq!(code.ok(), Some(WAIT_TIMEOUT_EXIT));
        assert_eq!(dir.number("exit"), Some(3), "it ended by itself");
        assert!(ended.exists());
    }

    #[test]
    fn a_shell_that_runs_on_is_not_killed_when_the_table_fails_later() {
        let dir = WaitDir::make().expect("a folder");
        started(&dir, "sh -c \"trap '' HUP; sleep 9\"");
        let shell = dir.number("pid").expect("the shell");
        let reads = AtomicU32::new(0);
        let clock = WaitClock {
            table: Some(Arc::new(move || {
                let first = reads.fetch_add(1, Ordering::Relaxed) == 0;
                first.then(read_table).flatten()
            })),
            ..Default::default()
        };
        assert!(wait_for_window(&dir, &within(300), &clock).is_err());
        assert!(alive(shell));
        assert!(stop_command(&dir, Some(shell), &WaitClock::default()).is_ok());
        assert!(ends(shell));
    }

    #[test]
    fn a_command_is_stopped_after_its_folder_has_gone() {
        let dir = WaitDir::make().expect("a folder");
        let begun = dir.path().join("begun");
        let quoted = shell_quote(&begun.to_string_lossy());
        started(&dir, &format!("sh -c \"echo x > {quoted}; sleep 5\""));
        // `pid` is there before the shell looks for it. A folder that goes in
        // between keeps the command from starting, which is not this case.
        while !begun.exists() {
            std::thread::sleep(Duration::from_millis(20));
        }
        let shell = dir.number("pid").expect("the shell");
        let path = dir.path().to_path_buf();
        let clock = WaitClock {
            sleep: Some(Arc::new(move |ms| {
                let _ = fs::remove_dir_all(&path);
                sleep_ms(ms);
            })),
            ..Default::default()
        };
        let code = wait_for_window(&dir, &within(700), &clock);
        assert_eq!(code.ok(), Some(WAIT_TIMEOUT_EXIT));
        assert!(ends(shell));
    }

    #[test]
    fn a_window_that_reported_just_before_its_folder_was_closed_is_found() {
        let dir = WaitDir::make().expect("a folder");
        assert_eq!(dir.close(), None);
        assert!(!dir.path().exists());
        let dir = WaitDir::make().expect("a folder");
        fs::write(dir.path().join("pid"), "12\n").expect("write");
        assert_eq!(dir.close(), Some(12));
        assert_eq!(dir.close(), None);
    }

    #[test]
    fn a_process_of_another_user_is_not_taken_for_ended() {
        use rustix::process::{Pid, test_kill_process};
        assert!(!signal(i32::MAX, Stop::Hangup), "it does not exist");
        // As root, or where process 1 is this user's own, there is none to try.
        if test_kill_process(Pid::INIT) == Err(rustix::io::Errno::PERM) {
            assert!(signal(1, Stop::Hangup));
        }
    }

    #[test]
    fn a_command_that_may_not_be_killed_is_an_error_that_names_it() {
        let dir = WaitDir::make().expect("a folder");
        started(&dir, "sh -c \"trap '' HUP; sleep 9; :\"");
        let shell = dir.number("pid").expect("the shell");
        let clock = WaitClock {
            signal: Some(Arc::new(move |pid, stop| {
                let refuse = matches!(stop, Stop::Kill) && pid != shell;
                refuse || signal(pid, stop)
            })),
            ..Default::default()
        };
        let calls = Arc::new(AtomicU32::new(0));
        let seen = calls.clone();
        let wait = WaitRequest {
            on_deadline: Some(Arc::new(move || {
                seen.fetch_add(1, Ordering::Relaxed);
            })),
            ..within(300)
        };
        let err = wait_for_window(&dir, &wait, &clock).expect_err("not stopped");
        let text = err.to_string();
        let (_, pids) = text.split_once("may not stop").expect("the reason");
        let pids: Vec<i32> = pids
            .split(|c: char| !c.is_ascii_digit())
            .filter_map(|p| p.parse().ok())
            .collect();
        assert_eq!(pids.len(), 2, "the command and its child: {text}");
        assert_eq!(calls.load(Ordering::Relaxed), 0);
        assert!(ends(shell), "what may be killed is");
        for pid in pids {
            assert!(alive(pid));
            assert!(!signal(pid, Stop::Kill));
        }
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
