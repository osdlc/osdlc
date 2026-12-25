//! The busy-reason registry and the idle timer.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use crate::clock::Clock;

/// When the guard calls the process idle, and the time caps on event streams and on shutting down.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    /// Quiet time (nothing touched the guard, nothing busy) before [`IdleGuard::should_exit`].
    pub idle_after: Duration,
    /// Age at which [`crate::IdleLayer`] ends an event-stream body; other bodies are never cut.
    /// The cap is checked when the body is polled. If a client stops reading and the server stops
    /// polling the body, the stream's token is held until the connection closes.
    pub stream_cap: Duration,
    /// Longest [`crate::run_until_idle`] waits for busy work to drain, and again for the flush.
    pub drain_cap: Duration,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            idle_after: Duration::from_secs(10 * 60),
            stream_cap: Duration::from_secs(30 * 60),
            drain_cap: Duration::from_secs(20),
        }
    }
}

/// Work whose busy state is a fact to read, not a start and an end to bracket: a pending change
/// set on disk, the sessions a terminal host holds, a scheduler that is mid-pass. Polled whenever
/// the guard is asked, with no guard lock held, so a source may take its own locks.
pub trait BusySource: Send + Sync {
    /// Why it is busy, as shown in [`Status::reasons`]. Static, so reasons stay a small set.
    fn reason(&self) -> &'static str;
    /// Whether the work is going on now.
    fn busy(&self) -> bool;
}

/// A snapshot for an operator view or the control plane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Status {
    /// Whether any token is held or any source is busy.
    pub busy: bool,
    /// How long the guard has been quiet. Zero while it is busy.
    pub idle_for: Duration,
    /// Each active reason and how many holds it has.
    pub reasons: BTreeMap<String, usize>,
    /// Whether a shutdown has begun.
    pub draining: bool,
}

#[derive(Default)]
struct State {
    last_activity: Duration,
    held: BTreeMap<&'static str, usize>,
    /// How many tokens have been dropped, so a check can tell that one was.
    released: u64,
    draining: bool,
}

struct Inner {
    clock: Arc<dyn Clock>,
    policy: Policy,
    state: Mutex<State>,
    sources: Mutex<Vec<Arc<dyn BusySource>>>,
}

/// Cheap to clone; every clone is the same guard.
#[derive(Clone)]
pub struct IdleGuard {
    inner: Arc<Inner>,
}

impl std::fmt::Debug for IdleGuard {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("IdleGuard")
            .field("policy", &self.inner.policy)
            .finish_non_exhaustive()
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl IdleGuard {
    /// Idle time counts from now.
    pub fn new(clock: Arc<dyn Clock>, policy: Policy) -> Self {
        let start = clock.now();
        Self {
            inner: Arc::new(Inner {
                clock,
                policy,
                state: Mutex::new(State {
                    last_activity: start,
                    ..State::default()
                }),
                sources: Mutex::new(Vec::new()),
            }),
        }
    }

    /// The policy the guard was built with.
    pub fn policy(&self) -> Policy {
        self.inner.policy
    }

    /// Poll `source` whenever the guard is asked whether it is busy.
    pub fn add_source(&self, source: Arc<dyn BusySource>) {
        lock(&self.inner.sources).push(source);
    }

    /// Something happened (a request arrived): idle time restarts from zero.
    pub fn touch(&self) {
        let now = self.inner.clock.now();
        lock(&self.inner.state).last_activity = now;
    }

    /// [`busy`](Self::busy) plus a touch, but `None` (refuse the work) once draining. The check and
    /// the hold are one step, so [`begin_shutdown`](Self::begin_shutdown) cannot fall between them.
    pub fn try_admit(&self, reason: &'static str) -> Option<BusyToken> {
        let now = self.inner.clock.now();
        let mut st = lock(&self.inner.state);
        if st.draining {
            return None;
        }
        st.last_activity = now;
        *st.held.entry(reason).or_insert(0) += 1;
        drop(st);
        Some(BusyToken {
            guard: self.clone(),
            reason,
        })
    }

    /// Hold the guard busy for `reason` until the token drops, even while draining.
    pub fn busy(&self, reason: &'static str) -> BusyToken {
        *lock(&self.inner.state).held.entry(reason).or_insert(0) += 1;
        BusyToken {
            guard: self.clone(),
            reason,
        }
    }

    fn busy_sources(&self) -> Vec<&'static str> {
        let sources: Vec<_> = lock(&self.inner.sources).clone();
        sources
            .iter()
            .filter(|s| s.busy())
            .map(|s| s.reason())
            .collect()
    }

