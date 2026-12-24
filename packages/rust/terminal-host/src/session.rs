//! One PTY session: state under a single lock, plus the threads that drive it
//! (reader, pump, waiter, and a reaper that a kill without a signal starts).
//!
//! Lock order is `inner` then `master`; `master` is never held while taking
//! `inner` (`info` locks `master` alone, first, in its own statement).
//! `writer` is waited for alone, never under `inner`, because a write to a full
//! PTY blocks (`answer` only tries it there). Sinks run under `inner`, so they must not block (see `FrameSink`).
//!
//! Data path: the reader thread appends what it reads to `pending`. The pump
//! thread flushes `pending` as [`COALESCE_DELAY`] describes, and only then do
//! the bytes enter the screen model, the OSC scan, the stream offset (`seq`)
//! and the attachments' sinks. Because attach flushes first and then
//! snapshots, still under the lock, a snapshot never overlaps a later frame.
//!
//! Queries: a program's query (device attributes, cursor position) is answered
//! by the view that receives it in an output frame. Bytes no view takes raw
//! (before the first attach, or while every view awaits a resync) are answered
//! by the screen model, as tmux does, after the lock is released; exactly one
//! of the two answers each query, except in the final flush after the child exits.
//! A thread of their own writes the answers, or the `write` under way does: that
//! blocks while the program does not read, and the program may be blocked on
//! output that only the pump can take.

use std::io::Write;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};

use portable_pty::{Child, MasterPty, PtySize};
use rustix::process::{Pid, Signal, kill_process_group};

use crate::frame::{Body, Frame};
use crate::osc::{Event, OscScanner};
use crate::screen::ScreenSnapshot;
use crate::stats::{Counters, Stats};
use crate::{
    AttachInfo, AttachmentId, COALESCE_DELAY, COALESCE_MAX_BYTES, Delivery, ExitInfo, FrameSink,
    HostError, PAUSE_ABOVE_UNACKED, RESUME_BELOW_UNACKED, SessionId, SessionInfo,
};

/// How long the waiter lets the reader drain after the child is gone, for the
/// case where a grandchild still holds the PTY open.
const DRAIN_GRACE: Duration = Duration::from_secs(1);

/// The most answers kept for a program that asks and does not read. A program
/// that waits for an answer asks a few things at a time.
const UNANSWERED_MAX: usize = 64 * 1024;

/// Written before a resync snapshot so the client starts from a clean terminal.
const RESET: &[u8] = b"\x1bc";

pub(crate) struct NewSession {
    pub id: SessionId,
    pub pid: u32,
    pub title: String,
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    pub screen: Box<dyn ScreenSnapshot>,
    pub master: Box<dyn MasterPty + Send>,
    pub writer: Box<dyn Write + Send>,
    pub sigkill_timeout: Duration,
}

struct Attachment {
    id: AttachmentId,
    sink: Arc<dyn FrameSink>,
    /// Output payload bytes the sink took.
    sent: u64,
    /// Output payload bytes the client acknowledged, at most `sent`.
    acked: u64,
    /// Tick of the last focus or input; see `owner`.
    activity: u64,
    size: (u16, u16),
    needs_resync: bool,
    /// The sink dropped a `Resized` frame, so it is told the size again.
    missed_size: bool,
    /// The sink reported `Closed`; dropped at the end of the delivery.
    closed: bool,
}

struct Inner {
    pending: Vec<u8>,
    pending_since: Option<Instant>,
    /// When the last flush ran; `pump_loop` times the next one from it.
    last_flush: Option<Instant>,
    /// Stream offset: output bytes flushed so far.
    emitted: u64,
    screen: Box<dyn ScreenSnapshot>,
    /// The screen model's answers to queries no view received, written to the
    /// PTY once the lock is released (see `answer`); `wait_loop` drops those of
    /// the final flush.
    unanswered: Vec<u8>,
    /// A thread is writing `unanswered`.
    answering: bool,
    scanner: OscScanner,
    attachments: Vec<Attachment>,
    tick: u64,
    size: (u16, u16),
    paused: bool,
    paused_since: Option<Instant>,
    reader_done: bool,
    /// A kill that ends the session was requested, so flow control no longer
    /// holds the reader: a child blocked writing to a full PTY cannot exit
    /// (macOS waits for the output to drain on close).
    closing: bool,
    /// The child has been reaped. The session may still be draining output.
    child_gone: bool,
    /// How the child ended. Set together with `finished`, after the `Exit`
    /// frame went out: it is `Some` exactly when no `Exit` frame will follow.
    exit: Option<ExitInfo>,
    /// Exit frame sent; nothing more will flush.
    finished: bool,
    title: String,
    cwd: String,
    last_command: Option<String>,
    last_exit: Option<i32>,
}

pub(crate) struct Session {
    id: SessionId,
    pid: u32,
    sigkill_timeout: Duration,
    inner: Mutex<Inner>,
    cv: Condvar,
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    counters: Counters,
}

