//! A run as a future: the blocking runner on a thread of its own, stopped
//! when the future is dropped.
//!
//! One thread for each run keeps a single implementation of the timeout, the
//! cap, the group stop and the held pipes. It costs a small part of what
//! starting the process does, and it needs no async runtime.

use std::ffi::OsString;
use std::future::Future;
use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};
use std::thread::{self, JoinHandle};
use std::time::Instant;

use crate::observe::{OutputStream, RunObserver, Unobserved};
use crate::result::{CommandResult, SpawnProblem};
use crate::runner::{CommandRunner, RunOptions, spawn_failure};

/// Runs a command without blocking the caller: a future of its
/// [`CommandResult`], for any async runtime.
///
/// The run starts here, not at the first poll, and is the one `runner` makes:
/// the options, their limits and the result are those of
/// [`CommandRunner::run`]. Any runner works, a
/// [`FakeRunner`](crate::testing::FakeRunner) too.
///
/// Dropping the future before it is ready stops the run, as
/// [`RunObserver::should_stop`] does: with [`RunOptions::process_group`] the
/// whole group, else the child alone. So a `select!` or a time limit around it
/// leaves none of them behind. The stop happens on the run's thread, within
/// 20 ms plus the kill grace; a process that exits sooner leaves the command
/// running. So does a `runner` of your own that does not pass the observer of
/// [`CommandRunner::run_observed`] on.
///
/// ```
/// use std::sync::Arc;
/// use command_seam::{args, run_in_background, ProcessGroups, RunOptions, SpawnRunner};
///
/// # async fn build() {
/// let sh = Arc::new(SpawnRunner::new("sh"));
/// let opts = RunOptions::default().process_group(&ProcessGroups::new());
/// let result = run_in_background(sh, args(["-c", "echo hi"]), opts).await;
/// assert_eq!(result.stdout_lossy(), "hi\n");
/// # }
/// ```
pub fn run_in_background<R>(runner: Arc<R>, args: Vec<OsString>, opts: RunOptions) -> BackgroundRun
where
    R: CommandRunner + ?Sized + 'static,
{
    run_in_background_observed(runner, args, opts, Unobserved)
}

/// [`run_in_background`], telling `observer` about the run as it happens. Its
/// methods are called on the run's thread. [`OutputLines`] hands it whole
/// lines, for progress; off unix they come when the run ends
/// ([`RunObserver::output`]).
pub fn run_in_background_observed<R, O>(
    runner: Arc<R>,
    args: Vec<OsString>,
    opts: RunOptions,
    observer: O,
) -> BackgroundRun
where
    R: CommandRunner + ?Sized + 'static,
    O: RunObserver + Send + 'static,
{
    let start = Instant::now();
    let shared = Arc::new(Shared::default());
    let theirs = Arc::clone(&shared);
    let started = thread::Builder::new()
        .name("command-seam run".to_string())
        .spawn(move || {
            // Wakes the future when this ends, by a panic too.
            let done = Done(Arc::clone(&theirs));
            let mut observer = Stoppable {
                dropped: &theirs.dropped,
                observer,
            };
            let result = runner.run_observed(&args, &opts, &mut observer);
            lock(&done.0.state).result = Some(result);
        });
    let thread = match started {
        Ok(thread) => Some(thread),
        Err(e) => {
            let mut state = lock(&shared.state);
            state.result = Some(spawn_failure(
                SpawnProblem::Other,
                format!("start a thread for the run: {e}"),
                start,
            ));
            state.done = true;
            None
        }
    };
    BackgroundRun { shared, thread }
}

/// The future of [`run_in_background`]. Dropping it stops the run.
#[must_use = "dropping it stops the command"]
pub struct BackgroundRun {
    shared: Arc<Shared>,
    /// Taken when the run is over; joined then to pass on its panic.
    thread: Option<JoinHandle<()>>,
}

#[derive(Default)]
struct Shared {
    /// Nobody waits for the result any more.
    dropped: AtomicBool,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    result: Option<CommandResult>,
    /// The thread has nothing more to say, with a result or by a panic.
    done: bool,
    waker: Option<Waker>,
}

/// The lock, poisoned or not: each change under it is one assignment.
fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

struct Done(Arc<Shared>);