    /// A snapshot of what the guard holds.
    pub fn status(&self) -> Status {
        let polled = self.busy_sources();
        let now = self.inner.clock.now();
        let mut st = lock(&self.inner.state);
        if !polled.is_empty() || !st.held.is_empty() {
            // A source that is busy now and quiet a second later has just been active.
            st.last_activity = now;
        }
        let mut reasons: BTreeMap<String, usize> = st
            .held
            .iter()
            .map(|(r, n)| ((*r).to_string(), *n))
            .collect();
        for r in polled {
            *reasons.entry(r.to_string()).or_insert(0) += 1;
        }
        Status {
            busy: !reasons.is_empty(),
            idle_for: now.saturating_sub(st.last_activity),
            reasons,
            draining: st.draining,
        }
    }

    /// How long the guard has been quiet. Zero while it is busy.
    pub fn idle_for(&self) -> Duration {
        self.status().idle_for
    }

    /// Idle for [`Policy::idle_after`] with no token held and no source busy.
    pub fn should_exit(&self) -> bool {
        let s = self.status();
        !s.busy && s.idle_for >= self.inner.policy.idle_after
    }

    /// Whether shutdown has begun and not been cancelled.
    pub fn is_draining(&self) -> bool {
        lock(&self.inner.state).draining
    }

    /// If the guard is idle, stop taking new requests ([`crate::IdleLayer`] answers 503) and return
    /// true. Check and flag are one step: a request that arrives first makes this false, one after
    /// is refused, never cut off. The flag then stays set until
    /// [`cancel_shutdown`](Self::cancel_shutdown). A later call is false while a source is busy, and
    /// true otherwise, even with a token held.
    pub fn begin_shutdown(&self) -> bool {
        let polled = self.busy_sources();
        let now = self.inner.clock.now();
        let mut st = lock(&self.inner.state);
        if !polled.is_empty() {
            st.last_activity = now;
            return false;
        }
        if st.draining {
            return true;
        }
        let idle = now.saturating_sub(st.last_activity) >= self.inner.policy.idle_after;
        if idle && st.held.is_empty() {
            st.draining = true;
        }
        st.draining
    }

    /// True when shutdown has begun, nothing is held and no source is busy: flush and exit. Nothing
    /// holds off a source that turns busy, or a [`busy`](Self::busy) token taken, after this check.
    /// Sources are asked one by one, so work that moves from one source to another meanwhile can be
    /// missed: hold a token across such a move.
    pub fn commit_shutdown(&self) -> bool {
        loop {
            let released = lock(&self.inner.state).released;
            let polled = self.busy_sources();
            let st = lock(&self.inner.state);
            if !st.draining || !st.held.is_empty() || !polled.is_empty() {
                return false;
            }
            // A token dropped since the poll may have left its work to a source that had already
            // answered "not busy". Ask again.
            if st.released == released {
                return true;
            }
        }
    }

    /// Undo [`begin_shutdown`](Self::begin_shutdown) (work appeared) and restart the idle count.
    pub fn cancel_shutdown(&self) {
        let now = self.inner.clock.now();
        let mut st = lock(&self.inner.state);
        st.draining = false;
        st.last_activity = now;
    }

    /// Number of tokens held right now (sources not counted).
    pub fn held(&self) -> usize {
        lock(&self.inner.state).held.values().sum()
    }

