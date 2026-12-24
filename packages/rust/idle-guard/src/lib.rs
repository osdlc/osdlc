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
//! [`IdleLayer`] connects a tower service. It touches the guard on every request it lets in, holds a
//! token until the response body ends or is dropped, ends an event stream older than
//! [`Policy::stream_cap`], and answers 503 once shutdown has begun.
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
//!
//! # Serving requests
//!
//! ```
//! # #[tokio::main(flavor = "current_thread")]
//! # async fn main() {
//! use std::convert::Infallible;
//! use std::sync::Arc;
//! use std::sync::atomic::{AtomicBool, Ordering};
//! use idle_guard::{BusySource, IdleGuard, IdleLayer, Policy, SystemClock};
//! use tower::{Layer, Service, ServiceExt};
//!
//! // State that is polled, not bracketed, is a `BusySource`.
//! struct PendingWrites(AtomicBool);
//!
//! impl BusySource for PendingWrites {
//!     fn reason(&self) -> &'static str {
//!         "pending-writes"
//!     }
//!     fn busy(&self) -> bool {
//!         self.0.load(Ordering::Relaxed)
//!     }
//! }
//!
//! let guard = IdleGuard::new(Arc::new(SystemClock::new()), Policy::default());
//! guard.add_source(Arc::new(PendingWrites(AtomicBool::new(false))));
//!
//! // Wrap the server's tower service. Every request now keeps the guard busy
//! // until its response body ends.
//! let mut service = IdleLayer::new(guard.clone()).layer(tower::service_fn(
//!     |_req: http::Request<()>| async {
//!         Ok::<_, Infallible>(http::Response::new(http_body_util::Full::new(bytes::Bytes::from("hi"))))
//!     },
//! ));
//! let response = service.ready().await.unwrap().call(http::Request::new(())).await.unwrap();
//! assert_eq!(guard.held(), 1);
//! drop(response);
//! assert_eq!(guard.held(), 0);
//!
//! // In the server's graceful-shutdown future, wait for idle and flush:
//! // run_until_idle(&guard, std::time::Duration::from_secs(5), || async { /* flush */ }).await;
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