impl Session {
    pub fn new(n: NewSession) -> Arc<Self> {
        Arc::new(Self {
            id: n.id,
            pid: n.pid,
            sigkill_timeout: n.sigkill_timeout,
            inner: Mutex::new(Inner {
                pending: Vec::new(),
                pending_since: None,
                last_flush: None,
                emitted: 0,
                screen: n.screen,
                unanswered: Vec::new(),
                answering: false,
                scanner: OscScanner::new(),
                attachments: Vec::new(),
                tick: 0,
                size: (n.cols, n.rows),
                paused: false,
                paused_since: None,
                reader_done: false,
                closing: false,
                child_gone: false,
                exit: None,
                finished: false,
                title: n.title,
                cwd: n.cwd,
                last_command: None,
                last_exit: None,
            }),
            cv: Condvar::new(),
            writer: Mutex::new(n.writer),
            master: Mutex::new(n.master),
            counters: Counters::default(),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().expect("session lock")
    }

    pub fn info(&self) -> SessionInfo {
        let foreground_pid = self
            .master
            .lock()
            .expect("master lock")
            .process_group_leader();
        let g = self.lock();
        SessionInfo {
            id: self.id.clone(),
            pid: self.pid,
            cwd: g.cwd.clone(),
            title: g.title.clone(),
            cols: g.size.0,
            rows: g.size.1,
            exit: g.exit.clone(),
            last_command: g.last_command.clone(),
            last_exit: g.last_exit,
            foreground_pid,
            attachments: g.attachments.len(),
        }
    }

    pub fn stats(&self) -> Stats {
        let running = self
            .lock()
            .paused_since
            .map(|t| t.elapsed())
            .unwrap_or_default();
        self.counters.snapshot(running)
    }

    // --- attachments --------------------------------------------------

    /// A new attachment starts with `activity` 0, so the current owner keeps the size and flow
    /// control until someone focuses or types.
    pub fn attach(self: &Arc<Self>, id: AttachmentId, sink: Arc<dyn FrameSink>) -> AttachInfo {
        let mut g = self.lock();
        // Flush first, so the snapshot covers every byte read so far and the
        // pending buffer is empty: whatever flushes next starts at `seq`.
        self.flush(&mut g);
        let size = g.size;
        g.attachments.push(Attachment {
            id,
            sink,
            sent: 0,
            acked: 0,
            activity: 0,
            size,
            needs_resync: false,
            missed_size: false,
            closed: false,
        });
        let info = AttachInfo {
            attachment: id,
            snapshot: g.screen.snapshot(),
            seq: g.emitted,
            cols: g.size.0,
            rows: g.size.1,
            exit: g.exit.clone(),
        };
        // The flush above may have absorbed a query into the snapshot.
        self.start_answer(&mut g);
        info
    }

    pub fn detach(&self, id: AttachmentId) -> Result<(), HostError> {
        let mut g = self.lock();
        let before = g.attachments.len();
        g.attachments.retain(|a| a.id != id);
        if g.attachments.len() == before {
            return Err(HostError::NoAttachment(id.0, self.id.clone()));
        }
        self.after_detach(&mut g);
        Ok(())
    }

    pub fn focus(&self, id: AttachmentId) -> Result<(), HostError> {
        let mut g = self.lock();
        self.touch(&mut g, id)
    }

    /// Records `id`'s size and applies it when `id` owns the size. If the PTY
    /// refuses the owner's resize, the error is returned and the attachment
    /// keeps its previous size, so `touch` and `after_detach` never re-apply the
    /// refused one.
    pub fn resize(&self, id: AttachmentId, cols: u16, rows: u16) -> Result<(), HostError> {
        let mut g = self.lock();
        self.attachment_mut(&mut g, id)?;
        if owner_id(&g) == Some(id) {
            self.apply_size(&mut g, (cols, rows), Some(id))?;
        } else if g.size != (cols, rows) {
            // A non-owner renders at the owner's size, and the PTY did not
            // change, so `apply_size` sent no `Resized` to tell it.
            let (seq, size) = (g.emitted, g.size);
            tell_size(self.attachment_mut(&mut g, id)?, seq, size);
        }
        self.attachment_mut(&mut g, id)?.size = (cols, rows);
        Ok(())
    }

    pub fn ack(&self, id: AttachmentId, bytes: u64) -> Result<(), HostError> {
        let mut g = self.lock();
        let att = self.attachment_mut(&mut g, id)?;
        att.acked = att.acked.saturating_add(bytes).min(att.sent);
        self.reevaluate_flow(&mut g);
        Ok(())
    }

    fn attachment_mut<'a>(
        &self,
        g: &'a mut Inner,
        id: AttachmentId,
    ) -> Result<&'a mut Attachment, HostError> {
        g.attachments
            .iter_mut()
            .find(|a| a.id == id)
            .ok_or_else(|| HostError::NoAttachment(id.0, self.id.clone()))
    }

