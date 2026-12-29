//! A run as a future: its result, what a drop stops, and its lines.

use std::future::Future;
use std::pin::pin;
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};
use std::thread::{self, Thread};

use command_seam::testing::FakeRunner;
use command_seam::{CommandResult, CommandRunner, RunOptions, args, run_in_background};

struct Unpark(Thread);

impl Wake for Unpark {
    fn wake(self: Arc<Self>) {
        self.0.unpark();
    }
}

/// Waits for `future` and parks between polls, so a missing wake hangs.
fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);
    let waker = Waker::from(Arc::new(Unpark(thread::current())));
    loop {
        match future.as_mut().poll(&mut Context::from_waker(&waker)) {
            Poll::Ready(value) => return value,
            Poll::Pending => thread::park(),
        }
    }
}

#[test]
fn the_fake_answers_and_records() {
    let fake = Arc::new(FakeRunner::new().answer("status", CommandResult::exited(0).stdout("ok")));
    let shared: Arc<dyn CommandRunner> = fake.clone();
    let result = block_on(run_in_background(
        shared,
        args(["status"]),
        RunOptions::default(),
    ));
    assert_eq!(result.stdout_lossy(), "ok");
    assert_eq!(fake.calls().len(), 1);
}

#[test]
#[should_panic(expected = "from the runner")]
fn a_panic_of_the_runner_reaches_the_caller() {
    let fake = FakeRunner::from_fn(|_, _| panic!("from the runner"));
    block_on(run_in_background(
        Arc::new(fake),
        args(["x"]),
        RunOptions::default(),
    ));
}

#[test]
fn it_is_pending_until_the_runner_is_done_and_wakes_the_latest_waker() {
    let (go, gate) = std::sync::mpsc::channel::<()>();
    let gate = std::sync::Mutex::new(gate);
    let fake = FakeRunner::from_fn(move |_, _| {
        gate.lock().unwrap().recv().unwrap();
        Some(CommandResult::exited(7))
    });
    let mut run = Box::pin(run_in_background(
        Arc::new(fake),
        args(["x"]),
        RunOptions::default(),
    ));
    // A first poll with a waker that goes nowhere, as after a move between tasks.
    assert!(
        run.as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
            .is_pending()
    );
    let opener = thread::spawn(move || {
        thread::sleep(std::time::Duration::from_millis(50));
        go.send(()).unwrap();
    });
    assert_eq!(block_on(run).exit_code(), Some(7));
    opener.join().unwrap();
}

/// Real processes, and `ps` to see that they are gone.
#[cfg(unix)]
mod processes {
    use std::path::Path;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    use command_seam::{
        BackgroundRun, OutputLines, OutputStream, ProcessGroups, SpawnRunner, StopReason,
        run_in_background_observed,
    };

    use super::*;

    fn sh(script: &str, opts: RunOptions) -> BackgroundRun {
        run_in_background(Arc::new(SpawnRunner::new("sh")), args(["-c", script]), opts)
    }

    /// Whether process `pid` runs: it exists and is not a zombie waiting for its parent.
    fn alive(pid: &str) -> bool {
        let out =
            SpawnRunner::new("ps").run(&args(["-o", "stat=", "-p", pid]), &RunOptions::default());
        let stat = out.stdout_lossy().trim().to_string();
        !stat.is_empty() && !stat.starts_with('Z')
    }

    fn wait_until(what: &str, check: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(20);
        while !check() {
            assert!(Instant::now() < until, "timed out: {what}");
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// A shell that starts a child and writes both pids to `file`, then waits.
    fn parent_and_child(file: &Path) -> String {
        format!(
            "sleep 60 & echo $$ $! > '{0}.tmp'; mv '{0}.tmp' '{0}'; wait",
            file.display()
        )
    }

    fn pids(file: &Path) -> Vec<String> {
        wait_until("the pids are written", || file.exists());
        let text = std::fs::read_to_string(file).unwrap();
        text.split_whitespace().map(str::to_string).collect()
    }

    #[test]
    fn gives_the_result_of_the_blocking_run() {
        let result = block_on(sh(
            "cat; echo err >&2; exit 3",
            RunOptions::default().input("in"),
        ));
        assert_eq!(result.exit_code(), Some(3));
        assert_eq!(result.stdout_lossy(), "in");
        assert_eq!(result.stderr_lossy(), "err\n");
    }

    #[test]
    fn a_timeout_stops_the_shell_and_its_child() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pids");
        let opts = RunOptions::default()
            .process_group(&ProcessGroups::new())
            .timeout(Duration::from_secs(2));
        let result = block_on(sh(&parent_and_child(&file), opts));
        assert!(result.timed_out());
        let pids = pids(&file);
        assert_eq!(pids.len(), 2);
        for pid in &pids {
            wait_until("the process is gone", || !alive(pid));
        }
    }

    #[test]
    fn a_drop_stops_the_shell_and_its_child() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pids");
        let groups = ProcessGroups::new();
        let opts = RunOptions::default().process_group(&groups);
        let run = sh(&parent_and_child(&file), opts.clone());
        let pids = pids(&file);
        assert_eq!(pids.len(), 2);
        assert!(pids.iter().all(|pid| alive(pid)));

        drop(run);
        for pid in &pids {
            wait_until("the process is gone", || !alive(pid));
        }
        // The handle is not stopped: another run on it still starts.
        assert_eq!(block_on(sh("exit 0", opts)).exit_code(), Some(0));
    }

