//! Idle-exit for a long-running server.
//!
//! A server that should stop when nobody uses it needs three things. This crate has all three.
//!
//! - A way for work to say "I am busy". [`IdleGuard::busy`] returns a [`BusyToken`]; the guard is
//!   busy until the token is dropped. A [`BusySource`] reports busy state that is polled instead,
//!   such as a pending change set on disk.
//! - An idle timer. [`IdleGuard`] counts quiet time on a [`Clock`]. Tests use [`FakeClock`] to move it.
//! - A shutdown routine. [`run_until_idle`] waits for idle, refuses new work, waits for the work in
//!   hand, runs a flush hook and returns. The caller then exits with code 0.
//!
//! [`IdleLayer`] connects a tower service. It touches the guard on every request, holds a token while
//! the response body lives, ends an event stream older than [`Policy::stream_cap`], and answers
//! 503 once shutdown has begun.
//!
//! The crate never exits the process itself.
//!
//! # Example
//!
//! ```
//! use std::sync::Arc;
//! use std::time::Duration;
//! use idle_guard::{FakeClock, IdleGuard, Policy, run_until_idle};
//!
//! # #[tokio::main(flavor = "current_thread")]
//! # async fn main() {
//! let clock = Arc::new(FakeClock::new());
//! let guard = IdleGuard::new(clock.clone(), Policy::default());
//!
//! // Work in progress keeps the guard busy.
//! let token = guard.busy("job");
//! clock.advance(Duration::from_secs(3600));
//! assert!(!guard.should_exit());
//!
//! // Once the work ends, the idle timer starts again.
//! drop(token);
//! assert!(!guard.should_exit());
//! clock.advance(Duration::from_secs(600));
//! assert!(guard.should_exit());
//!
//! // Shut down: drain, flush, return. The caller exits 0 afterwards.
//! let report = run_until_idle(&guard, Duration::from_millis(10), || async {}).await;
//! assert!(report.flushed);
//! # }
//! ```

mod clock;
mod guard;
mod layer;
mod shutdown;

pub use clock::{Clock, FakeClock, SystemClock};
pub use guard::{BusySource, BusyToken, IdleGuard, Policy, Status};
pub use layer::{IdleBody, IdleLayer, IdleService};
pub use shutdown::{ShutdownReport, run_until_idle};
