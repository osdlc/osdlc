# idle-guard

Idle-exit for a long-running server. The server stops itself when nobody has used it for a while.

The crate does three things:

- Work says when it is busy. A `BusyToken` marks work with a start and an end. A `BusySource`
  reports state that is polled instead.
- A timer counts quiet time on a clock. Tests can move the clock.
- A shutdown routine stops taking new work, waits for the work in hand, runs a flush hook and
  returns. The caller then exits with code 0.

The crate never exits the process itself.

## Install

```sh
cargo add idle-guard
```

## Use

```rust
use std::sync::Arc;
use std::time::Duration;
use idle_guard::{FakeClock, IdleGuard, Policy, run_until_idle};

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let clock = Arc::new(FakeClock::new());
    let guard = IdleGuard::new(clock.clone(), Policy::default());

    // Work in progress keeps the guard busy.
    let token = guard.busy("job");
    clock.advance(Duration::from_secs(3600));
    assert!(!guard.should_exit());

    // Once the work ends, the idle timer starts again.
    drop(token);
    assert!(!guard.should_exit());
    clock.advance(Duration::from_secs(600));
    assert!(guard.should_exit());

    // Shut down: drain, flush, return. The caller exits 0 afterwards.
    let report = run_until_idle(&guard, Duration::from_millis(10), || async {}).await;
    assert!(report.flushed);
}
```

In a real server, use `SystemClock` instead of `FakeClock`.

## Serve requests

Wrap the server's tower service in `IdleLayer`. Add a `BusySource` for state that is polled.

```rust
#[tokio::main(flavor = "current_thread")]
async fn main() {
    use std::convert::Infallible;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use idle_guard::{BusySource, IdleGuard, IdleLayer, Policy, SystemClock};
    use tower::{Layer, Service, ServiceExt};

    // State that is polled, not bracketed, is a `BusySource`.
    struct PendingWrites(AtomicBool);

    impl BusySource for PendingWrites {
        fn reason(&self) -> &'static str {
            "pending-writes"
        }
        fn busy(&self) -> bool {
            self.0.load(Ordering::Relaxed)
        }
    }

    let guard = IdleGuard::new(Arc::new(SystemClock::new()), Policy::default());
    guard.add_source(Arc::new(PendingWrites(AtomicBool::new(false))));

    // Wrap the server's tower service. Every request now keeps the guard busy
    // until its response body ends.
    let mut service = IdleLayer::new(guard.clone()).layer(tower::service_fn(
        |_req: http::Request<()>| async {
            Ok::<_, Infallible>(http::Response::new(http_body_util::Full::new(bytes::Bytes::from("hi"))))
        },
    ));
    let response = service.ready().await.unwrap().call(http::Request::new(())).await.unwrap();
    assert_eq!(guard.held(), 1);
    drop(response);
    assert_eq!(guard.held(), 0);

    // In the server's graceful-shutdown future, wait for idle and flush:
    // run_until_idle(&guard, std::time::Duration::from_secs(5), || async { /* flush */ }).await;
}
```

## Exports

| Export | What it is |
| --- | --- |
| `IdleGuard` | The registry of busy reasons and the idle timer. `busy` and `try_admit` hand out tokens. `touch` resets the timer. `should_exit` says the quiet time has passed. `begin_shutdown`, `commit_shutdown` and `cancel_shutdown` drive a shutdown. |
| `BusyToken` | A token for work with a start and an end. Dropping it ends the busy reason. |
| `BusySource` | A trait for busy state that is polled, such as a pending change set on disk. |
| `Policy` | `idle_after` (default 10 minutes), `stream_cap` (30 minutes) and `drain_cap` (20 seconds). |
| `Status` | A snapshot of what the guard holds. |
| `Clock`, `SystemClock`, `FakeClock` | The clock the timer reads. `FakeClock::advance` moves it in tests. |
| `IdleLayer`, `IdleService`, `IdleBody` | A tower layer. It touches the guard on every request it lets in and holds a token until the response body ends or is dropped. It ends an event stream older than `stream_cap`. It answers 503 once shutdown has begun. |
| `run_until_idle` | Waits for idle, refuses new work, drains within `drain_cap`, runs `flush` and returns a `ShutdownReport`. If work is going on when the drain ends, it calls the shutdown off and starts over. |

An upgraded connection, such as a WebSocket, counts for `IdleLayer` only until its `101` response is
sent. Hold a token from `busy` for as long as the connection is open.

`IdleLayer`'s event-stream cap and `run_until_idle` need a Tokio runtime with time enabled.

## License

MIT or Apache-2.0, at your option. See `LICENSE-MIT` and `LICENSE-APACHE`.
