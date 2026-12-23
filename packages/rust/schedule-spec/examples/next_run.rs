//! Plan a missed cron run.

use chrono::{Duration, TimeZone, Utc};
use schedule_spec::{CatchUp, Spec, plan_missed};

fn main() {
    // A cron schedule: 09:00 every day, New York time.
    let spec = Spec::Cron {
        expr: "0 9 * * *".into(),
        tz: "America/New_York".into(),
    };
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
    assert_eq!(
        plan.next,
        Some(Utc.with_ymd_and_hms(2026, 3, 3, 14, 0, 0).unwrap())
    );
    println!("{plan:?}");
}
