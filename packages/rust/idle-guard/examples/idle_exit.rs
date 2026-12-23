//! Hold a busy token, let the idle timer run out, then shut down.
//!
//! Run it with `cargo run -p idle-guard --example idle_exit`.

use std::sync::Arc;
use std::time::Duration;

use idle_guard::{FakeClock, IdleGuard, Policy, run_until_idle};

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let clock = Arc::new(FakeClock::new());
    let guard = IdleGuard::new(clock.clone(), Policy::default());

    // While a token is held, the guard is busy however long it waits.
    let token = guard.busy("job");
    clock.advance(Duration::from_secs(3600));
    println!("busy, should exit: {}", guard.should_exit());

    // After the token drops, the idle timer starts again.
    drop(token);
    clock.advance(Duration::from_secs(600));
    println!("idle, should exit: {}", guard.should_exit());

    // Drain, flush and return. The caller would exit with code 0 here.
    let report = run_until_idle(&guard, Duration::from_millis(10), || async {
        println!("flushing");
    })
    .await;
    println!("flushed: {}", report.flushed);
}
