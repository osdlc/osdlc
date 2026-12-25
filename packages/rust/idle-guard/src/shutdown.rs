//! Wait for idle, drain, flush, return.

use std::future::Future;
use std::time::Duration;

use crate::guard::IdleGuard;

/// How the shutdown went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShutdownReport {
    /// The flush hook finished within [`crate::Policy::drain_cap`].
    pub flushed: bool,
    /// How many times work was going on when a drain ended, and the shutdown was called off.
    pub cancelled: u32,
}

/// Poll every `poll` until the guard is idle, then refuse new requests
/// ([`IdleGuard::begin_shutdown`]), wait up to [`crate::Policy::drain_cap`] for nothing to be busy,
/// and commit ([`IdleGuard::commit_shutdown`]); if work remains, call the shutdown off and start
/// over. After a commit, run `flush` within one more drain cap and return, so the caller can exit
/// 0: a clean exit lets a host stop the process. Needs a Tokio runtime with time enabled.
///
/// A shutdown that has already begun is carried on from the drain, with no wait for idle. That is
/// also what a call finds after an earlier one was dropped during its drain, as in a `select!`: the
/// guard then refuses requests until another call or [`IdleGuard::cancel_shutdown`].
///
/// Work that starts after the commit is not stopped: see [`IdleGuard::commit_shutdown`].
pub async fn run_until_idle<F, Fut>(guard: &IdleGuard, poll: Duration, flush: F) -> ShutdownReport
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = ()>,
{
    let cap = guard.policy().drain_cap;
    // Each step polls every source (one may parse a file): a quarter second, or `poll` if shorter.
    let step = Duration::from_millis(250).min(poll);
    let mut cancelled = 0;
    loop {
        // Not `begin_shutdown` alone: once draining, it is false for as long as a source is busy,
        // and that wait has no cap.
        while !guard.is_draining() && !guard.begin_shutdown() {
            tokio::time::sleep(poll).await;
        }
        // A cap too large to add (`Duration::MAX`) means no deadline.
        let deadline = tokio::time::Instant::now().checked_add(cap);
        while guard.status().busy && deadline.is_none_or(|d| tokio::time::Instant::now() < d) {
            tokio::time::sleep(step).await;
        }
        if guard.commit_shutdown() {
            let flushed = tokio::time::timeout(cap, flush()).await.is_ok();
            return ShutdownReport { flushed, cancelled };
        }
        guard.cancel_shutdown();
        cancelled += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::FakeClock;
    use crate::guard::Policy;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn guard() -> (Arc<FakeClock>, IdleGuard) {
        let clock = Arc::new(FakeClock::new());
        let policy = Policy {
            idle_after: Duration::from_secs(10),
            drain_cap: Duration::from_secs(2),
            ..Policy::default()
        };
        (clock.clone(), IdleGuard::new(clock, policy))
    }

    #[tokio::test(start_paused = true)]
    async fn waits_for_idle_then_flushes() {
        let (clock, g) = guard();
        let ran = Arc::new(AtomicBool::new(false));
        let ran2 = ran.clone();
        let g2 = g.clone();
        let task = tokio::spawn(async move {
            run_until_idle(&g2, Duration::from_millis(100), || async move {
                ran2.store(true, Ordering::SeqCst);
            })
            .await
        });
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert!(!task.is_finished(), "not idle yet");
        clock.advance(Duration::from_secs(10));
        let report = task.await.unwrap();
        assert_eq!(
            report,
            ShutdownReport {
                flushed: true,
                cancelled: 0
            }
        );
        assert!(ran.load(Ordering::SeqCst));
        assert!(g.is_draining());
    }

    struct Flag(AtomicBool);
    impl crate::guard::BusySource for Flag {
        fn reason(&self) -> &'static str {
            "job"
        }
        fn busy(&self) -> bool {
            self.0.load(Ordering::SeqCst)
        }
    }

    /// Idle for `begin_shutdown` and one drain check, then busy for the commit check and the three
    /// polls after it.
    struct StartsMidDrain(std::sync::atomic::AtomicUsize);
    impl crate::guard::BusySource for StartsMidDrain {
        fn reason(&self) -> &'static str {
            "job"
        }
        fn busy(&self) -> bool {
            (2..6).contains(&self.0.fetch_add(1, Ordering::SeqCst))
        }
    }

    /// A job that starts after the shutdown began and before the commit calls the shutdown off:
    /// nothing is flushed under it, and the process leaves only once the guard is idle again.
    #[tokio::test(start_paused = true)]
    async fn a_source_busy_during_the_drain_cancels_the_shutdown() {
        let (clock, g) = guard();
        g.add_source(Arc::new(StartsMidDrain(Default::default())));
        clock.advance(Duration::from_secs(10));
        let g2 = g.clone();
        let task = tokio::spawn(async move {
            run_until_idle(&g2, Duration::from_millis(100), || async {}).await
        });
        for _ in 0..60 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            clock.advance(Duration::from_secs(10));
            if task.is_finished() {
                break;
            }
        }
        let report = task.await.unwrap();
        assert!(report.flushed);
        assert_eq!(report.cancelled, 1);
    }

    #[tokio::test(start_paused = true)]
    async fn work_that_ends_within_the_cap_is_waited_for() {
        let (clock, g) = guard();
        let job = Arc::new(Flag(AtomicBool::new(false)));
        g.add_source(job.clone());
        clock.advance(Duration::from_secs(10));
        assert!(g.begin_shutdown());
        job.0.store(true, Ordering::SeqCst);
        let job2 = job.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(1)).await;
            job2.0.store(false, Ordering::SeqCst);
        });
        let report = run_until_idle(&g, Duration::from_millis(100), || async {}).await;
        assert_eq!(
            report,
            ShutdownReport {
                flushed: true,
                cancelled: 0
            }
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_hung_flush_is_cut_off_at_the_cap() {
        let (clock, g) = guard();
        clock.advance(Duration::from_secs(10));
        let report = run_until_idle(&g, Duration::from_millis(100), || {
            std::future::pending::<()>()
        })
        .await;
        assert!(!report.flushed);
    }

    #[tokio::test(start_paused = true)]
    async fn an_unbounded_drain_cap_does_not_overflow() {
        let clock = Arc::new(FakeClock::new());
        let policy = Policy {
            drain_cap: Duration::MAX,
            ..Policy::default()
        };
        let g = IdleGuard::new(clock.clone(), policy);
        clock.advance(Duration::from_secs(3600));
        let report = run_until_idle(&g, Duration::from_millis(10), || async {}).await;
        assert!(report.flushed);
    }

    /// The drain cap also holds for a shutdown the caller had already begun: requests are not
    /// refused for as long as a source stays busy.
    #[tokio::test(start_paused = true)]
    async fn a_shutdown_begun_by_the_caller_is_called_off_at_the_cap() {
        let (clock, g) = guard();
        let job = Arc::new(Flag(AtomicBool::new(false)));
        g.add_source(job.clone());
        clock.advance(Duration::from_secs(10));
        assert!(g.begin_shutdown());
        job.0.store(true, Ordering::SeqCst);
        let g2 = g.clone();
        let task = tokio::spawn(async move {
            run_until_idle(&g2, Duration::from_millis(100), || async {}).await
        });
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert!(g.is_draining(), "within the cap the job is waited for");
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(!g.is_draining(), "requests are served again");
        job.0.store(false, Ordering::SeqCst);
        clock.advance(Duration::from_secs(10));
        let report = task.await.unwrap();
        assert_eq!(
            report,
            ShutdownReport {
                flushed: true,
                cancelled: 1
            }
        );
    }
}
