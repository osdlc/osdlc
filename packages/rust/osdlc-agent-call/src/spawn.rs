//! Spawning the agent through the command seam: its own process group,
//! output decoded and capped as it arrives, a timeout and cancellation.

use std::ffi::{OsStr, OsString};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use command_seam::{
    CommandRunner, EnvMode, Outcome, OutputStream, ProcessGroups, RunObserver, RunOptions,
    SpawnRunner, StopReason, signal_name, which_absolute,
};

use crate::adapters::{CutShortBy, RawProcessOutput, Stream};
use crate::env::is_bare_path_lookup;

/// Wait between SIGTERM and SIGKILL on timeout, cancel or the output cap.
pub(crate) const KILL_GRACE: Duration = Duration::from_secs(5);

/// Stops a running call from another thread, or keeps one from starting.
/// Clones share one state.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    /// A token that has not been cancelled.
    pub fn new() -> Self {
        Self::default()
    }

    /// Cancels every call given this token or a clone of it, now and from now
    /// on: a running agent's process group gets SIGTERM, then SIGKILL after
    /// 5 s, and a call not yet started spawns nothing.
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    /// Whether [`cancel`](Self::cancel) has been called.
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// The length of the incomplete UTF-8 sequence at the end of `buf`: 0 when
/// it ends on a character boundary, else the 1-3 bytes of a multi-byte
/// character whose remaining bytes have not arrived.
pub fn incomplete_utf8_tail(buf: &[u8]) -> usize {
    for i in 1..=buf.len().min(3) {
        let byte = buf[buf.len() - i];
        if byte & 0xc0 == 0x80 {
            continue; // a continuation byte: keep looking for the lead
        }
        let need = if byte >= 0xf0 {
            4
        } else if byte >= 0xe0 {
            3
        } else if byte >= 0xc0 {
            2
        } else {
            1
        };
        return if need > i { i } else { 0 };
    }
    0
}

/// One output stream, decoded as it arrives, with an optional byte cap that
/// truncates on a character boundary. A UTF-8 sequence split across two
/// reads is decoded whole.
#[derive(Debug, Default)]
pub struct StreamCollector {
    /// The text decoded so far.
    pub text: String,
    /// The cap was passed: later data is dropped.
    pub capped: bool,
    cap: Option<u64>,
    bytes: u64,
    /// Trailing bytes of an incomplete character, not decoded yet.
    carry: Vec<u8>,
}

impl StreamCollector {
    /// A collector with an optional byte cap.
    pub fn new(cap: Option<u64>) -> Self {
        Self {
            cap,
            ..Self::default()
        }
    }

    /// Takes one chunk, handing each piece of new text to `emit`. Returns
    /// `true` when this chunk passed the cap.
    pub fn push(&mut self, chunk: &[u8], emit: &mut dyn FnMut(&str)) -> bool {
        if self.capped {
            return false;
        }
        let allowed = self.cap.map_or(u64::MAX, |cap| cap - self.bytes);
        let len = chunk.len() as u64;
        if len <= allowed {
            self.accept(chunk, emit);
            return false;
        }
        // Cut at the cap, backed off to the start of the character it
        // splits. `view` starts on a character boundary: `carry` is the start
        // of one.
        let allowed = usize::try_from(allowed).unwrap_or(usize::MAX);
        let mut view = self.carry.clone();
        view.extend_from_slice(chunk);
        let cut = self.carry.len() + allowed;
        let boundary = cut - incomplete_utf8_tail(&view[..cut]);
        if boundary > self.carry.len() {
            self.accept(&chunk[..boundary - self.carry.len()], emit);
        }
        self.capped = true;
        true
    }

    /// Flushes at end of stream. A capped stream holds no partial character
    /// worth keeping.
    pub fn end(&mut self, emit: &mut dyn FnMut(&str)) {
        if !self.capped && !self.carry.is_empty() {
            let rest = String::from_utf8_lossy(&std::mem::take(&mut self.carry)).into_owned();
            self.append(&rest, emit);
        }
    }