    /// `id` is the latest focus or input: it owns the size and governs flow.
    fn touch(&self, g: &mut Inner, id: AttachmentId) -> Result<(), HostError> {
        g.tick += 1;
        let tick = g.tick;
        let att = self.attachment_mut(g, id)?;
        att.activity = tick;
        let size = att.size;
        // The new owner is told too: it may be drawing at the previous owner's
        // size. A failed PTY resize leaves the previous size in force; the next
        // focus retries because `g.size` still differs.
        let _ = self.apply_size(g, size, None);
        self.reevaluate_flow(g);
        Ok(())
    }

    /// An attachment left: apply the size of the attachment that now owns it
    /// (see `owner`) and re-evaluate flow.
    fn after_detach(&self, g: &mut Inner) {
        if let Some(size) = owner(g).map(|a| a.size) {
            // The new owner was drawing at the previous one's size, so it is
            // told too. On failure the old size stays in force.
            let _ = self.apply_size(g, size, None);
        }
        self.reevaluate_flow(g);
    }

    /// Resizes the PTY and the screen model to `size` and tells every
    /// attachment but `asked`, which reported that size itself. If the PTY
    /// resize fails, nothing else changes and the error is returned.
    fn apply_size(
        &self,
        g: &mut Inner,
        size: (u16, u16),
        asked: Option<AttachmentId>,
    ) -> Result<(), HostError> {
        if g.size == size {
            return Ok(());
        }
        self.master
            .lock()
            .expect("master lock")
            .resize(PtySize {
                rows: size.1,
                cols: size.0,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| HostError::Pty(e.to_string()))?;
        g.size = size;
        g.screen.resize(size.0, size.1);
        let seq = g.emitted;
        for a in &mut g.attachments {
            if Some(a.id) == asked {
                // Whatever size it missed is out of date.
                a.missed_size = false;
            } else {
                tell_size(a, seq, size);
            }
        }
        Ok(())
    }

    // --- input ----------------------------------------------------------

    pub fn write(&self, from: Option<AttachmentId>, data: &[u8]) -> Result<(), HostError> {
        if let Some(id) = from {
            let mut g = self.lock();
            self.touch(&mut g, id)?;
        }
        let written = self.write_pty(&mut **self.writer.lock().expect("writer lock"), data);
        // Answers that came up meanwhile were left to this call.
        drop(self.answer(self.lock()));
        written
    }

    fn write_pty(&self, w: &mut dyn Write, data: &[u8]) -> Result<(), HostError> {
        w.write_all(data)?;
        w.flush()?;
        self.counters
            .bytes_out
            .fetch_add(data.len() as u64, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    }

    // --- flow control -----------------------------------------------------

    /// Pause above [`PAUSE_ABOVE_UNACKED`] unacked bytes on the owner, resume
    /// below [`RESUME_BELOW_UNACKED`]. Never paused with no attachment, or once
    /// the session is closing or finished.
    fn reevaluate_flow(&self, g: &mut Inner) {
        let unacked = if g.closing || g.finished {
            None
        } else {
            owner(g).map(|a| a.sent - a.acked)
        };
        let next = match (g.paused, unacked) {
            (false, Some(u)) if u > PAUSE_ABOVE_UNACKED => Some(true),
            (true, Some(u)) if u < RESUME_BELOW_UNACKED => Some(false),
            (true, None) => Some(false),
            _ => None,
        };
        use std::sync::atomic::Ordering::Relaxed;
        match next {
            Some(true) => {
                g.paused = true;
                g.paused_since = Some(Instant::now());
                self.counters.pauses.fetch_add(1, Relaxed);
            }
            Some(false) => {
                g.paused = false;
                if let Some(t) = g.paused_since.take() {
                    self.counters
                        .paused_ns
                        .fetch_add(t.elapsed().as_nanos() as u64, Relaxed);
                }
                self.cv.notify_all();
            }
            None => {}
        }
    }

    // --- output -----------------------------------------------------------

    /// Move `pending` through the screen model and the OSC scan, advance the
    /// stream offset and deliver the frames. Caller holds the lock.
    fn flush(&self, g: &mut Inner) {
        use std::sync::atomic::Ordering::Relaxed;
        if g.pending.is_empty() {
            return;
        }
        let data = std::mem::take(&mut g.pending);
        g.last_flush = Some(Instant::now());
        let delay = g
            .pending_since
            .take()
            .map(|t| t.elapsed())
            .unwrap_or_default();
        let c = &self.counters;
        c.coalesce_flushes.fetch_add(1, Relaxed);
        c.coalesce_delay_ns
            .fetch_add(delay.as_nanos() as u64, Relaxed);
        c.coalesce_delay_max_ns
            .fetch_max(delay.as_nanos() as u64, Relaxed);

        let t = Instant::now();
        g.screen.feed(&data);
        let replies = g.screen.take_replies();
        let events = g.scanner.scan(&data);
        c.parse_ns.fetch_add(t.elapsed().as_nanos() as u64, Relaxed);
        c.parsed_bytes.fetch_add(data.len() as u64, Relaxed);

        let seq = g.emitted;
        g.emitted += data.len() as u64;
        let end = g.emitted;
        let mut frames = vec![Frame::new(seq, Body::Output { data })];
        for ev in events {
            let body = match ev {
                Event::Title(title) => {
                    g.title.clone_from(&title);
                    Body::Title { title }
                }
                Event::Cwd(path) => {
                    g.cwd.clone_from(&path);
                    Body::Cwd { path }
                }
                Event::CommandStarted => Body::CommandStarted,
                Event::CommandFinished(exit) => {
                    g.last_exit = exit;
                    Body::CommandFinished { exit }
                }
                Event::CommandLine(line) => {
                    g.last_command = Some(line);
                    continue;
                }
                Event::Bell => Body::Bell,
            };
            frames.push(Frame::new(end, body));
        }
        let answered = self.deliver(g, &frames);
        if !answered && g.unanswered.len() + replies.len() <= UNANSWERED_MAX {
            g.unanswered.extend_from_slice(&replies);
        }
        self.reevaluate_flow(g);
        // A reader held back by a full coalescing buffer can go on.
        self.cv.notify_all();
    }

    /// Hand `frames` (an `Output` frame first, then events) to every sink. A
    /// sink that lagged earlier gets a reset plus a fresh snapshot in place of
    /// the output frame, and before it the size, if it missed that. Returns whether any sink took the output frame itself,
    /// and so will answer its queries.
    fn deliver(&self, g: &mut Inner, frames: &[Frame]) -> bool {
        debug_assert!(matches!(frames[0].body, Body::Output { .. }));
        let end = g.emitted;
        let resync = g
            .attachments
            .iter()
            .any(|a| a.needs_resync)
            .then(|| [RESET, &g.screen.snapshot()].concat());
        let mut seen = false;
        for a in &mut g.attachments {
            if a.missed_size {
                tell_size(a, frames[0].seq, g.size);
            }
            for (i, f) in frames.iter().enumerate() {
                let out;
                let f = match (&f.body, i, a.needs_resync, &resync) {
                    (Body::Output { .. }, 0, true, Some(snap)) => {
                        out = Frame::new(end, Body::Output { data: snap.clone() });
                        &out
                    }
                    _ => f,
                };
                let first_output = i == 0 && !a.needs_resync;
                match self.send_output(a, f) {
                    Delivery::Sent => seen |= first_output && matches!(f.body, Body::Output { .. }),
                    Delivery::Lagging => {}
                    Delivery::Closed => {
                        a.closed = true;
                        break;
                    }
                }
            }
        }
        let before = g.attachments.len();
        g.attachments.retain(|a| !a.closed);
        if g.attachments.len() != before {
            self.after_detach(g);
        }
        seen
    }

    /// Sends one frame to `a`. A sent `Output` frame is counted and ends a
    /// pending resync; a lagging sink gets `needs_resync` set for an `Output`.
    fn send_output(&self, a: &mut Attachment, f: &Frame) -> Delivery {
        let delivery = a.sink.send(f);
        if let Body::Output { data } = &f.body {
            match delivery {
                Delivery::Sent => {
                    a.sent += data.len() as u64;
                    a.needs_resync = false;
                    count_output_frame(&self.counters, data.len());
                }
                Delivery::Lagging => a.needs_resync = true,
                Delivery::Closed => {}
            }
        }
        delivery
    }

    /// Has the screen model's answers written to the program, on a thread of
    /// their own, as that can block.
    fn start_answer(self: &Arc<Self>, g: &mut Inner) {
        if g.unanswered.is_empty() || g.answering {
            return;
        }
        // The `write` under way answers when it is done.
        if matches!(self.writer.try_lock(), Err(TryLockError::WouldBlock)) {
            return;
        }
        let me = Arc::clone(self);
        let started = std::thread::Builder::new()
            .name(format!("term-{}-answer", self.id))
            .spawn(move || me.answer(me.lock()).answering = false);
        // With no thread to be had, the next flush tries again.
        g.answering = started.is_ok();
    }

    /// Writes `unanswered` to the program, releasing the lock meanwhile. While
    /// a `write` holds the writer they stay there, and that `write` calls this
    /// once it is done.
    fn answer<'a>(&'a self, mut g: MutexGuard<'a, Inner>) -> MutexGuard<'a, Inner> {
        while !g.unanswered.is_empty() {
            let mut w = match self.writer.try_lock() {
                Ok(w) => w,
                Err(TryLockError::WouldBlock) => break,
                Err(TryLockError::Poisoned(e)) => panic!("writer lock: {e}"),
            };
            let replies = std::mem::take(&mut g.unanswered);
            drop(g);
            // A failed write means the PTY is going away; nothing to do.
            let _ = self.write_pty(&mut **w, &replies);
            drop(w);
            // More may have come up while this held the writer.
            g = self.lock();
        }
        g
    }

    // --- closing ------------------------------------------------------------

    /// Returns true when the session had already ended, so the host can forget it.
    pub fn kill(self: &Arc<Self>, signal: Option<i32>) -> bool {
        let mut g = self.lock();
        if g.child_gone {
            return true;
        }
        // Only a signal that ends the process lifts backpressure. A trapped
        // SIGHUP/SIGINT/SIGQUIT/SIGTERM still latches: kill is a close request,
        // though the reaper escalates only for `None`.
        let ends_session = match signal {
            None => true,
            Some(s) => matches!(
                Signal::from_named_raw(s),
                Some(Signal::HUP | Signal::INT | Signal::QUIT | Signal::TERM | Signal::KILL)
            ),
        };
        if ends_session {
            g.closing = true;
            self.reevaluate_flow(&mut g);
            self.cv.notify_all();
        }
        match signal {
            Some(sig) => {
                // A number that names no signal on this platform is ignored.
                if let Some(sig) = Signal::from_named_raw(sig) {
                    signal_group(self.pid, sig);
                }
            }
            None => {
                signal_group(self.pid, Signal::HUP);
                drop(g);
                let me = Arc::clone(self);
                std::thread::Builder::new()
                    .name(format!("term-{}-reaper", self.id))
                    .spawn(move || me.escalate())
                    .expect("spawn reaper");
            }
        }
        false
    }

    /// SIGKILL the group unless the child exits within the timeout.
    fn escalate(&self) {
        let g = self.lock();
        let (g, _) = self
            .cv
            .wait_timeout_while(g, self.sigkill_timeout, |g| !g.child_gone)
            .expect("session lock");
        if !g.child_gone {
            signal_group(self.pid, Signal::KILL);
        }
    }

    /// SIGKILL the group now, for host shutdown.
    pub fn kill_now(&self) {
        if !self.lock().child_gone {
            signal_group(self.pid, Signal::KILL);
        }
    }
}

/// Tells `a` the PTY's size. A sink that drops the frame is told again on the
/// next flush.
fn tell_size(a: &mut Attachment, seq: u64, (cols, rows): (u16, u16)) {
    let frame = Frame::new(seq, Body::Resized { cols, rows });
    a.missed_size = a.sink.send(&frame) == Delivery::Lagging;
}

/// Count one output frame of `payload` bytes delivered to a sink.
fn count_output_frame(c: &Counters, payload: usize) {
    use std::sync::atomic::Ordering::Relaxed;
    c.frames.fetch_add(1, Relaxed);
    c.frame_bytes.fetch_add(payload as u64, Relaxed);
}

/// The size and flow-control owner: the latest focus or input. A hand loop, as
/// `max_by_key` returns the last maximum and ties go to the earliest.
fn owner(g: &Inner) -> Option<&Attachment> {
    let mut best: Option<&Attachment> = None;
    for a in &g.attachments {
        if best.is_none_or(|b| a.activity > b.activity) {
            best = Some(a);
        }
    }
    best
}

fn owner_id(g: &Inner) -> Option<AttachmentId> {
    owner(g).map(|a| a.id)
}

/// The child is a session leader (portable-pty calls `setsid`), so its pid is
/// its process group id. Callers check `child_gone` first, but `child.wait()`
/// reaps before `wait_loop` sets it, so a signal in that microsecond window
/// could reach a reused pgid; closing it needs a pidfd or a non-reaping wait.
fn signal_group(pid: u32, sig: Signal) {
    let pgid = i32::try_from(pid).ok().and_then(Pid::from_raw);
    if let Some(pgid) = pgid {
        // An error is "no such process" (the group is gone) or a refusal we cannot act on.
        let _ = kill_process_group(pgid, sig);
    }
}

// --- threads ------------------------------------------------------------------

type BoxedChild = Box<dyn Child + Send + Sync>;

pub(crate) fn start(s: &Arc<Session>, reader: Box<dyn std::io::Read + Send>, child: BoxedChild) {
    let name = |role: &str| format!("term-{}-{role}", s.id);
    let spawn = |role: &str, f: Box<dyn FnOnce() + Send>| {
        std::thread::Builder::new()
            .name(name(role))
            .spawn(f)
            .expect("spawn terminal thread");
    };
    let r = Arc::clone(s);
    spawn("reader", Box::new(move || r.read_loop(reader)));
    let p = Arc::clone(s);
    spawn("pump", Box::new(move || p.pump_loop()));
    let w = Arc::clone(s);
    spawn("waiter", Box::new(move || w.wait_loop(child)));
}

impl Session {
    /// Blocking reads off the PTY. Waits while paused or while a full
    /// coalescing buffer is still waiting for the pump.
    fn read_loop(&self, mut reader: Box<dyn std::io::Read + Send>) {
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            {
                let g = self.lock();
                let g = self
                    .cv
                    .wait_while(g, |g| {
                        // Once the child is gone, flow control no longer holds
                        // the reader: drain what the kernel still buffers.
                        !g.finished
                            && ((g.paused && !g.child_gone)
                                || g.pending.len() >= COALESCE_MAX_BYTES)
                    })
                    .expect("session lock");
                if g.finished {
                    return;
                }
            }
            let Some(n) = crate::host::read_some(&mut *reader, &mut buf) else {
                break;
            };
            self.counters
                .bytes_in
                .fetch_add(n as u64, std::sync::atomic::Ordering::Relaxed);
            let mut g = self.lock();
            if g.finished {
                return;
            }
            if g.pending.is_empty() {
                g.pending_since = Some(Instant::now());
            }
            g.pending.extend_from_slice(&buf[..n]);
            self.cv.notify_all();
        }
        self.lock().reader_done = true;
        self.cv.notify_all();
    }

    /// Flushes `pending` as [`COALESCE_DELAY`] describes; a keystroke echo pays no timer.
    fn pump_loop(self: &Arc<Self>) {
        let mut g = self.lock();
        loop {
            if g.finished {
                return;
            }
            let Some(since) = g.pending_since.filter(|_| !g.pending.is_empty()) else {
                g = self.cv.wait(g).expect("session lock");
                continue;
            };
            let due = g
                .last_flush
                .map_or(since, |t| since.max(t + COALESCE_DELAY));
            let now = Instant::now();
            if g.pending.len() >= COALESCE_MAX_BYTES || now >= due {
                self.flush(&mut g);
                self.start_answer(&mut g);
            } else {
                g = self.cv.wait_timeout(g, due - now).expect("session lock").0;
            }
        }
    }

    /// Reaps the child, lets the reader drain, then sends the final output and
    /// the `Exit` frame.
    fn wait_loop(&self, mut child: BoxedChild) {
        let status = child.wait();
        let exit = match &status {
            Ok(s) => ExitInfo {
                // `exit_code` is 1 for a child that a signal ended.
                code: s.signal().is_none().then(|| s.exit_code() as i32),
                signal: s.signal().map(str::to_owned),
            },
            Err(_) => ExitInfo {
                code: None,
                signal: None,
            },
        };
        let mut g = self.lock();
        g.child_gone = true;
        self.cv.notify_all();
        let (mut g, _) = self
            .cv
            .wait_timeout_while(g, DRAIN_GRACE, |g| !g.reader_done)
            .expect("session lock");
        self.flush(&mut g);
        // Dropped: the child has exited, and whatever still holds the PTY may not have asked.
        g.unanswered.clear();
        // A lagging view is resynced on the next flush, and there is none.
        let (seq, size) = (g.emitted, g.size);
        for a in g.attachments.iter_mut().filter(|a| a.missed_size) {
            tell_size(a, seq, size);
        }
        if g.attachments.iter().any(|a| a.needs_resync) {
            let data = [RESET, &g.screen.snapshot()].concat();
            let resync = Frame::new(g.emitted, Body::Output { data });
            for a in g.attachments.iter_mut().filter(|a| a.needs_resync) {
                self.send_output(a, &resync);
            }
        }
        // A `Closed` answer to the Exit frame is moot: the session is over.
        let frame = Frame::new(
            g.emitted,
            Body::Exit {
                code: exit.code,
                signal: exit.signal.clone(),
            },
        );
        // TODO: a sink that answers Lagging drops the Exit frame for good, so
        // that view never learns the session ended. It needs a reserved slot
        // for the last frame in the transport, or a FrameSink contract that
        // retries an undelivered Exit on a later ack or drain.
        for a in &g.attachments {
            a.sink.send(&frame);
        }
        // `exit` and `finished` flip under one lock hold, after the frame: an
        // attach before this saw no exit and gets the frame; one after sees the
        // exit and gets no frame.
        g.exit = Some(exit);
        g.finished = true;
        // Unpause, ending the pause's accounting, so a blocked reader sees
        // `finished` and returns.
        self.reevaluate_flow(&mut g);
        self.cv.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::AlacrittyScreen;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// A PTY master whose resize can be made to fail.
    struct FakeMaster {
        fail: Arc<AtomicBool>,
    }

    impl MasterPty for FakeMaster {
        fn resize(&self, _: PtySize) -> Result<(), anyhow::Error> {
            if self.fail.load(Ordering::SeqCst) {
                Err(std::io::Error::other("resize refused").into())
            } else {
                Ok(())
            }
        }
        fn get_size(&self) -> Result<PtySize, anyhow::Error> {
            unimplemented!()
        }
        fn try_clone_reader(&self) -> Result<Box<dyn std::io::Read + Send>, anyhow::Error> {
            unimplemented!()
        }
        fn take_writer(&self) -> Result<Box<dyn Write + Send>, anyhow::Error> {
            unimplemented!()
        }
        fn process_group_leader(&self) -> Option<i32> {
            None
        }
        fn as_raw_fd(&self) -> Option<portable_pty::unix::RawFd> {
            None
        }
        fn tty_name(&self) -> Option<std::path::PathBuf> {
            None
        }
    }

    struct NullSink;
    impl FrameSink for NullSink {
        fn send(&self, _: &Frame) -> Delivery {
            Delivery::Sent
        }
    }

    fn session(fail: &Arc<AtomicBool>) -> Arc<Session> {
        session_with_writer(fail, Box::new(std::io::sink()))
    }

    fn session_with_writer(fail: &Arc<AtomicBool>, writer: Box<dyn Write + Send>) -> Arc<Session> {
        Session::new(NewSession {
            id: SessionId("s".into()),
            pid: 1,
            title: String::new(),
            cwd: String::new(),
            cols: 80,
            rows: 24,
            screen: Box::new(AlacrittyScreen::new(80, 24)),
            master: Box::new(FakeMaster { fail: fail.clone() }),
            writer,
            sigkill_timeout: Duration::from_secs(1),
        })
    }

    fn stored_size(s: &Session, id: AttachmentId) -> (u16, u16) {
        let mut g = s.lock();
        s.attachment_mut(&mut g, id).unwrap().size
    }

    #[test]
    fn a_failed_pty_resize_leaves_the_stored_size_and_the_session_size_unchanged() {
        let fail = Arc::new(AtomicBool::new(false));
        let s = session(&fail);
        let id = AttachmentId(1);
        s.attach(id, Arc::new(NullSink));
        s.resize(id, 100, 30).unwrap();
        assert_eq!(stored_size(&s, id), (100, 30));

        fail.store(true, Ordering::SeqCst);
        let err = s.resize(id, 120, 40).unwrap_err();
        assert!(matches!(err, HostError::Pty(_)), "{err:?}");
        assert_eq!(stored_size(&s, id), (100, 30), "the attachment's size");
        assert_eq!((s.info().cols, s.info().rows), (100, 30), "the session's");

        // Once the PTY accepts again, the same call succeeds and stores it.
        fail.store(false, Ordering::SeqCst);
        s.resize(id, 120, 40).unwrap();
        assert_eq!(stored_size(&s, id), (120, 40));
    }

    #[test]
    fn a_resize_from_an_unknown_attachment_is_an_error() {
        let s = session(&Arc::new(AtomicBool::new(false)));
        assert!(matches!(
            s.resize(AttachmentId(9), 90, 20),
            Err(HostError::NoAttachment(..))
        ));
    }

    /// A child that exits when told to.
    #[derive(Debug)]
    struct GatedChild(Mutex<std::sync::mpsc::Receiver<()>>);
    #[derive(Debug)]
    struct NoKill;
    impl portable_pty::ChildKiller for NoKill {
        fn kill(&mut self) -> std::io::Result<()> {
            Ok(())
        }
        fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> {
            Box::new(NoKill)
        }
    }
    impl portable_pty::ChildKiller for GatedChild {
        fn kill(&mut self) -> std::io::Result<()> {
            Ok(())
        }
        fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> {
            Box::new(NoKill)
        }
    }
    impl Child for GatedChild {
        fn try_wait(&mut self) -> std::io::Result<Option<portable_pty::ExitStatus>> {
            Ok(None)
        }
        fn wait(&mut self) -> std::io::Result<portable_pty::ExitStatus> {
            let _ = self.0.lock().unwrap().recv();
            Ok(portable_pty::ExitStatus::with_exit_code(7))
        }
        fn process_id(&self) -> Option<u32> {
            None
        }
    }

    #[derive(Default)]
    struct Frames(Mutex<Vec<Frame>>);
    impl FrameSink for Frames {
        fn send(&self, f: &Frame) -> Delivery {
            self.0.lock().unwrap().push(f.clone());
            Delivery::Sent
        }
    }

    /// Runs `wait_loop` to the end, the reader already done.
    fn finish(s: &Arc<Session>) {
        s.lock().reader_done = true;
        let (reap, reaped) = std::sync::mpsc::channel();
        let w = Arc::clone(s);
        let t = std::thread::spawn(move || w.wait_loop(Box::new(GatedChild(Mutex::new(reaped)))));
        reap.send(()).unwrap();
        t.join().unwrap();
    }

    fn flush_bytes(s: &Session, bytes: &[u8]) {
        let mut g = s.lock();
        g.pending.extend_from_slice(bytes);
        s.flush(&mut g);
    }

    /// Drops output frames while `lag` is set, as a full socket queue does.
    #[derive(Default)]
    struct LaggingFrames {
        lag: AtomicBool,
        frames: Mutex<Vec<Frame>>,
    }
    impl FrameSink for LaggingFrames {
        fn send(&self, f: &Frame) -> Delivery {
            if self.lag.load(Ordering::SeqCst) && matches!(f.body, Body::Output { .. }) {
                return Delivery::Lagging;
            }
            self.frames.lock().unwrap().push(f.clone());
            Delivery::Sent
        }
    }

    /// Drops every frame while `full` is set.
    #[derive(Default)]
    struct FullQueue {
        full: AtomicBool,
        frames: Mutex<Vec<Frame>>,
    }
    impl FrameSink for FullQueue {
        fn send(&self, f: &Frame) -> Delivery {
            if self.full.load(Ordering::SeqCst) {
                return Delivery::Lagging;
            }
            self.frames.lock().unwrap().push(f.clone());
            Delivery::Sent
        }
    }

    /// Records what the session writes to the PTY.
    #[derive(Clone, Default)]
    struct PtyInput(Arc<Mutex<Vec<u8>>>);
    impl Write for PtyInput {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn an_attach_after_the_exit_does_not_answer_a_query_in_the_final_output() {
        let input = PtyInput::default();
        let s = session_with_writer(&Arc::new(AtomicBool::new(false)), Box::new(input.clone()));
        // Primary device attributes (DA), read before the child exited.
        s.lock().pending.extend_from_slice(b"\x1b[c");
        finish(&s);

        s.attach(AttachmentId(1), Arc::new(Frames::default()));
        assert!(!s.lock().answering);
        let written = input.0.lock().unwrap().clone();
        assert!(written.is_empty(), "{written:?}");
    }

    #[test]
    fn a_lagging_attachment_is_resynced_before_the_exit_frame() {
        let s = session(&Arc::new(AtomicBool::new(false)));
        let sink = Arc::new(LaggingFrames::default());
        sink.lag.store(true, Ordering::SeqCst);
        s.attach(AttachmentId(1), sink.clone());
        flush_bytes(&s, b"FINAL");
        sink.lag.store(false, Ordering::SeqCst);
        finish(&s);

        let frames = sink.frames.lock().unwrap();
        assert_eq!(frames.len(), 2, "{frames:?}");
        let Body::Output { data } = &frames[0].body else {
            panic!("expected the resync first: {frames:?}");
        };
        assert!(data.starts_with(RESET));
        assert!(data.windows(5).any(|w| w == b"FINAL"));
        assert!(matches!(frames[1].body, Body::Exit { .. }));
    }

    #[test]
    fn a_dropped_size_is_sent_again_before_the_output_drawn_at_it() {
        for at_exit in [false, true] {
            let s = session(&Arc::new(AtomicBool::new(false)));
            let sink = Arc::new(FullQueue::default());
            s.attach(AttachmentId(1), Arc::new(NullSink));
            s.attach(AttachmentId(2), sink.clone());
            sink.full.store(true, Ordering::SeqCst);
            s.resize(AttachmentId(1), 100, 30).unwrap();
            flush_bytes(&s, b"lost");
            s.resize(AttachmentId(1), 120, 40).unwrap();
            sink.full.store(false, Ordering::SeqCst);
            if at_exit {
                finish(&s);
            } else {
                flush_bytes(&s, b"next");
                flush_bytes(&s, b"last");
            }

            let frames = sink.frames.lock().unwrap();
            assert_eq!(frames.len(), 3, "{frames:?}");
            let resized = Body::Resized {
                cols: 120,
                rows: 40,
            };
            assert_eq!(frames[0].body, resized);
            let Body::Output { data } = &frames[1].body else {
                panic!("expected the resync: {frames:?}");
            };
            assert!(data.starts_with(RESET));
        }
    }

    #[test]
    fn an_exit_while_paused_ends_the_pause_for_good() {
        let s = session(&Arc::new(AtomicBool::new(false)));
        let id = AttachmentId(1);
        // The sink takes everything; nobody acks.
        s.attach(id, Arc::new(NullSink));
        flush_bytes(&s, &vec![b'x'; PAUSE_ABOVE_UNACKED as usize + 1]);
        assert!(s.lock().paused);
        finish(&s);

        assert!(!s.lock().paused);
        let first = s.stats();
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(s.stats().paused_ms, first.paused_ms, "the pause stopped");
        // An ack after the finish does not start another.
        s.ack(id, 1).unwrap();
        assert!(!s.lock().paused);
        assert_eq!(s.stats().pauses, 1);
    }

    #[test]
    fn an_attach_while_the_session_drains_gets_the_exit_frame_and_no_exit_info() {
        let s = session(&Arc::new(AtomicBool::new(false)));
        let (reap, reaped) = std::sync::mpsc::channel();
        // Only the waiter runs: the reader stays "not done" until released.
        let w = Arc::clone(&s);
        let t = std::thread::spawn(move || w.wait_loop(Box::new(GatedChild(Mutex::new(reaped)))));
        reap.send(()).unwrap();
        let mut g = s.lock();
        while !g.child_gone {
            g = s.cv.wait(g).unwrap();
        }
        drop(g);

        // The child is reaped and the reader is not done: the session drains.
        let sink = Arc::new(Frames::default());
        let info = s.attach(AttachmentId(1), sink.clone());
        assert!(info.exit.is_none(), "the exit frame is still to come");
        assert!(s.info().exit.is_none());

        s.lock().reader_done = true;
        s.cv.notify_all();
        t.join().unwrap();

        let frames = sink.0.lock().unwrap();
        let exits: Vec<_> = frames
            .iter()
            .filter(|f| matches!(f.body, Body::Exit { .. }))
            .collect();
        assert_eq!(exits.len(), 1);
        assert!(matches!(
            frames.last().unwrap().body,
            Body::Exit { code: Some(7), .. }
        ));
        // After the finish, a new attach is told by `exit` and gets no frame.
        let late = Arc::new(Frames::default());
        let info = s.attach(AttachmentId(2), late.clone());
        assert_eq!(info.exit.and_then(|e| e.code), Some(7));
        assert!(late.0.lock().unwrap().is_empty());
    }
}
