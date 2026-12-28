# @osdlc/cron-slots

The slots of a cron expression in a time zone, and whether a job is due. It reads a five-field
expression, finds the slot before or after any instant, and decides whether to run a job now, wait,
or skip a slot it is too late for. Common expressions can be put into plain English.

It is plain TypeScript with no dependencies. It runs no jobs, sets no timers and reads no clock: you
pass in the time and keep the state.

Do not use it when you want a scheduler that calls your functions, or need seconds, `L`, `W`, `#` or
`@daily`.

## Install

```sh
npm install @osdlc/cron-slots
```

The package is ESM only. It runs in evergreen browsers and in Node.js 22 or later.

## Quick start

```ts
import { describeCron, nextSlot, parseCron, prevSlot } from '@osdlc/cron-slots'

const weekdays = parseCron('0 9 * * mon-fri')
const friday = Date.parse('2026-05-01T14:00:00Z')

nextSlot(weekdays, friday, 'America/New_York') // 2026-05-04T13:00:00Z, as epoch milliseconds
prevSlot(weekdays, friday, 'America/New_York') // 2026-05-01T13:00:00Z
describeCron('0 9 * * mon-fri') // 'Every weekday at 09:00'
```

`nextSlot` looks strictly after the instant, and `prevSlot` at or before it. Both give `null` when
there is no slot within eight years, as for 31 February. Without a time zone they use the machine's.

## Is a job due?

`due` takes the time now, the slot you handled last, and the schedule:

```ts
import { due } from '@osdlc/cron-slots'

const entry = { cron: '0 * * * *', tz: 'UTC' }
let last: Date | null = new Date('2026-05-01T10:00:00Z')

const { decision, slot, reason } = due(new Date('2026-05-01T11:20:00Z'), last, entry)
// 'run', for the 11:00 slot: it is late, but most of the hour is left
if (decision !== 'wait') last = slot
```

**Save `slot` as the new `last` after a `run` and after a `skip`.** `due` keeps no state, so until
you do, it gives the same answer again.

- With no `last`, it waits for the next slot. It never runs at once or catches up.
- Only the latest missed slot counts. Earlier ones are dropped.
- A slot reached within its own minute runs. A later start runs only when more than half the time to
  the following slot is left, and is skipped otherwise. `onLate: 'run'` or `onLate: 'skip'` overrides
  that.
- `running: true` says the job is still going, so it waits.

## What an expression can say

Minute, hour, day of month, month and day of week. Each takes `*`, a number, a list (`1,5`), a range
(`1-5`) and a step (`*/15`, `10/5`), and months and weekdays take three-letter English names. Sunday
is 0 or 7. When the day of month and the day of week are both given, a day matches if either does.
Only a bare `*` counts as not given: `0 0 */2 * mon` runs on odd days and on Mondays, where Vixie cron
runs on odd days that are Mondays. A range cannot run backwards: write `6-7` for `sat-sun`.

## When the clocks change

- A time that is skipped fires once, at the first minute after the gap.
- A time that repeats fires once when the hour field names one hour, as in `30 1 * * *`. Otherwise, as
  in `*/30 * * * *`, it fires both times, so the job keeps its pace.

Times from the year 1000 to 9999 work; any other throws a `RangeError`. Zones are read to the minute, so slots before a zone took a whole-minute offset, mostly before 1972, can
be off by some seconds.

## Exports

Every export is experimental and may change in any 0.x release.

| Export | What it is |
| --- | --- |
| `parseCron(expr)` | Reads an expression into a `CronSpec`; throws a `CronParseError` |
| `nextSlot(spec, after, tz?)` | The first slot after an instant, or `null` |
| `prevSlot(spec, now, tz?)` | The last slot at or before an instant, or `null` |
| `due(now, last, entry)` | A `DueDecision` for a `ScheduleEntry`: `run`, `wait` or `skip`, its slot and why |
| `describeCron(expr)` | The expression in English, or unchanged when it has no simple wording |
| `assertZone(tz)` | Throws a `RangeError` for a time zone the runtime does not know |

## Alternatives

- [croner](https://github.com/Hexagon/croner) reads more of cron's extensions and can run your jobs.
- [schedule-spec](https://crates.io/crates/schedule-spec) is this repository's Rust crate for job
  schedules. It is not the same library in Rust: it also has intervals and single times, it catches up
  under other rules, and it treats a repeated time as fixed only when the minute is one number too.

## Licence

Licensed under `MIT OR Apache-2.0`, at your option: see [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