    fn append(&mut self, text: &str, emit: &mut dyn FnMut(&str)) {
        if text.is_empty() {
            return;
        }
        self.text.push_str(text);
        emit(text);
    }

    fn accept(&mut self, chunk: &[u8], emit: &mut dyn FnMut(&str)) {
        self.bytes += chunk.len() as u64;
        let mut all = std::mem::take(&mut self.carry);
        all.extend_from_slice(chunk);
        let keep = incomplete_utf8_tail(&all);
        let carry = all.split_off(all.len() - keep);
        let text = String::from_utf8_lossy(&all).into_owned();
        self.append(&text, emit);
        self.carry = carry;
    }
}

/// A caller's output callback.
pub(crate) type OnOutput<'a> = &'a mut (dyn FnMut(&str, Stream) + Send);
/// A caller's spawn callback.
pub(crate) type OnSpawn<'a> = &'a mut (dyn FnMut(u32, &[String]) + Send);

/// What [`spawn_collect`] needs beyond the argv.
pub(crate) struct SpawnOptions<'a> {
    pub(crate) stdin: Option<String>,
    pub(crate) cwd: Option<PathBuf>,
    pub(crate) env: Vec<(OsString, OsString)>,
    pub(crate) timeout: Option<Duration>,
    pub(crate) cancel: Option<CancelToken>,
    pub(crate) max_output_bytes: Option<u64>,
    pub(crate) on_output: Option<OnOutput<'a>>,
    pub(crate) on_spawn: Option<OnSpawn<'a>>,
    pub(crate) groups: ProcessGroups,
    /// The caller's runner; `None` spawns the process.
    pub(crate) runner: Option<&'a dyn CommandRunner>,
}

/// Watches the run: decodes and caps output, calls the callbacks, and asks
/// the seam to stop for a timeout, a cancel or the cap.
struct Watch<'a, 'b> {
    out: StreamCollector,
    err: StreamCollector,
    on_output: Option<OnOutput<'a>>,
    on_spawn: Option<OnSpawn<'a>>,
    argv: &'b [String],
    deadline: Option<Instant>,
    cancel: Option<CancelToken>,
    timed_out: bool,
    cut_short_by: Option<CutShortBy>,
    output_limit: Option<Stream>,
    stdin_error: Option<String>,
    /// The runner reported the run as it happened.
    observed: bool,
}

impl Watch<'_, '_> {
    /// The first timeout or cancel, unless the output cap came first.
    fn check_cut_short(&mut self) {
        if self.output_limit.is_some() {
            return;
        }
        let now = Instant::now();
        if self.deadline.is_some_and(|d| now >= d) {
            self.timed_out = true;
            self.cut_short_by.get_or_insert(CutShortBy::Timeout);
        }
        if self.cancel.as_ref().is_some_and(CancelToken::is_cancelled) {
            self.timed_out = true;
            self.cut_short_by.get_or_insert(CutShortBy::Abort);
        }
    }

    fn emit<'c>(on_output: &'c mut Option<OnOutput<'_>>, stream: Stream) -> impl FnMut(&str) + 'c {
        move |text: &str| {
            // A caller's callback must not end the run: the first panic is
            // caught and stops later calls.
            if let Some(callback) = on_output.as_mut() {
                let ok = catch_unwind(AssertUnwindSafe(|| callback(text, stream))).is_ok();
                if !ok {
                    *on_output = None;
                }
            }
        }
    }

    fn finish(&mut self) {
        {
            let mut emit = Self::emit(&mut self.on_output, Stream::Stdout);
            self.out.end(&mut emit);
        }
        let mut emit = Self::emit(&mut self.on_output, Stream::Stderr);
        self.err.end(&mut emit);
    }
}

impl RunObserver for Watch<'_, '_> {
    fn spawned(&mut self, pid: u32) {
        self.observed = true;
        if let Some(callback) = self.on_spawn.as_mut() {
            // A caller's callback must not end the run.
            let _ = catch_unwind(AssertUnwindSafe(|| callback(pid, self.argv)));
        }
    }