    fn release(&self, reason: &'static str) {
        let now = self.inner.clock.now();
        let mut st = lock(&self.inner.state);
        if let Some(n) = st.held.get_mut(reason) {
            *n -= 1;
            if *n == 0 {
                st.held.remove(reason);
            }
        }
        st.released = st.released.wrapping_add(1);
        st.last_activity = now;
    }
}

/// While one lives the guard is busy. Dropping it restarts the idle count from zero.
#[must_use = "the guard is busy only while the token is held"]
pub struct BusyToken {
    guard: IdleGuard,
    reason: &'static str,
}

impl BusyToken {
    /// The reason the token was taken with.
    pub fn reason(&self) -> &'static str {
        self.reason
    }
}

impl std::fmt::Debug for BusyToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BusyToken")
            .field("reason", &self.reason)
            .finish()
    }
}

impl Drop for BusyToken {
    fn drop(&mut self) {
        self.guard.release(self.reason);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::FakeClock;
    use std::sync::atomic::{AtomicBool, Ordering};

    const MIN: Duration = Duration::from_secs(60);

    fn guard() -> (Arc<FakeClock>, IdleGuard) {
        let clock = Arc::new(FakeClock::new());
        let g = IdleGuard::new(clock.clone(), Policy::default());
        (clock, g)
    }

    #[test]
    fn exits_at_ten_minutes_idle_and_a_touch_restarts_the_count() {
        let (clock, g) = guard();
        clock.advance(9 * MIN);
        assert!(!g.should_exit());
        clock.advance(MIN);
        assert!(g.should_exit());
        g.touch();
        assert!(!g.should_exit());
        clock.advance(9 * MIN);
        assert!(!g.should_exit());
    }

    #[test]
    fn a_held_token_blocks_exit_for_hours_and_dropping_it_restarts_the_count() {
        let (clock, g) = guard();
        let token = g.busy("job");
        clock.advance(3 * 60 * MIN);
        assert!(!g.should_exit());
        assert_eq!(g.status().reasons.get("job"), Some(&1));
        drop(token);
        assert_eq!(g.idle_for(), Duration::ZERO);
        clock.advance(9 * MIN);
        assert!(!g.should_exit());
        clock.advance(MIN);
        assert!(g.should_exit());
    }

    #[test]
    fn reasons_are_counted_and_cleared() {
        let (_c, g) = guard();
        let a = g.busy("request");
        let b = g.busy("request");
        let c = g.busy("backup");
        let s = g.status();
        assert_eq!(s.reasons.get("request"), Some(&2));
        assert_eq!(s.reasons.get("backup"), Some(&1));
        assert_eq!(g.held(), 3);
        drop((a, b, c));
        assert!(g.status().reasons.is_empty());
        assert!(!g.status().busy);
    }

    struct Flag(AtomicBool);
    impl BusySource for Flag {
        fn reason(&self) -> &'static str {
            "sync"
        }
        fn busy(&self) -> bool {
            self.0.load(Ordering::SeqCst)
        }
    }

    #[test]
    fn a_polled_source_blocks_exit_and_restarts_the_count_when_it_clears() {
        let (clock, g) = guard();
        let flag = Arc::new(Flag(AtomicBool::new(true)));
        g.add_source(flag.clone());
        clock.advance(60 * MIN);
        assert!(!g.should_exit());
        assert_eq!(g.status().reasons.get("sync"), Some(&1));
        flag.0.store(false, Ordering::SeqCst);
        clock.advance(9 * MIN);
        assert!(!g.should_exit());
        clock.advance(MIN);
        assert!(g.should_exit());
    }

