# schedule-spec

Schedule math for a job scheduler. It works with a cron expression in a time zone, a fixed
interval, or a single time. It finds the next occurrence of a schedule. It also decides what to do
about occurrences that were missed while nothing was running.

The crate has no clock, no store and no I/O. The caller passes in the time and saves the result.

## Install

```sh
cargo add schedule-spec
```

## Example

The same code is in `examples/next_run.rs`. Run it with `cargo run --example next_run`.

```rust
use chrono::{Duration, TimeZone, Utc};
use schedule_spec::{plan_missed, CatchUp, Spec};

// A cron schedule: 09:00 every day, New York time.
let spec = Spec::Cron { expr: "0 9 * * *".into(), tz: "America/New_York".into() };
spec.validate().unwrap();

// The job last ran at 14:00 UTC on 1 March. Now it is 15:30 UTC on 2 March.
let after = Utc.with_ymd_and_hms(2026, 3, 1, 14, 0, 0).unwrap();
let now = Utc.with_ymd_and_hms(2026, 3, 2, 15, 30, 0).unwrap();

// The 09:00 run on 2 March (14:00 UTC) was missed by 90 minutes.
// With a two-hour grace, the `Once` policy still runs it, marked late.
let plan = plan_missed(&spec, after, now, CatchUp::Once, Duration::hours(2));
assert_eq!(plan.due.len(), 1);
assert!(plan.due[0].run);
assert!(plan.due[0].late);

// The next occurrence is 09:00 New York time on 3 March (14:00 UTC).
assert_eq!(plan.next, Some(Utc.with_ymd_and_hms(2026, 3, 3, 14, 0, 0).unwrap()));
```

## Items


| Export | What it is |
| --- | --- |
| `Spec` | A schedule as data: `Cron { expr, tz }`, five fields in an IANA zone, `Every { secs, anchor }`, or `Once { at }`, one occurrence. Its JSON is `{"kind":"cron",..}` or `{"kind":"every",..}`, unknown fields refused. `Once` is built in code only: its JSON is written and never read, so `{"kind":"once",..}` is refused |
| `SpecError` | Why `Spec::validate` refused a spec |
| `Spec::validate` | Refuses an expression croner cannot parse, a field count other than 5, an expression over 120 bytes, a zone that is not an IANA name, and an interval outside the bounds |
| `Spec::normalize` | Fills in an `every` anchor: the previous spec's when the interval is unchanged, else `now` |
| `Spec::next_after` | The first occurrence strictly after an instant |
| `occurrences_through` | The occurrences from `first` through `last`, oldest first, at most `cap` |
| `newest_through` | The same, but over `cap` the newest ones, ending at the true last occurrence |
| `MIN_EVERY_SECS`, `MAX_EVERY_SECS` | The bounds of an `every` interval: one minute to 366 days |
| `CatchUp` | The policy for missed occurrences: `Skip`, `Once` or `All`, with `as_str` and `parse` for a store's text column |
| `MISSED_SCAN_CAP` | Most occurrences listed when looking for missed ones |
| `CATCH_UP_ALL_CAP` | Most runs the `all` policy creates |
| `plan_missed` | What to do at `now` about a spec's occurrences after `after`, up to and including `now`, under a `CatchUp` and a grace; its rustdoc in [`src/plan.rs`](src/plan.rs) has the rules |
| `Due` | One thing to do: the occurrence it is written against, how many it `stands_for`, whether to `run` it or only record it as missed, and whether it is `late` |
| `Plan` | What `plan_missed` returns: the `due` list, oldest first, and `next`, the first occurrence after `now` |
| `ON_TIME_SECS` | An occurrence more than this many seconds old is late: 60 |

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
