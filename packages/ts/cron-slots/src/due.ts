/**
 * due — decide whether a schedule entry should run now.
 *
 * `now` and `last` are arguments; nothing reads a clock or a file. The one
 * ambient input is the zone: an entry with no `tz` uses the machine zone
 * (`TZ` / the OS), resolved on every call, so identical arguments can answer
 * differently if the machine zone changes. Pass `tz` for a stable answer.
 *
 * Rules: an entry that is running is never due (no parallel self-runs); with
 * no `last` the first run is the next slot (no immediate run, no backfill);
 * otherwise only the latest missed slot counts, earlier ones are dropped. A
 * slot reached within its own minute runs on time. A later start is "late":
 * it runs only when strictly more than half the interval to the following
 * slot remains, else the slot is skipped and the skip is reported.
 * `onLate` forces either outcome.
 *
 * Caller contract: `due` keeps no state. After acting on a `run` OR a `skip`
 * the caller must record the decision's `slot` as the new `last` (a `skip`
 * counts as having handled the slot). Otherwise the next tick derives the
 * same slot again and repeats the decision until a later slot arrives.
 * `wait` needs no update.
 *
 * An invalid entry is a throw, not a decision: `CronParseError` for a bad
 * expression, `RangeError` for an unknown `tz` or an invalid `Date`.
 */

import { nextSlot, parseCron, prevSlot } from './cron.ts'
import { assertInstant, assertZone } from './zone.ts'

const MINUTE = 60_000

/**
 * A job's schedule, as `due` reads it.
 *
 * @experimental
 */
export interface ScheduleEntry {
  /** Five-field cron expression. */
  readonly cron: string
  /** IANA zone; the machine's zone (TZ / the OS, read per call) when omitted. */
  readonly tz?: string
  /** Force a late start to run or to be skipped; absent applies the half-interval rule. */
  readonly onLate?: 'run' | 'skip'
  /** The entry has a run in flight (state arrives from the caller). */
  readonly running?: boolean
}

/**
 * What to do now.
 *
 * @experimental
 */
export interface DueDecision {
  readonly decision: 'run' | 'wait' | 'skip'
  /**
   * The slot the decision is about: the one to run or skip, or the next one
   * to wait for. For `run` and `skip` the caller records it as the new `last`.
   */
  readonly slot: Date | null
  readonly reason: string
}

/**
 * Whether to run `entry` at `now`, given `last`, the slot handled last. The rules and what the caller
 * must record are in the README. Throws a `CronParseError` for a bad expression and a `RangeError` for
 * an unknown zone or an invalid `Date`.
 *
 * @experimental
 */
export function due(now: Date, last: Date | null, entry: ScheduleEntry): DueDecision {
  const spec = parseCron(entry.cron)
  assertZone(entry.tz)
  const nowMs = now.getTime()
  assertInstant(nowMs, 'now')
  if (last !== null) assertInstant(last.getTime(), 'last')
  const upcoming = (after: number): Date | null => {
    const s = nextSlot(spec, after, entry.tz)
    return s === null ? null : new Date(s)
  }

  if (entry.running === true) {
    return { decision: 'wait', slot: upcoming(nowMs), reason: 'a run is already in flight' }
  }
  if (last === null) {
    return {
      decision: 'wait',
      slot: upcoming(nowMs),
      reason: 'no previous run: waiting for the next slot',
    }
  }

  // The latest slot at or before `now`; it counts only if after `last`.
  const missed = prevSlot(spec, nowMs, entry.tz)
  if (missed === null || missed <= last.getTime()) {
    return { decision: 'wait', slot: upcoming(nowMs), reason: 'next slot not reached' }
  }
  const first = nextSlot(spec, last.getTime(), entry.tz)

  const slot = new Date(missed)
  const dropped = first !== null && first < missed ? ' (earlier missed slots dropped)' : ''
  if (nowMs - missed < MINUTE) {
    return { decision: 'run', slot, reason: `slot reached on time${dropped}` }
  }
  if (entry.onLate === 'run') {
    return { decision: 'run', slot, reason: `late start, onLate=run${dropped}` }
  }
  if (entry.onLate === 'skip') {
    return { decision: 'skip', slot, reason: `late start, onLate=skip${dropped}` }
  }
  const following = nextSlot(spec, missed, entry.tz)
  if (following === null) {
    return { decision: 'run', slot, reason: `late start, no following slot${dropped}` }
  }
  const interval = following - missed
  const remaining = following - nowMs
  if (remaining * 2 > interval) {
    return {
      decision: 'run',
      slot,
      reason: `late start, more than half the interval remains${dropped}`,
    }
  }
  return {
    decision: 'skip',
    slot,
    reason: `late start, half the interval or less remains (${Math.floor(remaining / MINUTE)} of ${interval / MINUTE} min)${dropped}`,
  }
}