    /// Once `begin_shutdown` has returned true, no `try_admit` succeeds. A worker reads `begun`
    /// before asking, so an admission seen after it was set is a violation.
    #[test]
    fn nothing_is_admitted_after_shutdown_begins() {
        use std::sync::atomic::AtomicUsize;
        for _ in 0..200 {
            let clock = Arc::new(FakeClock::new());
            let g = IdleGuard::new(
                clock.clone(),
                Policy {
                    idle_after: Duration::ZERO,
                    ..Policy::default()
                },
            );
            let begun = Arc::new(AtomicBool::new(false));
            let late = Arc::new(AtomicUsize::new(0));
            let workers: Vec<_> = (0..4)
                .map(|_| {
                    let (g, begun, late) = (g.clone(), begun.clone(), late.clone());
                    std::thread::spawn(move || {
                        for _ in 0..500 {
                            let after = begun.load(Ordering::SeqCst);
                            if let Some(t) = g.try_admit("request") {
                                if after {
                                    late.fetch_add(1, Ordering::SeqCst);
                                }
                                drop(t);
                            }
                        }
                    })
                })
                .collect();
            while !g.begin_shutdown() {
                std::thread::yield_now();
            }
            begun.store(true, Ordering::SeqCst);
            assert_eq!(
                g.held(),
                0,
                "begin_shutdown returned true with a token held"
            );
            assert!(g.try_admit("request").is_none());
            for w in workers {
                w.join().unwrap();
            }
            assert_eq!(late.load(Ordering::SeqCst), 0);
        }
    }

    #[test]
    fn commit_needs_nothing_held_and_no_source_busy_and_cancel_resumes() {
        let (clock, g) = guard();
        let flag = Arc::new(Flag(AtomicBool::new(false)));
        g.add_source(flag.clone());
        clock.advance(10 * MIN);
        assert!(g.begin_shutdown());
        flag.0.store(true, Ordering::SeqCst);
        assert!(
            !g.commit_shutdown(),
            "a source turned busy during the drain"
        );
        g.cancel_shutdown();
        assert!(!g.is_draining());
        assert!(g.try_admit("request").is_some());
        flag.0.store(false, Ordering::SeqCst);
        clock.advance(10 * MIN);
        assert!(g.begin_shutdown());
        assert!(g.commit_shutdown());
    }

    #[test]
    fn shutdown_begins_only_when_idle_and_then_sticks() {
        let (clock, g) = guard();
        clock.advance(10 * MIN);
        let t = g.busy("request");
        assert!(!g.begin_shutdown());
        drop(t);
        assert!(!g.begin_shutdown(), "dropping restarted the count");
        clock.advance(10 * MIN);
        assert!(g.begin_shutdown());
        assert!(g.is_draining());
        assert!(g.begin_shutdown());
    }

    #[test]
    fn a_held_token_means_no_quiet_time() {
        let (clock, g) = guard();
        let token = g.busy("job");
        clock.advance(3 * 60 * MIN);
        let s = g.status();
        assert!(s.busy);
        assert_eq!(s.idle_for, Duration::ZERO);
        assert_eq!(g.idle_for(), Duration::ZERO);
        drop(token);
    }

    /// Hands work over from a token to itself while it is asked: it answers "not busy", and then
    /// the work turns the source busy and drops its token, as a job does that leaves a pending
    /// write behind.
    struct Handover {
        token: Mutex<Option<BusyToken>>,
        pending: AtomicBool,
    }
    impl BusySource for Handover {
        fn reason(&self) -> &'static str {
            "pending-write"
        }
        fn busy(&self) -> bool {
            let answer = self.pending.load(Ordering::SeqCst);
            if let Some(token) = lock(&self.token).take() {
                self.pending.store(true, Ordering::SeqCst);
                drop(token);
            }
            answer
        }
    }

    #[test]
    fn commit_sees_work_handed_from_a_token_to_a_source() {
        let (clock, g) = guard();
        let source = Arc::new(Handover {
            token: Mutex::new(None),
            pending: AtomicBool::new(false),
        });
        g.add_source(source.clone());
        clock.advance(10 * MIN);
        assert!(g.begin_shutdown());
        *lock(&source.token) = Some(g.busy("job"));
        assert!(
            !g.commit_shutdown(),
            "the source turned busy during the check"
        );
        source.pending.store(false, Ordering::SeqCst);
        assert!(g.commit_shutdown());
    }
}