    fn output(&mut self, stream: OutputStream, bytes: &[u8]) {
        self.observed = true;
        let (collector, stream) = match stream {
            OutputStream::Stdout => (&mut self.out, Stream::Stdout),
            OutputStream::Stderr => (&mut self.err, Stream::Stderr),
        };
        let mut emit = Self::emit(&mut self.on_output, stream);
        if collector.push(bytes, &mut emit) {
            // The first stream past the cap. A timeout or cancel that came
            // first stays the cause. Either way the group is stopped.
            self.output_limit.get_or_insert(stream);
        }
    }

    fn input_failed(&mut self, error: &std::io::Error) {
        self.stdin_error.get_or_insert_with(|| error.to_string());
    }

    fn should_stop(&mut self) -> bool {
        self.check_cut_short();
        self.timed_out || self.output_limit.is_some()
    }
}

fn not_started(
    stderr: String,
    timed_out: bool,
    cut_short_by: Option<CutShortBy>,
) -> RawProcessOutput {
    RawProcessOutput {
        stderr,
        timed_out,
        cut_short_by,
        ..RawProcessOutput::default()
    }
}

/// The file to spawn for `binary`. A path (it holds a separator) is run as
/// given. A bare name is looked up on the absolute entries of the child's
/// `PATH` only, `/usr/bin:/bin` when the child has none. `None` when it is
/// not there.
fn resolve_binary(binary: &str, env: &[(OsString, OsString)]) -> Option<OsString> {
    if !is_bare_path_lookup(binary, cfg!(windows)) {
        return Some(binary.into());
    }
    let path = env
        .iter()
        .find(|(k, _)| {
            if cfg!(windows) {
                k.to_string_lossy().eq_ignore_ascii_case("PATH")
            } else {
                k == OsStr::new("PATH")
            }
        })
        .map_or_else(|| OsString::from("/usr/bin:/bin"), |(_, v)| v.clone());
    which_absolute(binary, Some(&path)).map(PathBuf::into_os_string)
}

