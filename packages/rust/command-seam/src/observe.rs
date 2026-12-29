//! Watching a run while it happens: its pid, its output as it arrives, a
//! failed stdin write, and a way to stop it from outside.

use std::io;

/// One of a child's two output streams.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum OutputStream {
    /// Standard output.
    Stdout,
    /// Standard error.
    Stderr,
}

impl OutputStream {
    /// `stdout` or `stderr`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stdout => "stdout",
            Self::Stderr => "stderr",
        }
    }
}

/// Watches one run of [`CommandRunner::run_observed`](crate::CommandRunner::run_observed).
/// Every method has a default that does nothing, so an observer implements only
/// what it needs. The methods run on the thread that called `run_observed`, in
/// the middle of the run, so keep them quick.
pub trait RunObserver {
    /// Called once, right after the child started, with its process id. Not
    /// called when nothing started (a missing binary, a bad working directory,
    /// a stopped [`ProcessGroups`](crate::ProcessGroups) handle).
    fn spawned(&mut self, pid: u32) {
        let _ = pid;
    }

    /// Called with each piece of output as it is read. The pieces of one
    /// stream join to exactly the bytes the result keeps: nothing past
    /// `max_output_bytes` is delivered. A piece may end inside a UTF-8
    /// character. [`SpawnRunner`](crate::SpawnRunner) delivers output as it
    /// arrives on unix; elsewhere it delivers each stream once, when the run
    /// ends.
    fn output(&mut self, stream: OutputStream, bytes: &[u8]) {
        let _ = (stream, bytes);
    }

    /// Called at most once, when the input could not all be written to the
    /// child's stdin: the write failed, or the child exited, or was stopped,
    /// before it read the rest. The child then saw part of its input. Not
    /// called when the whole input was written.
    fn input_failed(&mut self, error: &io::Error) {
        let _ = error;
    }

    /// Asked between reads while the child runs. `true` stops the run as
    /// [`ProcessGroups::stop_all`](crate::ProcessGroups::stop_all) does, for
    /// this run alone: the process group, or the child alone without one, and
    /// the result reports [`StopReason::Abort`](crate::StopReason::Abort).
    /// Asked again after each read and at least every 20 ms.
    fn should_stop(&mut self) -> bool {
        false
    }

    /// Asked in place of [`should_stop`](Self::should_stop) once the child has
    /// exited and, with a process group on unix, something in the group still
    /// holds a pipe. `true` stops the group, and the result reports
    /// [`StopReason::Abort`](crate::StopReason::Abort) in place of the child's
    /// exit code. So say `true` only when nobody wants the result any more,
    /// not for a time limit that the child itself kept to.
    fn should_stop_late(&mut self) -> bool {
        false
    }
}

/// The observer of a plain [`CommandRunner::run`](crate::CommandRunner::run):
/// watches nothing.
pub(crate) struct Unobserved;

impl RunObserver for Unobserved {}
