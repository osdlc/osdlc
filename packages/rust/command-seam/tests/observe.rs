//! `run_observed`: the pid, the output as it arrives, a failed stdin write and
//! a stop asked for by the observer, against real processes.
#![cfg(unix)]

use std::io;
use std::time::{Duration, Instant};

use command_seam::{
    CommandResult, CommandRunner, OutputStream, ProcessGroups, ProgramRunner, RunObserver,
    RunOptions, SpawnRunner, StopReason, args, testing::FakeRunner,
};

#[derive(Default)]
struct Watch {
    pid: Option<u32>,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    pieces: usize,
    input_error: Option<io::ErrorKind>,
    stop_after: Option<Instant>,
}

impl RunObserver for Watch {
    fn spawned(&mut self, pid: u32) {
        self.pid = Some(pid);
    }

    fn output(&mut self, stream: OutputStream, bytes: &[u8]) {
        self.pieces += 1;
        match stream {
            OutputStream::Stdout => self.stdout.extend_from_slice(bytes),
            OutputStream::Stderr => self.stderr.extend_from_slice(bytes),
        }
    }

    fn input_failed(&mut self, error: &io::Error) {
        self.input_error = Some(error.kind());
    }

    fn should_stop(&mut self) -> bool {
        self.stop_after.is_some_and(|at| Instant::now() >= at)
    }
}

fn sh(script: &str, opts: &RunOptions, watch: &mut Watch) -> CommandResult {
    SpawnRunner::new("sh").run_observed(&args(["-c", script]), opts, watch)
}

#[test]
fn the_pieces_of_each_stream_join_to_what_the_result_keeps() {
    let mut watch = Watch::default();
    let result = sh(
        "echo one; echo err >&2; sleep 0.05; echo two",
        &RunOptions::default(),
        &mut watch,
    );
    assert_eq!(result.exit_code(), Some(0));
    assert!(watch.pid.is_some_and(|pid| pid > 0));
    assert_eq!(watch.input_error, None, "there was no input");
    assert_eq!(watch.stdout, result.stdout);
    assert_eq!(watch.stderr, result.stderr);
    assert_eq!(result.stdout, b"one\ntwo\n");
    assert!(watch.pieces >= 3, "{} pieces", watch.pieces);
}

#[test]
fn nothing_past_the_cap_is_delivered() {
    let mut watch = Watch::default();
    let result = sh(
        "printf 0123456789; sleep 5",
        &RunOptions::default().max_output_bytes(4),
        &mut watch,
    );
    assert_eq!(result.stop().map(|s| s.reason), Some(StopReason::Output));
    assert_eq!(watch.stdout, b"0123");
}

#[test]
fn should_stop_ends_the_run_as_an_abort() {
    let groups = ProcessGroups::new();
    let mut watch = Watch {
        stop_after: Some(Instant::now() + Duration::from_millis(100)),
        ..Watch::default()
    };
    let started = Instant::now();
    let result = sh(
        "echo started; sleep 30",
        &RunOptions::default().process_group(&groups),
        &mut watch,
    );
    assert!(started.elapsed() < Duration::from_secs(10));
    let stop = result.stop().expect("stopped");
    assert_eq!(stop.reason, StopReason::Abort);
    assert_eq!(stop.error.as_deref(), Some("stopped by its RunObserver"));
    assert_eq!(watch.stdout, b"started\n");
    // Only this run stopped: the handle can still start others.
    assert!(!groups.is_stopped());
}

#[test]
fn input_the_child_never_read_is_reported() {
    let mut watch = Watch::default();
    // Far more than a pipe holds, to a child that reads none of it.
    let input = vec![b'x'; 4 * 1024 * 1024];
    let result = sh("exit 0", &RunOptions::default().input(input), &mut watch);
    assert_eq!(result.exit_code(), Some(0));
    assert!(watch.input_error.is_some());
}

#[test]
fn input_that_was_all_written_is_not_reported() {
    let mut watch = Watch::default();
    let result = sh("cat", &RunOptions::default().input("hello"), &mut watch);
    assert_eq!(result.stdout, b"hello");
    assert_eq!(watch.input_error, None);
}

#[test]
fn a_missing_binary_starts_nothing_to_report() {
    let mut watch = Watch::default();
    let result = SpawnRunner::new("definitely-not-a-real-binary-agent-call").run_observed(
        &[],
        &RunOptions::default(),
        &mut watch,
    );
    assert!(result.stop().is_some());
    assert_eq!(watch.pid, None);
}

#[test]
fn a_runner_that_cannot_watch_still_answers() {
    let fake = FakeRunner::new().answer("x", CommandResult::exited(0).stdout("y"));
    let mut watch = Watch::default();
    let result = fake.run_observed(&args(["x"]), &RunOptions::default(), &mut watch);
    assert_eq!(result.stdout, b"y");
    assert_eq!(watch.pid, None);
}

#[test]
fn a_program_runner_watches_the_run() {
    let mut watch = Watch::default();
    let line = args(["sh", "-c", "echo one"]);
    let result = ProgramRunner.run_observed(&line, &RunOptions::default(), &mut watch);
    assert_eq!(result.exit_code(), Some(0));
    assert!(watch.pid.is_some_and(|pid| pid > 0));
    assert_eq!(watch.stdout, b"one\n");
}