/// Spawns the process, collects its output, and applies the timeout, the
/// cancel token and the output cap.
pub(crate) fn spawn_collect(argv: &[String], options: SpawnOptions<'_>) -> RawProcessOutput {
    let Some(binary) = argv.first() else {
        return not_started("empty argv".into(), false, None);
    };

    // An already-cancelled token: start nothing. The result matches a
    // mid-run cancel: cut short, with no exit code.
    if options
        .cancel
        .as_ref()
        .is_some_and(CancelToken::is_cancelled)
    {
        return not_started(String::new(), true, Some(CutShortBy::Abort));
    }

    // The agent runs in a folder the caller may not trust, such as a pull
    // request's checkout. A bare name found through a relative or empty PATH
    // entry would run a binary planted there, so only absolute entries count.
    let Some(target) = resolve_binary(binary, &options.env) else {
        return not_started(
            format!(
                "spawn {binary} ENOENT: not found on an absolute PATH entry (relative and empty PATH entries are skipped)"
            ),
            false,
            None,
        );
    };

    if let Some(bound) = options.runner.and_then(CommandRunner::binary) {
        return not_started(
            format!(
                "not started: the caller's runner is bound to {}, and a call needs one that takes the whole argv",
                bound.to_string_lossy()
            ),
            false,
            None,
        );
    }

    // The host is stopping: its process-group handle was stopped, as a
    // forwarded signal does (`ProcessGroups::stop_on_signals`). Start nothing.
    if options.groups.is_stopped() {
        return not_started(
            "not started: the host is stopping (its process-group handle was stopped)".into(),
            false,
            None,
        );
    }

    let mut run = RunOptions {
        cwd: options.cwd.clone(),
        env: EnvMode::Replace(options.env.iter().cloned().collect()),
        input: options.stdin.map(String::into_bytes),
        // The watch applies the cap itself, so it can say which stream
        // passed it and cut on a character boundary.
        max_output_bytes: Some(usize::MAX),
        ..RunOptions::default()
    };
    run = run.process_group(&options.groups).kill_grace(KILL_GRACE);
    if options.runner.is_some() {
        // A caller's runner may not watch the run, so it is told the limits
        // too. One byte over the cap, so the watch sees that it was passed.
        run.timeout = options.timeout;
        if let Some(cap) = options.max_output_bytes {
            run.max_output_bytes =
                Some(usize::try_from(cap).unwrap_or(usize::MAX).saturating_add(1));
        }
    }

    let mut watch = Watch {
        out: StreamCollector::new(options.max_output_bytes),
        err: StreamCollector::new(options.max_output_bytes),
        on_output: options.on_output,
        on_spawn: options.on_spawn,
        argv,
        deadline: options.timeout.and_then(|t| Instant::now().checked_add(t)),
        cancel: options.cancel,
        timed_out: false,
        cut_short_by: None,
        output_limit: None,
        stdin_error: None,
        observed: false,
    };
    let args = argv[1..].iter().map(OsString::from);
    let result = match options.runner {
        None => {
            let args: Vec<OsString> = args.collect();
            SpawnRunner::new(target).run_observed(&args, &run, &mut watch)
        }
        Some(runner) => {
            let whole: Vec<OsString> = std::iter::once(target).chain(args).collect();
            let result = runner.run_observed(&whole, &run, &mut watch);
            if !watch.observed {
                watch.output(OutputStream::Stdout, &result.stdout);
                watch.output(OutputStream::Stderr, &result.stderr);
            }
            result
        }
    };
    watch.finish();
    if let Outcome::Stopped(stop) = &result.outcome {
        match stop.reason {
            StopReason::Timeout if watch.output_limit.is_none() => {
                watch.timed_out = true;
                watch.cut_short_by.get_or_insert(CutShortBy::Timeout);
            }
            StopReason::Output if watch.output_limit.is_none() && !watch.timed_out => {
                // The runner kept less than it read: the fuller stream passed the cap.
                watch.output_limit = Some(if result.stderr.len() > result.stdout.len() {
                    Stream::Stderr
                } else {
                    Stream::Stdout
                });
            }
            _ => {}
        }
    }

    let mut raw = RawProcessOutput {
        stdout: std::mem::take(&mut watch.out.text),
        stderr: std::mem::take(&mut watch.err.text),
        timed_out: watch.timed_out,
        cut_short_by: watch.cut_short_by,
        output_limit: watch.output_limit,
        stdin_error: watch.stdin_error.take(),
        ..RawProcessOutput::default()
    };
    match &result.outcome {
        Outcome::Exited(code) => raw.exit_code = Some(*code),
        Outcome::Stopped(stop) => {
            raw.signal = stop.signal.and_then(signal_name).map(str::to_string);
            if let StopReason::Spawn(_) = stop.reason
                && raw.stderr.is_empty()
                && stop.signal.is_none()
            {
                raw.stderr = stop.error.clone().unwrap_or_default();
            }
            if stop.reason == StopReason::Abort
                && raw.signal.is_none()
                && !raw.timed_out
                && raw.output_limit.is_none()
            {
                // Stopped by the host's handle before the child could be
                // signalled: report it as the host's SIGTERM.
                raw.signal = Some("SIGTERM".into());
            }
        }
    }
    raw
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect(cap: Option<u64>, chunks: &[&[u8]]) -> (String, bool, Vec<String>) {
        let mut c = StreamCollector::new(cap);
        let mut seen = Vec::new();
        for chunk in chunks {
            c.push(chunk, &mut |t: &str| seen.push(t.to_string()));
        }
        c.end(&mut |t: &str| seen.push(t.to_string()));
        (c.text, c.capped, seen)
    }

    #[test]
    fn a_split_character_is_decoded_whole() {
        let bytes = "aé".as_bytes();
        let (text, capped, seen) = collect(None, &[&bytes[..2], &bytes[2..]]);
        assert_eq!(text, "aé");
        assert!(!capped);
        assert_eq!(seen, ["a", "é"]);
    }

    #[test]
    fn the_cap_cuts_on_a_character_boundary() {
        let (text, capped, _) = collect(Some(2), &["aé".as_bytes()]);
        assert_eq!(text, "a");
        assert!(capped);
    }
}