impl Drop for Done {
    fn drop(&mut self) {
        let waker = {
            let mut state = lock(&self.0.state);
            state.done = true;
            state.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }
}

impl Future for BackgroundRun {
    type Output = CommandResult;

    /// # Panics
    /// With the panic of the runner or the observer, if one panicked. As any
    /// future, also when polled again after it was ready.
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<CommandResult> {
        let result = {
            let mut state = lock(&self.shared.state);
            if !state.done {
                state.waker = Some(cx.waker().clone());
                return Poll::Pending;
            }
            state.result.take()
        };
        let panic = self.thread.take().and_then(|thread| thread.join().err());
        match (result, panic) {
            (_, Some(panic)) => std::panic::resume_unwind(panic),
            (Some(result), None) => Poll::Ready(result),
            (None, None) => panic!("BackgroundRun polled after it was ready"),
        }
    }
}

impl Drop for BackgroundRun {
    fn drop(&mut self) {
        self.shared.dropped.store(true, Ordering::SeqCst);
    }
}

/// The caller's observer, which also stops the run once the future is gone.
struct Stoppable<'a, O> {
    dropped: &'a AtomicBool,
    observer: O,
}

impl<O: RunObserver> RunObserver for Stoppable<'_, O> {
    fn spawned(&mut self, pid: u32) {
        self.observer.spawned(pid);
    }

    fn output(&mut self, stream: OutputStream, bytes: &[u8]) {
        self.observer.output(stream, bytes);
    }

    fn input_failed(&mut self, error: &io::Error) {
        self.observer.input_failed(error);
    }

    fn should_stop(&mut self) -> bool {
        self.dropped.load(Ordering::SeqCst) || self.observer.should_stop()
    }

    fn should_stop_late(&mut self) -> bool {
        self.dropped.load(Ordering::SeqCst) || self.observer.should_stop_late()
    }
}

/// A [`RunObserver`] that calls a closure with each whole line of output, for
/// progress. The line comes without its `\n` or `\r\n`, and bytes that are not
/// UTF-8 as `U+FFFD`. The last line comes when the observer is dropped, at the
/// end of the run, if the output did not end with a line break.
///
/// A line is held until its end arrives, so its size is limited by
/// [`RunOptions::max_output_bytes`] alone.
///
/// ```
/// use command_seam::{args, CommandRunner, OutputLines, OutputStream, RunOptions, SpawnRunner};
///
/// let mut lines = Vec::new();
/// SpawnRunner::new("sh").run_observed(
///     &args(["-c", "echo one; printf two"]),
///     &RunOptions::default(),
///     &mut OutputLines::new(|stream, line: &str| lines.push((stream, line.to_string()))),
/// );
/// assert_eq!(lines[0], (OutputStream::Stdout, "one".to_string()));
/// assert_eq!(lines[1].1, "two");
/// ```
pub struct OutputLines<F: FnMut(OutputStream, &str)> {
    each: F,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

impl<F: FnMut(OutputStream, &str)> OutputLines<F> {
    /// An observer that calls `each` with every line.
    pub fn new(each: F) -> Self {
        Self {
            each,
            stdout: Vec::new(),
            stderr: Vec::new(),
        }
    }
}

impl<F: FnMut(OutputStream, &str)> RunObserver for OutputLines<F> {
    fn output(&mut self, stream: OutputStream, bytes: &[u8]) {
        let held = match stream {
            OutputStream::Stdout => &mut self.stdout,
            OutputStream::Stderr => &mut self.stderr,
        };
        for piece in bytes.split_inclusive(|&b| b == b'\n') {
            held.extend_from_slice(piece);
            if let Some(line) = held.strip_suffix(b"\n") {
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                (self.each)(stream, &String::from_utf8_lossy(line));
                held.clear();
            }
        }
    }
}

impl<F: FnMut(OutputStream, &str)> Drop for OutputLines<F> {
    fn drop(&mut self) {
        // A run that is unwinding must not call back into what panicked.
        if thread::panicking() {
            return;
        }
        for (stream, held) in [
            (OutputStream::Stdout, &self.stdout),
            (OutputStream::Stderr, &self.stderr),
        ] {
            if !held.is_empty() {
                (self.each)(stream, &String::from_utf8_lossy(held));
            }
        }
    }
}
