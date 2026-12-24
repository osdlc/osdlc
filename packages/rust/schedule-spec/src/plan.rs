//! What to do about a schedule at an instant: the occurrences that came due since the last plan,
//! on time or missed, under a catch-up policy. The caller writes what it returns.

use chrono::{DateTime, Duration, Utc};

use crate::{CATCH_UP_ALL_CAP, CatchUp, MISSED_SCAN_CAP, Spec, newest_n, newest_through};

/// An occurrence more than this many seconds old is late.
pub const ON_TIME_SECS: i64 = 60;

/// One thing to do about a schedule now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Due {
    /// The occurrence it is written against: the newest one it covers.
    pub scheduled_for: DateTime<Utc>,
    /// How many occurrences it covers.
    pub stands_for: u32,
    /// Run it, or only record it as missed.
    pub run: bool,
    /// `now` is more than [`ON_TIME_SECS`] seconds after `scheduled_for`.
    pub late: bool,
}

/// What `plan_missed` decided.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    /// Oldest first. Empty when nothing came due.
    pub due: Vec<Due>,
    /// The first occurrence after `now`.
    pub next: Option<DateTime<Utc>>,
}

/// What to do at `now` about the occurrences in `(after, now]`, by the first row that matches:
///
/// | Occurrences in `(after, now]` | Policy | Gives |
/// | --- | --- | --- |
/// | None | any | No `due` |
/// | Any | `All` | One `Due` per occurrence, the newest [`CATCH_UP_ALL_CAP`] at most, each run whatever `grace` is |
/// | The newest is at most `ON_TIME_SECS` old | `Skip`, `Once` | One `Due`: run, not late, standing for all of them |
/// | The newest is older, and within `grace` | `Once` | One `Due`: run, late, standing for all of them |
/// | The newest is older than `grace` | `Once` | One `Due`: not run, late, standing for all of them |
/// | The newest is older than `ON_TIME_SECS` | `Skip` | One `Due`: not run, late, standing for all of them |
///
/// Both bounds are inclusive: exactly `ON_TIME_SECS` old is on time, exactly `grace` old is
/// within grace. Over [`MISSED_SCAN_CAP`] occurrences, `Skip` and `Once` still give the true newest
/// as `scheduled_for` (from [`newest_through`]), and `stands_for` is a floor. A spec with no next occurrence, such as
/// a cron that does not parse or an `every` with no anchor, gives an empty plan with `next: None`.
pub fn plan_missed(
    spec: &Spec,
    after: DateTime<Utc>,
    now: DateTime<Utc>,
    catch_up: CatchUp,
    grace: Duration,
) -> Plan {
    let next = spec.next_after(now);
    let Some(first) = spec.next_after(after).filter(|t| *t <= now) else {
        return Plan {
            due: Vec::new(),
            next,
        };
    };
    let on_time = Duration::seconds(ON_TIME_SECS);
    let due = match catch_up {
        // Not from `newest_through`, whose list may hold fewer than the cap.
        CatchUp::All => newest_n(spec, first, now, CATCH_UP_ALL_CAP)
            .into_iter()
            .map(|t| Due {
                scheduled_for: t,
                stands_for: 1,
                run: true,
                late: now - t > on_time,
            })
            .collect(),
        CatchUp::Once | CatchUp::Skip => {
            let (occ, _) = newest_through(spec, first, now, MISSED_SCAN_CAP);
            let Some(&newest) = occ.last() else {
                return Plan {
                    due: Vec::new(),
                    next,
                };
            };
            let age = now - newest;
            let late = age > on_time;
            let run = !late || (catch_up == CatchUp::Once && age <= grace);
            vec![Due {
                scheduled_for: newest,
                stands_for: u32::try_from(occ.len()).unwrap_or(u32::MAX),
                run,
                late,
            }]
        }
    };
    Plan { due, next }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    fn at(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, mo, d, h, mi, s).unwrap()
    }

    /// 15:00 in Chicago: 21:00Z each day in late November 2026.
    fn daily() -> Spec {
        Spec::Cron {
            expr: "0 15 * * *".into(),
            tz: "America/Chicago".into(),
        }
    }

    fn hourly() -> Spec {
        Spec::Every {
            secs: 3600,
            anchor: Some(at(2026, 1, 1, 0, 0, 0)),
        }
    }

    /// Every minute of every Monday.
    fn mondays() -> Spec {
        Spec::Cron {
            expr: "* * * * 1".into(),
            tz: "UTC".into(),
        }
    }

    fn day() -> Duration {
        Duration::hours(24)
    }

    fn one(scheduled_for: DateTime<Utc>, stands_for: u32, run: bool, late: bool) -> Vec<Due> {
        vec![Due {
            scheduled_for,
            stands_for,
            run,
            late,
        }]
    }

    #[test]
    fn nothing_due_gives_no_due_and_the_next_time() {
        let empty = Plan {
            due: vec![],
            next: Some(at(2026, 11, 24, 21, 0, 0)),
        };
        assert_eq!(
            plan_missed(
                &daily(),
                at(2026, 11, 23, 21, 0, 0),
                at(2026, 11, 24, 20, 59, 59),
                CatchUp::Once,
                day()
            ),
            empty
        );
        let now = at(2026, 11, 24, 20, 59, 59);
        assert_eq!(plan_missed(&daily(), now, now, CatchUp::Once, day()), empty);
        // `after` past `now`: the span is empty too.
        assert_eq!(
            plan_missed(&daily(), now + day(), now, CatchUp::Once, day()),
            empty
        );
    }

    #[test]
    fn an_on_time_occurrence_runs_and_is_not_late() {
        let after = at(2026, 11, 23, 21, 0, 0);
        let now = at(2026, 11, 24, 21, 0, 30);
        let want = Plan {
            due: one(at(2026, 11, 24, 21, 0, 0), 1, true, false),
            next: Some(at(2026, 11, 25, 21, 0, 0)),
        };
        assert_eq!(
            plan_missed(&daily(), after, now, CatchUp::Skip, Duration::zero()),
            want
        );
        assert_eq!(
            plan_missed(&daily(), after, now, CatchUp::Once, day()),
            want
        );
        // Several occurrences, the newest exactly 60 seconds old: one run standing for all three.
        assert_eq!(
            plan_missed(
                &daily(),
                at(2026, 11, 22, 21, 0, 0),
                at(2026, 11, 25, 21, 1, 0),
                CatchUp::Skip,
                Duration::zero()
            ),
            Plan {
                due: one(at(2026, 11, 25, 21, 0, 0), 3, true, false),
                next: Some(at(2026, 11, 26, 21, 0, 0)),
            }
        );
    }

    #[test]
    fn once_runs_the_newest_late_occurrence_within_grace() {
        assert_eq!(
            plan_missed(
                &daily(),
                at(2026, 11, 22, 21, 0, 0),
                at(2026, 11, 25, 23, 0, 0),
                CatchUp::Once,
                day()
            ),
            Plan {
                due: one(at(2026, 11, 25, 21, 0, 0), 3, true, true),
                next: Some(at(2026, 11, 26, 21, 0, 0)),
            }
        );
    }

    #[test]
    fn once_records_missed_past_grace() {
        assert_eq!(
            plan_missed(
                &daily(),
                at(2026, 11, 22, 21, 0, 0),
                at(2026, 11, 25, 23, 0, 0),
                CatchUp::Once,
                Duration::hours(1)
            ),
            Plan {
                due: one(at(2026, 11, 25, 21, 0, 0), 3, false, true),
                next: Some(at(2026, 11, 26, 21, 0, 0)),
            }
        );
    }

    #[test]
    fn skip_records_missed_when_late() {
        assert_eq!(
            plan_missed(
                &daily(),
                at(2026, 11, 22, 21, 0, 0),
                at(2026, 11, 25, 23, 0, 0),
                CatchUp::Skip,
                day()
            ),
            Plan {
                due: one(at(2026, 11, 25, 21, 0, 0), 3, false, true),
                next: Some(at(2026, 11, 26, 21, 0, 0)),
            }
        );
    }

    #[test]
    fn all_gives_one_due_per_occurrence_capped_at_ten() {
        let after = at(2026, 1, 1, 0, 0, 0);
        let each = |h: u32, late: bool| Due {
            scheduled_for: at(2026, 1, 1, h, 0, 0),
            stands_for: 1,
            run: true,
            late,
        };
        assert_eq!(
            plan_missed(
                &hourly(),
                after,
                at(2026, 1, 1, 3, 30, 0),
                CatchUp::All,
                day()
            ),
            Plan {
                due: vec![each(1, true), each(2, true), each(3, true)],
                next: Some(at(2026, 1, 1, 4, 0, 0)),
            }
        );
        // Thirty occurrences: the newest ten, from 21:00 on the 1st, only the last of them on time.
        assert_eq!(
            plan_missed(
                &hourly(),
                after,
                at(2026, 1, 2, 6, 0, 30),
                CatchUp::All,
                day()
            ),
            Plan {
                due: (0..10)
                    .map(|h| Due {
                        scheduled_for: at(2026, 1, 1, 21, 0, 0) + Duration::hours(h),
                        stands_for: 1,
                        run: true,
                        late: h != 9,
                    })
                    .collect(),
                next: Some(at(2026, 1, 2, 7, 0, 0)),
            }
        );
        // The same span under `Once`: one run standing for the three.
        assert_eq!(
            plan_missed(
                &hourly(),
                after,
                at(2026, 1, 1, 3, 30, 0),
                CatchUp::Once,
                day()
            ),
            Plan {
                due: one(at(2026, 1, 1, 3, 0, 0), 3, true, true),
                next: Some(at(2026, 1, 1, 4, 0, 0)),
            }
        );
    }

    #[test]
    fn the_bounds_are_inclusive() {
        let after = at(2026, 11, 24, 21, 0, 0);
        let scheduled_for = at(2026, 11, 25, 21, 0, 0);
        let next = Some(at(2026, 11, 26, 21, 0, 0));
        let at_now = |h: u32, mi: u32, s: u32| {
            plan_missed(
                &daily(),
                after,
                at(2026, 11, 25, h, mi, s),
                CatchUp::Once,
                Duration::hours(1),
            )
        };
        // `now` is itself the occurrence: counted, and `next` is the one after it.
        assert_eq!(
            at_now(21, 0, 0),
            Plan {
                due: one(scheduled_for, 1, true, false),
                next
            }
        );
        // Exactly 60 seconds old is on time.
        assert_eq!(
            at_now(21, 1, 0),
            Plan {
                due: one(scheduled_for, 1, true, false),
                next
            }
        );
        // One second more is late, and within grace.
        assert_eq!(
            at_now(21, 1, 1),
            Plan {
                due: one(scheduled_for, 1, true, true),
                next
            }
        );
        // Exactly `grace` old is within grace.
        assert_eq!(
            at_now(22, 0, 0),
            Plan {
                due: one(scheduled_for, 1, true, true),
                next
            }
        );
        // One second more is past it.
        assert_eq!(
            at_now(22, 0, 1),
            Plan {
                due: one(scheduled_for, 1, false, true),
                next
            }
        );
    }

    #[test]
    fn a_long_gap_is_scanned_to_the_cap() {
        let minutely = Spec::Every {
            secs: 60,
            anchor: Some(at(2026, 1, 1, 0, 0, 0)),
        };
        let after = at(2026, 1, 1, 0, 0, 0);
        let now = at(2026, 1, 2, 9, 20, 30);
        // 2000 occurrences in the span; the scan stops at 1000, ending at the true newest.
        assert_eq!(
            plan_missed(&minutely, after, now, CatchUp::Once, day()),
            Plan {
                due: one(at(2026, 1, 2, 9, 20, 0), 1000, true, false),
                next: Some(at(2026, 1, 2, 9, 21, 0)),
            }
        );
        // `All`: the newest ten, 09:11 to 09:20, only the last of them on time.
        assert_eq!(
            plan_missed(&minutely, after, now, CatchUp::All, day()),
            Plan {
                due: (11..=20)
                    .map(|mi| Due {
                        scheduled_for: at(2026, 1, 2, 9, mi, 0),
                        stands_for: 1,
                        run: true,
                        late: mi != 20,
                    })
                    .collect(),
                next: Some(at(2026, 1, 2, 9, 21, 0)),
            }
        );
    }

    #[test]
    fn a_clustered_overflow_plans_from_the_true_newest() {
        // A Sunday to the Sunday after: the Monday's 1440 occurrences sit at the start of the span
        // and nothing follows them. The true newest, Monday 23:59, is six days old.
        let after = at(2026, 1, 4, 12, 0, 0);
        let now = at(2026, 1, 11, 23, 59, 0);
        let next = Some(at(2026, 1, 12, 0, 0, 0));
        let grace = Duration::hours(145);
        assert_eq!(
            plan_missed(&mondays(), after, now, CatchUp::Once, grace),
            Plan {
                due: one(at(2026, 1, 5, 23, 59, 0), 720, true, true),
                next,
            }
        );
        // `All`: the newest ten, 23:50 to 23:59 of the Monday, every one late.
        assert_eq!(
            plan_missed(&mondays(), after, now, CatchUp::All, grace),
            Plan {
                due: (50..=59)
                    .map(|mi| Due {
                        scheduled_for: at(2026, 1, 5, 23, mi, 0),
                        stands_for: 1,
                        run: true,
                        late: true,
                    })
                    .collect(),
                next,
            }
        );
    }

    #[test]
    fn all_runs_ten_when_the_newest_few_follow_a_long_gap() {
        // The Monday's 1440 occurrences, six days of nothing, then two on the next Monday. The
        // newest ten are 23:52 to 23:59 of the first Monday and 00:00 and 00:01 of the second.
        let newest = at(2026, 1, 12, 0, 1, 0);
        let plan = plan_missed(
            &mondays(),
            at(2026, 1, 4, 12, 0, 0),
            newest,
            CatchUp::All,
            Duration::zero(),
        );
        let times: Vec<_> = plan.due.iter().map(|d| d.scheduled_for).collect();
        let want: Vec<_> = (52..=59)
            .map(|mi| at(2026, 1, 5, 23, mi, 0))
            .chain([at(2026, 1, 12, 0, 0, 0), newest])
            .collect();
        assert_eq!(times, want);
        assert!(plan.due.iter().all(|d| d.run && d.stands_for == 1));
    }

    #[test]
    fn a_spec_with_no_next_time_gives_an_empty_plan() {
        let unanchored = Spec::Every {
            secs: 3600,
            anchor: None,
        };
        assert_eq!(
            plan_missed(
                &unanchored,
                at(2026, 1, 1, 0, 0, 0),
                at(2026, 1, 2, 0, 0, 0),
                CatchUp::Once,
                day()
            ),
            Plan {
                due: vec![],
                next: None
            }
        );
    }

    /// One time, at 15:00 in Chicago on 2026-11-25.
    fn once() -> Spec {
        Spec::Once {
            at: at(2026, 11, 25, 21, 0, 0),
        }
    }

    #[test]
    fn a_once_follows_each_row_of_the_table() {
        let after = at(2026, 11, 24, 0, 0, 0);
        let when = at(2026, 11, 25, 21, 0, 0);
        let plan = |now: DateTime<Utc>, catch_up: CatchUp, grace: Duration| {
            plan_missed(&once(), after, now, catch_up, grace)
        };
        let done = |due: Vec<Due>| Plan { due, next: None };

        // Before it: nothing due, and it is next. After it was planned: nothing, and no next.
        assert_eq!(
            plan(when - Duration::seconds(1), CatchUp::Once, day()),
            Plan {
                due: vec![],
                next: Some(when),
            }
        );
        assert_eq!(
            plan_missed(&once(), when, when + day(), CatchUp::Once, day()),
            done(vec![])
        );
        // `All`: its one occurrence, run.
        assert_eq!(
            plan(when + Duration::hours(2), CatchUp::All, day()),
            done(one(when, 1, true, true))
        );
        // On time, under either policy.
        for catch_up in [CatchUp::Once, CatchUp::Skip] {
            assert_eq!(
                plan(when + Duration::seconds(60), catch_up, day()),
                done(one(when, 1, true, false))
            );
        }
        // Late within grace runs; late past it, or late under `skip`, is only recorded.
        assert_eq!(
            plan(when + Duration::hours(2), CatchUp::Once, day()),
            done(one(when, 1, true, true))
        );
        assert_eq!(
            plan(when + Duration::hours(2), CatchUp::Once, Duration::hours(1)),
            done(one(when, 1, false, true))
        );
        assert_eq!(
            plan(when + Duration::hours(2), CatchUp::Skip, day()),
            done(one(when, 1, false, true))
        );
    }

    fn half_past_two_in_chicago() -> Spec {
        Spec::Cron {
            expr: "30 2 * * *".into(),
            tz: "America/Chicago".into(),
        }
    }

    // 2026-03-08, clocks go forward: 02:00 CST becomes 03:00 CDT, and 02:30 does not exist.
    #[test]
    fn a_0230_job_runs_at_0300_when_clocks_go_forward() {
        let spec = half_past_two_in_chicago();
        let after = at(2026, 3, 7, 8, 30, 0);
        // Just before the gap closes: nothing due yet, and the next time is 03:00 CDT.
        assert_eq!(
            plan_missed(
                &spec,
                after,
                at(2026, 3, 8, 7, 59, 59),
                CatchUp::Once,
                day()
            ),
            Plan {
                due: vec![],
                next: Some(at(2026, 3, 8, 8, 0, 0)),
            }
        );
        // Ten seconds after 03:00 CDT: the job runs, on time, at the instant after the gap.
        assert_eq!(
            plan_missed(&spec, after, at(2026, 3, 8, 8, 0, 10), CatchUp::Once, day()),
            Plan {
                due: one(at(2026, 3, 8, 8, 0, 0), 1, true, false),
                next: Some(at(2026, 3, 9, 7, 30, 0)),
            }
        );
        // 02:30 CST, 08:30Z, does not also fire: the next occurrence is the day after.
        assert_eq!(
            plan_missed(
                &spec,
                at(2026, 3, 8, 8, 0, 0),
                at(2026, 3, 8, 8, 30, 10),
                CatchUp::Once,
                day()
            ),
            Plan {
                due: vec![],
                next: Some(at(2026, 3, 9, 7, 30, 0)),
            }
        );
    }

    // 2026-11-01, clocks go back: 02:00 CDT becomes 01:00 CST, and 01:30 happens twice.
    #[test]
    fn a_0130_job_runs_the_first_time_round_only() {
        let spec = Spec::Cron {
            expr: "30 1 * * *".into(),
            tz: "America/Chicago".into(),
        };
        let first = at(2026, 11, 1, 6, 30, 0);
        let next = Some(at(2026, 11, 2, 7, 30, 0));
        // 01:30 CDT: due, on time.
        let now = first + Duration::seconds(5);
        assert_eq!(
            plan_missed(&spec, first - day(), now, CatchUp::Once, day()),
            Plan {
                due: one(first, 1, true, false),
                next,
            }
        );
        // 01:30 CST, an hour later: nothing more is due.
        assert_eq!(
            plan_missed(&spec, now, now + Duration::hours(1), CatchUp::Once, day()),
            Plan { due: vec![], next }
        );
    }

    // 2026-11-01, clocks go back: 02:00 CDT becomes 01:00 CST, and 02:30 happens once, in CST.
    #[test]
    fn a_0230_job_runs_once_when_clocks_go_back() {
        let spec = half_past_two_in_chicago();
        let after = at(2026, 10, 31, 7, 30, 0);
        // 24 hours after yesterday's run, 01:30 CST: nothing is due; 02:30 CST is an hour away.
        assert_eq!(
            plan_missed(
                &spec,
                after,
                at(2026, 11, 1, 7, 30, 5),
                CatchUp::Once,
                day()
            ),
            Plan {
                due: vec![],
                next: Some(at(2026, 11, 1, 8, 30, 0)),
            }
        );
        // 02:30 CST: the one run of the night, on time.
        assert_eq!(
            plan_missed(
                &spec,
                after,
                at(2026, 11, 1, 8, 30, 5),
                CatchUp::Once,
                day()
            ),
            Plan {
                due: one(at(2026, 11, 1, 8, 30, 0), 1, true, false),
                next: Some(at(2026, 11, 2, 8, 30, 0)),
            }
        );
    }
}