    #[test]
    fn a_drop_stops_a_child_that_outlived_the_shell() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pids");
        let script = format!(
            "sleep 60 & echo $! > '{0}.tmp'; mv '{0}.tmp' '{0}'",
            file.display()
        );
        let run = sh(
            &script,
            RunOptions::default().process_group(&ProcessGroups::new()),
        );
        let pids = pids(&file);
        // The shell is gone and its child holds the pipe: the last second of the run.
        thread::sleep(Duration::from_millis(200));
        drop(run);
        wait_until("the child is gone", || !alive(&pids[0]));
    }

    #[test]
    fn a_stop_asked_for_after_the_shell_exited_keeps_its_exit_code() {
        /// Asks for a stop once the shell was waited for, as a time limit that
        /// ends then. Before that it is a zombie, which `ps` still lists.
        #[derive(Default)]
        struct TooLate(Option<u32>);
        impl command_seam::RunObserver for TooLate {
            fn spawned(&mut self, pid: u32) {
                self.0 = Some(pid);
            }
            fn should_stop(&mut self) -> bool {
                self.0.is_some_and(|pid| {
                    let ps = args(["-o", "pid=", "-p", &pid.to_string()]);
                    let listed = SpawnRunner::new("ps").run(&ps, &RunOptions::default());
                    listed.stdout_lossy().trim().is_empty()
                })
            }
        }
        let result = SpawnRunner::new("sh").run_observed(
            &args(["-c", "sleep 3 & exit 0"]),
            &RunOptions::default().process_group(&ProcessGroups::new()),
            &mut TooLate::default(),
        );
        assert_eq!(result.exit_code(), Some(0), "{result:?}");
    }

    #[test]
    fn a_dropped_run_can_be_watched_to_its_end() {
        /// Tells the test when the run's thread is over.
        struct End(Arc<Mutex<bool>>);
        impl command_seam::RunObserver for End {}
        impl Drop for End {
            fn drop(&mut self) {
                *self.0.lock().unwrap() = true;
            }
        }
        let ended = Arc::new(Mutex::new(false));
        drop(run_in_background_observed(
            Arc::new(SpawnRunner::new("sleep")),
            args(["60"]),
            RunOptions::default(),
            End(Arc::clone(&ended)),
        ));
        wait_until("the thread ends", || *ended.lock().unwrap());
    }

    #[test]
    fn the_output_cap_stops_it() {
        let result = block_on(sh("yes", RunOptions::default().max_output_bytes(100)));
        assert_eq!(result.stop().unwrap().reason, StopReason::Output);
        assert_eq!(result.stdout.len(), 100);
    }

    #[test]
    fn lines_arrive_whole_and_while_it_runs() {
        let dir = tempfile::tempdir().unwrap();
        let go = dir.path().join("go");
        let script = format!(
            "printf 'on'; printf 'e\\r\\n\\ntwo\\n'; echo bad >&2; \
             while [ ! -e '{}' ]; do sleep 0.01; done; printf last",
            go.display()
        );
        let seen: Arc<Mutex<Vec<(OutputStream, String)>>> = Arc::default();
        let sink = Arc::clone(&seen);
        let run = run_in_background_observed(
            Arc::new(SpawnRunner::new("sh")),
            args(["-c", script.as_str()]),
            RunOptions::default(),
            OutputLines::new(move |stream, line: &str| {
                sink.lock().unwrap().push((stream, line.to_string()));
            }),
        );
        let of = |stream| -> Vec<String> {
            let seen = seen.lock().unwrap();
            let mine = seen.iter().filter(|(s, _)| *s == stream);
            mine.map(|(_, line)| line.clone()).collect()
        };
        wait_until("the first lines", || {
            of(OutputStream::Stdout).len() == 3 && of(OutputStream::Stderr).len() == 1
        });
        std::fs::write(&go, "").unwrap();
        assert_eq!(block_on(run).exit_code(), Some(0));
        assert_eq!(of(OutputStream::Stdout), ["one", "", "two", "last"]);
        assert_eq!(of(OutputStream::Stderr), ["bad"]);
    }
}
