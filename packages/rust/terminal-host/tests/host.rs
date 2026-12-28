//! Tests of `InProcessHost` against real PTYs: sessions spawn actual children.
#![cfg(unix)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use terminal_host::{
    AlacrittyScreen, AttachInfo, Body, CwdAllowlist, Delivery, ExitInfo, Frame, FrameSink,
    HostConfig, HostError, InProcessHost, PAUSE_ABOVE_UNACKED, RESUME_BELOW_UNACKED,
    ScreenSnapshot, SessionHost, SessionId, SpawnRequest, StripEnv,
};

/// A sink that records frames and lets a test wait for a condition on them.
#[derive(Default)]
struct Recorder {
    frames: Mutex<Vec<Frame>>,
    cv: Condvar,
    /// While set, `send` answers `Lagging` for output frames.
    lag: AtomicBool,
    /// The output frames refused while `lag` was set.
    refused: Mutex<Vec<Frame>>,
    /// Output payload bytes received, kept apart so a poll does not copy every frame.
    out_bytes: std::sync::atomic::AtomicU64,
}

impl FrameSink for Recorder {
    fn send(&self, frame: &Frame) -> Delivery {
        if self.lag.load(Ordering::SeqCst) && matches!(frame.body, Body::Output { .. }) {
            self.refused.lock().unwrap().push(frame.clone());
            return Delivery::Lagging;
        }
        let mut frames = self.frames.lock().unwrap();
        if let Body::Output { data } = &frame.body {
            self.out_bytes
                .fetch_add(data.len() as u64, Ordering::SeqCst);
        }
        frames.push(frame.clone());
        drop(frames);
        self.cv.notify_all();
        Delivery::Sent
    }
}

impl Recorder {
    fn output_len(&self) -> u64 {
        self.out_bytes.load(Ordering::SeqCst)
    }

    /// Waits until more than `n` output bytes have arrived, without copying the frames.
    fn wait_output_over(&self, what: &str, n: u64) {
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut g = self.frames.lock().unwrap();
        while self.output_len() <= n {
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(!left.is_zero(), "timed out waiting for {what}");
            g = self.cv.wait_timeout(g, left).unwrap().0;
        }
    }

    fn wait_until(&self, what: &str, f: impl Fn(&[Frame]) -> bool) -> Vec<Frame> {
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut g = self.frames.lock().unwrap();
        while !f(&g) {
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(!left.is_zero(), "timed out waiting for {what}");
            g = self.cv.wait_timeout(g, left).unwrap().0;
        }
        g.clone()
    }

    /// Waits until the frames refused so far meet `f`.
    fn wait_refused(&self, what: &str, f: impl Fn(&[Frame]) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(15);
        while !f(&self.refused.lock().unwrap()) {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    fn output(&self) -> Vec<u8> {
        output_of(&self.frames.lock().unwrap())
    }

    fn exit(&self) -> ExitInfo {
        let frames = self.wait_until("exit", |f| {
            f.iter().any(|x| matches!(x.body, Body::Exit { .. }))
        });
        frames
            .iter()
            .find_map(|f| match &f.body {
                Body::Exit { code, signal } => Some(ExitInfo::new(*code, signal.clone())),
                _ => None,
            })
            .unwrap()
    }
}

fn output_of(frames: &[Frame]) -> Vec<u8> {
    frames
        .iter()
        .filter_map(|f| match &f.body {
            Body::Output { data } => Some(data.as_slice()),
            _ => None,
        })
        .flatten()
        .copied()
        .collect()
}

fn contains(hay: &[u8], needle: &str) -> bool {
    String::from_utf8_lossy(hay).contains(needle)
}

fn host() -> InProcessHost {
    host_with(HostConfig::default())
}

fn host_with(cfg: HostConfig) -> InProcessHost {
    InProcessHost::new(cfg)
}

fn sh(h: &InProcessHost, script: &str) -> SessionId {
    // Many tests open PTYs at once; a spawn can fail while the machine is out of them.
    let mut tries = 0;
    loop {
        let req = SpawnRequest::default()
            .with_command("/bin/sh")
            .with_args(["-c", script])
            .with_cwd(std::env::temp_dir())
            .with_size(80, 24);
        match h.spawn(req) {
            Ok(info) => return info.id,
            Err(e) if tries < 5 => {
                tries += 1;
                eprintln!("spawn failed ({e}); retrying");
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => panic!("spawn failed: {e}"),
        }
    }
}

fn attach(h: &InProcessHost, id: &SessionId) -> (AttachInfo, Arc<Recorder>) {
    let rec = Arc::new(Recorder::default());
    (h.attach(id, rec.clone()).unwrap(), rec)
}

/// How the session ended, read as `AttachInfo::exit` in src/lib.rs says.
fn exited(info: &AttachInfo, rec: &Recorder) -> ExitInfo {
    info.exit.clone().unwrap_or_else(|| rec.exit())
}

/// What an attached client has received so far: the snapshot, then every output frame.
fn text_after_attach(info: &AttachInfo, rec: &Recorder) -> Vec<u8> {
    [info.snapshot.clone(), rec.output()].concat()
}

#[test]
fn echo_through_a_real_pty() {
    let h = host();
    let id = h
        .spawn(
            SpawnRequest::default()
                .with_command("/bin/cat")
                .with_size(80, 24),
        )
        .unwrap()
        .id;
    let (info, rec) = attach(&h, &id);
    let me = info.attachment;
    h.write(&id, Some(me), b"hello terminal\n").unwrap();
    rec.wait_until("echo", |f| contains(&output_of(f), "hello terminal"));
    let s = h.stats(&id).unwrap();
    assert_eq!(s.bytes_out, 15);
    assert!(s.bytes_in >= 15 && s.frames >= 1 && s.frame_bytes >= 15);
    assert!(s.mean_frame_size > 0.0 && s.parse_ns_per_byte > 0.0);
    h.kill(&id, None).unwrap();
    rec.exit();
}

#[test]
fn a_host_variable_that_is_not_utf8_is_left_out_of_the_childs_environment() {
    use std::os::unix::ffi::OsStrExt;
    const NAME: &str = "TERMINAL_HOST_TEST_NOT_UTF8";
    if std::env::var_os(NAME).is_none() {
        // A test cannot safely set a variable of its own process, so it runs itself with one.
        let test = "a_host_variable_that_is_not_utf8_is_left_out_of_the_childs_environment";
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", test, "--nocapture"])
            .env(NAME, std::ffi::OsStr::from_bytes(b"caf\xe9"))
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        return;
    }
    let h = host();
    let id = sh(&h, &format!("echo \"set=[${{{NAME}+yes}}] $TERM\""));
    let (info, rec) = attach(&h, &id);
    exited(&info, &rec);
    let out = text_after_attach(&info, &rec);
    assert!(contains(&out, "set=[] xterm-256color"), "{out:?}");
}

#[test]
fn spawn_environment_sets_term_colorterm_and_term_program() {
    let h = host();
    let id = sh(
        &h,
        "echo \"$TERM $COLORTERM $TERM_PROGRAM\"; printf '%s' \"${LANG:+lang}\"",
    );
    let (info, rec) = attach(&h, &id);
    exited(&info, &rec);
    let out = text_after_attach(&info, &rec);
    assert!(
        contains(&out, "xterm-256color truecolor terminal-host"),
        "{}",
        String::from_utf8_lossy(&out)
    );
    assert!(contains(&out, "lang"));
}

#[test]
fn env_policy_and_spawn_policy_apply() {
    let allowed = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let h = host_with(
        HostConfig::default()
            .with_env_policy(Arc::new(StripEnv(vec!["HOME".into()])))
            .with_spawn_policy(Arc::new(CwdAllowlist::new([allowed.path()]))),
    );
    let req = |cwd: &std::path::Path| {
        SpawnRequest::default()
            .with_command("/bin/sh")
            .with_args(["-c", "echo home=[$HOME]"])
            .with_cwd(cwd)
            .with_size(80, 24)
    };
    assert!(matches!(
        h.spawn(req(other.path())),
        Err(HostError::Refused(_))
    ));
    let id = h.spawn(req(allowed.path())).unwrap().id;
    let (info, rec) = attach(&h, &id);
    exited(&info, &rec);
    assert!(contains(&text_after_attach(&info, &rec), "home=[]"));
}

/// The folder `pwd` reports for `req`, with the one in the session's info.
fn started_in(h: &InProcessHost, req: SpawnRequest) -> Result<(String, String), HostError> {
    // Wide, so the path stays on one line.
    let info = h.spawn(req.with_size(1000, 24))?;
    wait_for_exit(h, &info.id);
    let mut screen = AlacrittyScreen::new(1000, 24);
    screen.feed(&attach(h, &info.id).0.snapshot);
    let shown = String::from_utf8(screen.snapshot()).unwrap();
    Ok((shown, info.cwd))
}

#[test]
fn a_folder_that_is_gone_is_replaced_by_the_default_and_checked_again() {
    let dir = tempfile::tempdir().unwrap();
    let gone = dir.path().join("gone");
    let file = dir.path().join("file");
    let fallback = dir.path().join("default");
    let chosen = dir.path().join("chosen-by-the-caller");
    for d in [&gone, &fallback, &chosen] {
        std::fs::create_dir(d).unwrap();
    }
    std::fs::write(&file, "").unwrap();
    // Made while the folder is there, as a worktree list would be.
    let without_fallback = CwdAllowlist::new([&gone, &file]);
    let with_fallback = CwdAllowlist::new([&gone, &file, &fallback]);
    std::fs::remove_dir(&gone).unwrap();
    let host = |policy| {
        host_with(
            HostConfig::default()
                .with_spawn_policy(Arc::new(policy))
                .with_default_cwd(&fallback),
        )
    };
    let req = |cwd: &std::path::Path| {
        SpawnRequest::default()
            .with_command("/bin/sh")
            .with_args(["-c", "pwd -P"])
            .with_env("HOME", chosen.to_str().unwrap())
            .with_cwd(cwd)
    };

    let listed = host(with_fallback);
    for cwd in [&gone, &file] {
        let (shown, info) = started_in(&listed, req(cwd)).unwrap();
        let real = fallback.canonicalize().unwrap();
        assert!(shown.contains(real.to_str().unwrap()), "{shown:?}");
        assert_eq!(info, fallback.to_str().unwrap());
    }

    let unlisted = host(without_fallback);
    for cwd in [&gone, &file] {
        let Err(HostError::Refused(why)) = unlisted.spawn(req(cwd)) else {
            panic!("a default folder off the list was allowed");
        };
        assert!(why.contains("nor is the default permitted"), "{why}");
        assert!(!why.contains(fallback.to_str().unwrap()), "{why}");
    }
    // Off the list, a folder that is missing is refused in the same words as one that is there.
    for cwd in [&chosen, &dir.path().join("missing")] {
        for h in [&listed, &unlisted] {
            let Err(HostError::Refused(why)) = h.spawn(req(cwd)) else {
                panic!("a folder off the list was allowed");
            };
            assert_eq!(why, format!("cwd not permitted: {}", cwd.display()));
        }
    }
    assert!(unlisted.list().is_empty());
}

#[test]
fn a_folder_removed_after_the_policy_allowed_it_fails_the_spawn() {
    /// Runs after the policy, and removes the folder the policy allowed.
    struct Remove(std::path::PathBuf);
    impl terminal_host::EnvPolicy for Remove {
        fn filter(&self, _: &mut std::collections::BTreeMap<String, String>) {
            let _ = std::fs::remove_dir(&self.0);
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let allowed = dir.path().join("allowed");
    std::fs::create_dir(&allowed).unwrap();
    let h = host_with(
        HostConfig::default()
            .with_spawn_policy(Arc::new(CwdAllowlist::new([&allowed])))
            .with_env_policy(Arc::new(Remove(allowed.clone()))),
    );
    let got = h.spawn(
        SpawnRequest::default()
            .with_command("/bin/cat")
            .with_cwd(&allowed),
    );
    assert!(
        matches!(&got, Err(HostError::Pty(why)) if why.contains("is gone")),
        "{got:?}"
    );
    assert!(h.list().is_empty());
}

#[test]
fn a_request_without_a_cwd_starts_in_the_hosts_default_cwd() {
    let dir = tempfile::tempdir().unwrap();
    let h = host_with(HostConfig::default().with_default_cwd(dir.path().to_path_buf()));
    let id = h
        .spawn(
            SpawnRequest::default()
                .with_command("/bin/sh")
                .with_args(["-c", "pwd -P"])
                .with_size(80, 24),
        )
        .unwrap()
        .id;
    let (info, rec) = attach(&h, &id);
    exited(&info, &rec);
    let want = dir.path().canonicalize().unwrap();
    assert!(
        contains(&text_after_attach(&info, &rec), want.to_str().unwrap()),
        "shell did not start in {}",
        want.display()
    );
}

#[test]
fn spawn_policy_check_env_sees_the_request_env_and_refuses() {
    struct NoEnv;
    impl terminal_host::SpawnPolicy for NoEnv {
        fn check(&self, _: &terminal_host::ResolvedSpawn) -> Result<(), String> {
            Ok(())
        }
        fn check_env(
            &self,
            env: &std::collections::BTreeMap<String, String>,
        ) -> Result<(), String> {
            if env.is_empty() {
                Ok(())
            } else {
                Err("no env".into())
            }
        }
    }
    let h = host_with(HostConfig::default().with_spawn_policy(Arc::new(NoEnv)));
    let req = |env: &[(&str, &str)]| {
        SpawnRequest::default()
            .with_command("/bin/sh")
            .with_args(["-c", "true"])
            .with_envs(env.iter().copied())
    };
    assert!(matches!(
        h.spawn(req(&[("DYLD_INSERT_LIBRARIES", "/x")])),
        Err(HostError::Refused(_))
    ));
    assert!(h.spawn(req(&[])).is_ok());
}

#[test]
fn spawn_needs_a_profile_or_command_and_rejects_unknown_profile() {
    let h = host();
    assert!(matches!(
        h.spawn(SpawnRequest::default()),
        Err(HostError::NothingToSpawn)
    ));
    let r = SpawnRequest::default().with_profile("no-such-shell");
    assert!(matches!(h.spawn(r), Err(HostError::NoProfile(_))));
}

#[test]
fn resize_applies_to_the_pty_and_follows_the_size_owner() {
    let h = host();
    let id = sh(&h, "while read l; do stty size; done");
    let (a, ra) = attach(&h, &id);
    let (b, rb) = attach(&h, &id);

    // The first attachment owns the size until another has focus or input.
    h.resize(&id, a.attachment, 100, 30).unwrap();
    h.resize(&id, b.attachment, 60, 20).unwrap(); // stored, not applied
    rb.wait_until("Resized to 100x30", |f| {
        f.iter().any(|x| {
            x.body
                == Body::Resized {
                    cols: 100,
                    rows: 30,
                }
        })
    });
    h.write(&id, Some(a.attachment), b"\n").unwrap();
    ra.wait_until("stty 100x30", |f| contains(&output_of(f), "30 100"));
    assert_eq!((h.list()[0].cols, h.list()[0].rows), (100, 30));

    // B takes focus: its own size is applied and A is told.
    h.focus(&id, b.attachment).unwrap();
    ra.wait_until("Resized to 60x20", |f| {
        f.iter()
            .any(|x| x.body == Body::Resized { cols: 60, rows: 20 })
    });
    h.write(&id, Some(b.attachment), b"\n").unwrap();
    rb.wait_until("stty 60x20", |f| contains(&output_of(f), "20 60"));
    h.kill(&id, None).unwrap();
}

#[test]
fn an_attachment_that_takes_over_the_size_is_told_it() {
    let h = host();
    let id = sh(&h, "cat");
    let (_a, _ra) = attach(&h, &id);
    let (b, rb) = attach(&h, &id);
    // B reports its size before its focus, so it is told to draw at A's.
    h.resize(&id, b.attachment, 120, 40).unwrap();
    h.focus(&id, b.attachment).unwrap();
    let sizes: Vec<_> = rb
        .wait_until("two sizes", |f| f.len() >= 2)
        .into_iter()
        .map(|f| f.body)
        .collect();
    let resized = |cols, rows| Body::Resized { cols, rows };
    assert_eq!(sizes, [resized(80, 24), resized(120, 40)]);
    assert_eq!((h.list()[0].cols, h.list()[0].rows), (120, 40));
    h.kill(&id, None).unwrap();
}

#[test]
fn a_non_owner_reporting_another_size_is_told_the_ptys() {
    let h = host();
    let id = sh(&h, "while read l; do stty size; done");
    let (a, _ra) = attach(&h, &id);
    h.resize(&id, a.attachment, 100, 30).unwrap();

    // B joins afterwards. The PTY does not change, so only the reply to B's own
    // resize can tell it what size to render at.
    let (b, rb) = attach(&h, &id);
    assert_eq!((b.cols, b.rows), (100, 30));
    h.resize(&id, b.attachment, 60, 20).unwrap();
    rb.wait_until("Resized to 100x30", |f| {
        f.iter().any(|x| {
            x.body
                == Body::Resized {
                    cols: 100,
                    rows: 30,
                }
        })
    });
    assert_eq!((h.list()[0].cols, h.list()[0].rows), (100, 30));

    // Reporting the PTY's own size needs no answer.
    let before = rb.frames.lock().unwrap().len();
    h.resize(&id, b.attachment, 100, 30).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    assert!(
        rb.frames.lock().unwrap()[before..]
            .iter()
            .all(|x| !matches!(x.body, Body::Resized { .. }))
    );
    h.kill(&id, None).unwrap();
}

#[test]
fn close_sends_sighup_to_the_process_group() {
    let h = host_with(HostConfig::default().with_sigkill_timeout(Duration::from_secs(10)));
    // sh -c with two commands stays a shell; sleep is a child in the group.
    let id = sh(&h, "echo ready; sleep 30; echo unreachable");
    let (info, rec) = attach(&h, &id);
    // The echo may land before the attach, then it is in the snapshot.
    rec.wait_until("ready", |f| {
        contains(&[info.snapshot.clone(), output_of(f)].concat(), "ready")
    });
    let t = Instant::now();
    h.kill(&id, None).unwrap();
    let exit = rec.exit();
    assert!(
        t.elapsed() < Duration::from_secs(5),
        "SIGHUP should end it long before SIGKILL"
    );
    assert!(
        exit.signal.as_deref().is_some_and(|s| s.contains("Hangup")),
        "{exit:?}"
    );
    assert_eq!(
        exit.code, None,
        "a signal ended it, so there is no exit code"
    );
    assert!(!contains(&rec.output(), "unreachable"));
}

#[test]
fn close_escalates_to_sigkill_after_the_timeout() {
    let timeout = Duration::from_millis(400);
    let h = host_with(HostConfig::default().with_sigkill_timeout(timeout));
    let id = sh(&h, "trap '' HUP; echo ready; while :; do sleep 0.05; done");
    let (info, rec) = attach(&h, &id);
    // The echo may land before the attach, then it is in the snapshot.
    rec.wait_until("ready", |f| {
        contains(&[info.snapshot.clone(), output_of(f)].concat(), "ready")
    });
    let t = Instant::now();
    h.kill(&id, None).unwrap();
    let exit = rec.exit();
    assert!(
        t.elapsed() >= timeout,
        "killed before the timeout: {:?}",
        t.elapsed()
    );
    assert!(
        exit.signal.as_deref().is_some_and(|s| s.contains("Killed")),
        "{exit:?}"
    );
}

#[test]
fn killing_an_exited_session_forgets_it() {
    let h = host();
    let id = sh(&h, "exit 3");
    let (info, rec) = attach(&h, &id);
    assert_eq!(exited(&info, &rec).code, Some(3));
    assert_eq!(h.list()[0].exit.as_ref().and_then(|e| e.code), Some(3));
    h.kill(&id, None).unwrap();
    assert!(h.list().is_empty());
    assert!(matches!(h.stats(&id), Err(HostError::NoSession(_))));
}

fn process_exists(pid: i32) -> bool {
    rustix::process::Pid::from_raw(pid)
        .is_some_and(|p| rustix::process::test_kill_process(p).is_ok())
}

#[test]
fn dropping_the_host_kills_every_session() {
    let h = host();
    let a = sh(&h, "sleep 60");
    let b = sh(&h, "sleep 60");
    let pids: Vec<i32> = h.list().iter().map(|s| s.pid as i32).collect();
    assert_eq!(pids.len(), 2);
    let _ = (a, b);
    drop(h);
    let deadline = Instant::now() + Duration::from_secs(5);
    for pid in pids {
        // Signal 0 fails with ESRCH once the process is gone and reaped.
        while process_exists(pid) {
            assert!(
                Instant::now() < deadline,
                "pid {pid} still alive after host drop"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

#[test]
fn flow_control_pauses_above_the_high_watermark_and_resumes_below_the_low() {
    const HIGH: u64 = PAUSE_ABOVE_UNACKED;
    const LOW: u64 = RESUME_BELOW_UNACKED;
    const TOTAL: u64 = 6 * 1024 * 1024;
    let h = host();
    let id = sh(&h, &format!("head -c {TOTAL} /dev/zero | tr '\\0' x"));
    let (info, rec) = attach(&h, &id);
    let me = info.attachment;
    let received = || rec.output_len();

    // Never acking: output stalls a little past the high watermark (one
    // coalesced flush of overshoot) and the pause is counted.
    rec.wait_output_over("pause", HIGH);
    std::thread::sleep(Duration::from_millis(600));
    let stalled = received();
    assert!(stalled > HIGH, "paused too early at {stalled}");
    assert!(
        stalled <= HIGH + 64 * 1024 + 16 * 1024,
        "did not pause: {stalled}"
    );
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(received(), stalled, "output moved while paused");
    assert_eq!(h.stats(&id).unwrap().pauses, 1);

    // Acking down to 10,000 above the low mark is still not enough to resume.
    h.ack(&id, me, stalled - LOW - 10_000).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(received(), stalled, "resumed above the low watermark");

    // Below the low mark it resumes and then drains with acks.
    h.ack(&id, me, 20_000).unwrap();
    rec.wait_output_over("resume", stalled);
    let mut acked = stalled - LOW + 10_000;
    loop {
        let got = received();
        if got > acked {
            let _ = h.ack(&id, me, got - acked);
            acked = got;
        }
        if got == TOTAL {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    rec.exit();
    let s = h.stats(&id).unwrap();
    assert!(s.pauses >= 1 && s.paused_ms > 0.0);
    assert_eq!(s.bytes_in, TOTAL);
}

#[test]
fn attach_snapshot_and_seq_lose_and_repeat_nothing_under_concurrent_output() {
    let h = host();
    // The script waits for a line, so nothing is printed before A attaches.
    let id = sh(
        &h,
        "read go; i=0; while [ $i -lt 4000 ]; do echo line$i; i=$((i+1)); \
         if [ $((i % 200)) -eq 0 ]; then sleep 0.02; fi; done",
    );
    let (a_info, a) = attach(&h, &id);
    assert_eq!(a_info.seq, 0);
    h.write(&id, Some(a_info.attachment), b"\n").unwrap();
    a.wait_until("some output", |f| contains(&output_of(f), "line"));

    let (b_info, b) = attach(&h, &id);
    assert!(b_info.seq > 0, "attach landed before any output");
    exited(&a_info, &a);
    exited(&b_info, &b);

    let full = a.output();
    assert!(contains(&full, "line3999"));
    assert!(
        b_info.seq < full.len() as u64,
        "attach landed after the output ended"
    );
    let b_frames = b.frames.lock().unwrap().clone();
    let mut next = b_info.seq;
    let mut joined = Vec::new();
    for f in &b_frames {
        if let Body::Output { data } = &f.body {
            assert_eq!(f.seq, next, "gap or repeat in the stream");
            next += data.len() as u64;
            joined.extend_from_slice(data);
        }
    }
    assert_eq!(joined, full[b_info.seq as usize..]);
    // The snapshot covers the stream up to seq: a client that paints it and
    // then B's frames ends on the screen that A's whole stream produces.
    let screen_after = |bytes: &[&[u8]]| {
        let mut m = AlacrittyScreen::new(80, 24);
        for b in bytes {
            m.feed(b);
        }
        m.snapshot()
    };
    assert_eq!(
        screen_after(&[b"\x1bc", &b_info.snapshot, &joined]),
        screen_after(&[&full]),
    );
}

#[test]
fn a_lagging_secondary_is_resynced_with_a_reset_and_a_fresh_snapshot() {
    let h = host();
    let id = sh(&h, "cat");
    let (a, _ra) = attach(&h, &id);
    let (_b, rb) = attach(&h, &id);
    h.write(&id, Some(a.attachment), b"one\n").unwrap();
    rb.wait_until("one", |f| contains(&output_of(f), "one"));

    rb.lag.store(true, Ordering::SeqCst);
    h.write(&id, Some(a.attachment), b"two\n").unwrap();
    // `two` comes twice, as the terminal's echo and from cat. Both must have
    // reached this sink: one that comes after `lag` is cleared is delivered, or
    // is resynced before `three`. If they come in two frames, the second is
    // refused as a snapshot of the whole screen, so one frame holds both.
    rb.wait_refused("both twos", |frames| {
        frames.iter().any(|f| {
            let out = output_of(std::slice::from_ref(f));
            String::from_utf8_lossy(&out).matches("two").count() == 2
        })
    });
    assert!(
        !contains(&rb.output(), "two"),
        "the lagging sink should have dropped it"
    );

    rb.lag.store(false, Ordering::SeqCst);
    h.write(&id, Some(a.attachment), b"three\n").unwrap();
    let frames = rb.wait_until("resync", |f| contains(&output_of(f), "three"));
    let resync = frames
        .iter()
        .find_map(|f| match &f.body {
            Body::Output { data } if data.starts_with(b"\x1bc") => Some(data.clone()),
            _ => None,
        })
        .expect("a reset-prefixed resync frame");
    // The resync's snapshot redraws the whole screen, including the dropped output.
    assert!(contains(&resync, "one") && contains(&resync, "two") && contains(&resync, "three"));
    h.kill(&id, None).unwrap();
}

#[test]
fn osc_events_become_frames_and_update_session_info() {
    let h = host();
    // The shell waits for a line, so that nothing is printed before the client attaches: an
    // event sent earlier is not replayed.
    let id = sh(
        &h,
        "read go; printf '\\033]0;my title\\007\\033]7;file://h/tmp/a%%20b\\033\\\\\
         \\033]633;E;make test\\007\\033]133;C\\007\\033]133;D;2\\007\\007'; sleep 0.2",
    );
    let (info, rec) = attach(&h, &id);
    h.write(&id, Some(info.attachment), b"\n").unwrap();
    let frames = rec.wait_until("osc", |f| f.iter().any(|x| x.body == Body::Bell));
    let bodies: Vec<_> = frames.iter().map(|f| &f.body).collect();
    assert!(bodies.contains(&&Body::Title {
        title: "my title".into()
    }));
    assert!(bodies.contains(&&Body::Cwd {
        path: "/tmp/a b".into()
    }));
    assert!(bodies.contains(&&Body::CommandStarted));
    assert!(bodies.contains(&&Body::CommandFinished { exit: Some(2) }));
    let info = &h.list()[0];
    assert_eq!(info.title, "my title");
    assert_eq!(info.cwd, "/tmp/a b");
    assert_eq!(info.last_command.as_deref(), Some("make test"));
    assert_eq!(info.last_exit, Some(2));
}

#[test]
fn coalescer_batches_small_writes_and_stats_report_it() {
    let h = host();
    let id = sh(
        &h,
        "i=0; while [ $i -lt 200 ]; do echo $i; i=$((i+1)); done",
    );
    let (info, rec) = attach(&h, &id);
    exited(&info, &rec);
    let s = h.stats(&id).unwrap();
    let outputs = rec
        .frames
        .lock()
        .unwrap()
        .iter()
        .filter(|f| matches!(f.body, Body::Output { .. }))
        .count();
    assert!(
        outputs < 200,
        "{outputs} frames for 200 lines: not coalesced"
    );
    assert!(s.mean_coalesce_delay_us > 0.0 && s.max_coalesce_delay_us >= s.mean_coalesce_delay_us);
}

#[test]
fn detached_attachment_is_gone() {
    let h = host();
    let id = sh(&h, "cat");
    let (a, _) = attach(&h, &id);
    h.detach(&id, a.attachment).unwrap();
    assert!(matches!(
        h.detach(&id, a.attachment),
        Err(HostError::NoAttachment(..))
    ));
    assert!(matches!(
        h.ack(&id, a.attachment, 1),
        Err(HostError::NoAttachment(..))
    ));
    h.kill(&id, None).unwrap();
}

#[test]
fn profiles_are_detected_and_extras_replace_by_id() {
    let h = host();
    assert!(h.profiles().iter().any(|p| p.id == "sh"));
    let extra = terminal_host::Profile {
        id: "sh".into(),
        name: "custom".into(),
        path: "/bin/sh".into(),
        args: vec![],
        env: Default::default(),
        is_default: false,
        takes_args: false,
    };
    let h = host_with(HostConfig::default().with_extra_profiles(vec![extra]));
    let sh: Vec<_> = h.profiles().into_iter().filter(|p| p.id == "sh").collect();
    assert_eq!(sh.len(), 1);
    assert_eq!(sh[0].name, "custom");
}

fn echo_profile(id: &str, takes_args: bool) -> terminal_host::Profile {
    terminal_host::Profile {
        id: id.into(),
        name: id.into(),
        path: "/bin/echo".into(),
        args: vec!["base".into()],
        env: Default::default(),
        is_default: false,
        takes_args,
    }
}

fn echo_with(h: &InProcessHost, profile: &str, args: &[&str]) -> String {
    let id = h
        .spawn(
            SpawnRequest::default()
                .with_profile(profile)
                .with_args(args.iter().copied())
                .with_cwd(std::env::temp_dir())
                .with_size(80, 24),
        )
        .unwrap()
        .id;
    let (info, rec) = attach(h, &id);
    exited(&info, &rec);
    String::from_utf8_lossy(&text_after_attach(&info, &rec)).into_owned()
}

#[test]
fn request_args_are_appended_only_for_a_profile_that_takes_them() {
    let h = host_with(HostConfig::default().with_extra_profiles(vec![
        echo_profile("takes", true),
        echo_profile("fixed", false),
    ]));
    let taken = echo_with(&h, "takes", &["--resume", "abc"]);
    assert!(contains(taken.as_bytes(), "base --resume abc"), "{taken:?}");
    let ignored = echo_with(&h, "fixed", &["--resume", "abc"]);
    assert!(contains(ignored.as_bytes(), "base"), "{ignored:?}");
    assert!(!contains(ignored.as_bytes(), "--resume"), "{ignored:?}");
}

#[test]
fn the_spawn_policy_sees_the_merged_args() {
    struct Deny;
    impl terminal_host::SpawnPolicy for Deny {
        fn check(&self, s: &terminal_host::ResolvedSpawn) -> Result<(), String> {
            if s.args.iter().any(|a| a == "evil") {
                Err("no".into())
            } else {
                Ok(())
            }
        }
    }
    let h = host_with(
        HostConfig::default()
            .with_extra_profiles(vec![echo_profile("takes", true)])
            .with_spawn_policy(Arc::new(Deny)),
    );
    let r = SpawnRequest::default()
        .with_profile("takes")
        .with_args(["evil"])
        .with_cwd(std::env::temp_dir());
    assert!(matches!(h.spawn(r), Err(HostError::Refused(_))));
}

#[test]
fn output_a_paused_reader_still_holds_is_delivered_after_the_child_exits() {
    // Kill an endless writer once reading pauses. What the PTY buffer still holds varies by OS,
    // so the test does not count it: every byte read off the PTY must be delivered.
    let h = host();
    let id = sh(&h, "yes abcdefghijklmnopqrstuvwxyz");
    let (_info, rec) = attach(&h, &id);
    // Never ack. Wait for the pause.
    let deadline = Instant::now() + Duration::from_secs(20);
    while h.stats(&id).unwrap().pauses == 0 {
        assert!(Instant::now() < deadline, "reading never paused");
        std::thread::sleep(Duration::from_millis(20));
    }
    h.kill(&id, None).unwrap();
    rec.exit();
    let deadline = Instant::now() + Duration::from_secs(20);
    let (delivered, stats) = loop {
        let delivered = rec.output().len() as u64;
        let stats = h.stats(&id).unwrap();
        if delivered == stats.bytes_in || Instant::now() >= deadline {
            break (delivered, stats);
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(
        delivered > PAUSE_ABOVE_UNACKED,
        "delivered only {delivered} bytes"
    );
    assert_eq!(delivered, stats.bytes_in, "tail dropped at exit");
    assert_eq!(stats.pauses, 1);
}

#[test]
fn detaching_the_owner_hands_the_size_to_the_next_attachment() {
    let h = host();
    let id = sh(&h, "while read l; do stty size; done");
    let (a, _ra) = attach(&h, &id);
    let (b, rb) = attach(&h, &id);
    h.resize(&id, a.attachment, 100, 30).unwrap();
    h.resize(&id, b.attachment, 60, 20).unwrap(); // stored, not applied
    // B, drawing at A's size, reports its own fitted size and is told A's.
    rb.wait_until("Resized to 100x30", |f| {
        f.iter().any(|x| {
            x.body
                == Body::Resized {
                    cols: 100,
                    rows: 30,
                }
        })
    });
    let before = rb.frames.lock().unwrap().len();
    h.detach(&id, a.attachment).unwrap();
    assert_eq!((h.list()[0].cols, h.list()[0].rows), (60, 20));
    // The new owner is told its size unprompted, so it can leave the previous owner's.
    rb.wait_until("Resized to 60x20 after the handoff", |f| {
        f[before..]
            .iter()
            .any(|x| x.body == Body::Resized { cols: 60, rows: 20 })
    });
    h.write(&id, Some(b.attachment), b"\n").unwrap();
    rb.wait_until("stty 60x20", |f| contains(&output_of(f), "20 60"));
    h.kill(&id, None).unwrap();
}

/// One session's worst echo wait in the coalescer, after a warm-up write, in microseconds.
fn worst_echo_wait_us() -> f64 {
    let h = host();
    // Let `cat` settle, then write one byte at a time, each after a quiet spell.
    let id = sh(&h, "cat");
    let (info, rec) = attach(&h, &id);
    std::thread::sleep(Duration::from_millis(100));
    // The first write wakes cold threads; it is not what the test measures.
    h.write(&id, Some(info.attachment), b"w").unwrap();
    rec.wait_until("warm-up echo", |f| !output_of(f).is_empty());
    let mut worst: f64 = 0.0;
    for _ in 0..5 {
        std::thread::sleep(Duration::from_millis(50));
        let before = rec.output().len();
        h.write(&id, Some(info.attachment), b"x").unwrap();
        rec.wait_until("echo", |f| output_of(f).len() > before);
        worst = worst.max(h.stats(&id).unwrap().max_coalesce_delay_us);
    }
    h.kill(&id, None).unwrap();
    worst
}

#[test]
fn first_output_after_idle_is_flushed_at_once_not_after_the_window() {
    // A flush held for the 5 ms window waits at least 5000 us every time. A loaded machine can
    // stall one run past the bound, so the claim holds when any of three runs stays under it.
    let waits: Vec<f64> = (0..3)
        .map(|_| worst_echo_wait_us())
        .scan(false, |done, w| {
            if *done {
                return None;
            }
            *done = w < 3_000.0;
            Some(w)
        })
        .collect();
    assert!(
        waits.last().is_some_and(|w| *w < 3_000.0),
        "echoes waited {waits:?} us in the coalescer"
    );
}

#[test]
fn output_inside_the_window_is_still_coalesced_after_a_leading_flush() {
    let h = host();
    let id = sh(
        &h,
        "i=0; while [ $i -lt 2000 ]; do echo $i; i=$((i+1)); done",
    );
    let (info, rec) = attach(&h, &id);
    exited(&info, &rec);
    let outputs = rec
        .frames
        .lock()
        .unwrap()
        .iter()
        .filter(|f| matches!(f.body, Body::Output { .. }))
        .count();
    assert!(outputs < 400, "{outputs} frames for 2000 lines");
}

/// Asks for the primary device attributes (after a `go` line when `wait`), then prints up to a
/// second's answer with ESC as `E`, then ` end`.
fn query_script(wait: bool) -> String {
    format!(
        "stty -echo; {} stty raw min 0 time 10; printf '\\033[c'; \
         dd bs=1 count=5 2>/dev/null | tr '\\033' E; printf ' end'",
        if wait { "read -r go;" } else { "" }
    )
}

fn wait_for_exit(h: &InProcessHost, id: &SessionId) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while !h.list().iter().any(|s| &s.id == id && s.exit.is_some()) {
        assert!(Instant::now() < deadline, "timed out waiting for exit");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_query_no_view_receives_is_answered_by_the_host() {
    let h = host();
    let id = sh(&h, &query_script(false));
    // Nobody is attached when the shell asks, so the host must answer or `dd` reads nothing.
    wait_for_exit(&h, &id);
    // Attached after the exit: the snapshot holds everything.
    let out = attach(&h, &id).0.snapshot;
    assert!(
        contains(&out, "E[?6c end"),
        "{}",
        String::from_utf8_lossy(&out)
    );
}

#[test]
fn a_blocked_write_does_not_stop_the_output_it_waits_for() {
    // `cat` echoes a big input that holds queries. Nobody is attached, so the host answers them,
    // while the write is blocked on `cat`, and `cat` on its output being read.
    let h = Arc::new(host());
    let id = sh(&h, "stty raw -echo; echo ready; exec cat");
    let deadline = Instant::now() + Duration::from_secs(15);
    while h.stats(&id).unwrap().bytes_in == 0 {
        assert!(Instant::now() < deadline, "the program never started");
        std::thread::sleep(Duration::from_millis(10));
    }
    let (done, wrote) = std::sync::mpsc::channel();
    let (writer_host, writer_id) = (Arc::clone(&h), id.clone());
    // Not joined: a write that stays blocked would hang the test instead of failing it.
    std::thread::spawn(move || {
        let line = [&[b'x'; 1000][..], b"\x1b[c"].concat();
        let _ = done.send(writer_host.write(&writer_id, None, &line.repeat(1000)));
    });
    let result = wrote.recv_timeout(Duration::from_secs(15));
    h.kill(&id, None).unwrap();
    result.expect("the write never finished").unwrap();
}

#[test]
fn a_program_that_asks_and_never_reads_does_not_stop_its_own_output() {
    // The answers fill the PTY's input, then the writing of them blocks.
    let h = host();
    let id = sh(&h, "stty raw -echo; yes \"$(printf '\\033[c')\"");
    let deadline = Instant::now() + Duration::from_secs(15);
    while h.stats(&id).unwrap().bytes_in < 1024 * 1024 {
        assert!(Instant::now() < deadline, "the output stopped");
        std::thread::sleep(Duration::from_millis(10));
    }
    h.kill(&id, None).unwrap();
}

#[test]
fn a_query_a_view_receives_is_left_to_the_view() {
    let h = host();
    let id = sh(&h, &query_script(true));
    let (info, rec) = attach(&h, &id);
    h.write(&id, Some(info.attachment), b"go\n").unwrap();
    // The recorder is the view and does not answer, so nothing comes back.
    exited(&info, &rec);
    let out = text_after_attach(&info, &rec);
    assert!(contains(&out, "end"), "{}", String::from_utf8_lossy(&out));
    assert!(
        !contains(&out, "E[?6c"),
        "{}",
        String::from_utf8_lossy(&out)
    );
}

#[test]
fn a_spawn_with_no_size_starts_at_80_by_24() {
    let h = host();
    let info = h
        .spawn(
            SpawnRequest::default()
                .with_command("/bin/sh")
                .with_args(["-c", "stty size"]),
        )
        .unwrap();
    assert_eq!((info.cols, info.rows), (80, 24));
    wait_for_exit(&h, &info.id);
    assert!(contains(&attach(&h, &info.id).0.snapshot, "24 80"));
}

#[test]
fn an_attachment_is_told_of_the_exit_exactly_once() {
    // Attach right after spawn, as the child exits: whichever window the attach
    // lands in, `info.exit` or an `Exit` frame ends it, never both.
    let h = host();
    for _ in 0..20 {
        let id = sh(&h, "echo hi");
        let (info, rec) = attach(&h, &id);
        match &info.exit {
            Some(_) => {
                std::thread::sleep(Duration::from_millis(5));
                let frames = rec.frames.lock().unwrap();
                assert!(
                    !frames.iter().any(|f| matches!(f.body, Body::Exit { .. })),
                    "exit in both info and a frame"
                );
                assert!(frames.is_empty(), "frames after the exit: {frames:?}");
            }
            None => {
                let frames = rec.wait_until("exit", |f| {
                    f.iter().any(|x| matches!(x.body, Body::Exit { .. }))
                });
                let n = frames
                    .iter()
                    .filter(|f| matches!(f.body, Body::Exit { .. }))
                    .count();
                assert_eq!(n, 1);
                assert!(matches!(
                    frames.last().map(|f| &f.body),
                    Some(Body::Exit { .. })
                ));
            }
        }
    }
}
