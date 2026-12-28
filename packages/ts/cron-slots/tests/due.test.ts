import { describe, expect, test } from 'vitest'
import { due, type ScheduleEntry } from '../src/due.ts'

const at = (s: string): Date => new Date(s)
const slotIso = (d: { slot: Date | null }): string | null => d.slot?.toISOString() ?? null

// Hourly: interval 60 min. Last ran at 10:00; slot 11:00 is the one under test.
const hourly: ScheduleEntry = { cron: '0 * * * *', tz: 'UTC' }
const last = at('2026-05-01T10:00:00Z')

describe('late-start rule', () => {
  test('on time (within the slot minute) runs', () => {
    const d = due(at('2026-05-01T11:00:30Z'), last, hourly)
    expect(d.decision).toBe('run')
    expect(slotIso(d)).toBe('2026-05-01T11:00:00.000Z')
  })

  test('just over half the interval remaining runs', () => {
    // 11:29 -> 31 min remain of 60
    expect(due(at('2026-05-01T11:29:00Z'), last, hourly).decision).toBe('run')
  })

  test('exactly half the interval remaining is skipped and reported', () => {
    const d = due(at('2026-05-01T11:30:00Z'), last, hourly)
    expect(d.decision).toBe('skip')
    expect(slotIso(d)).toBe('2026-05-01T11:00:00.000Z')
    expect(d.reason).toContain('late start')
    const later = due(at('2026-05-01T11:40:07.123Z'), last, hourly)
    expect(later.reason).toContain('(19 of 60 min)')
  })

  test('less than half remaining is skipped', () => {
    expect(due(at('2026-05-01T11:45:00Z'), last, hourly).decision).toBe('skip')
  })

  test('onLate: run runs a very late start', () => {
    expect(due(at('2026-05-01T11:59:00Z'), last, { ...hourly, onLate: 'run' }).decision).toBe('run')
  })

  test('onLate: skip skips a slightly late start', () => {
    expect(due(at('2026-05-01T11:02:00Z'), last, { ...hourly, onLate: 'skip' }).decision).toBe(
      'skip',
    )
  })

  test('onLate: skip still runs a start on time', () => {
    expect(due(at('2026-05-01T11:00:10Z'), last, { ...hourly, onLate: 'skip' }).decision).toBe(
      'run',
    )
  })

  test('only the latest missed slot counts', () => {
    const d = due(at('2026-05-01T14:10:00Z'), last, { ...hourly, onLate: 'run' })
    expect(slotIso(d)).toBe('2026-05-01T14:00:00.000Z')
    expect(d.reason).toContain('earlier missed slots dropped')
  })
})

describe('waiting', () => {
  test('before the next slot waits for it', () => {
    const d = due(at('2026-05-01T10:40:00Z'), last, hourly)
    expect(d.decision).toBe('wait')
    expect(slotIso(d)).toBe('2026-05-01T11:00:00.000Z')
  })

  test('null last: waits for the next slot, never runs or backfills', () => {
    const d = due(at('2026-05-01T10:40:00Z'), null, hourly)
    expect(d.decision).toBe('wait')
    expect(slotIso(d)).toBe('2026-05-01T11:00:00.000Z')
  })

  test('null last on a slot boundary still waits for the following slot', () => {
    expect(slotIso(due(at('2026-05-01T11:00:00Z'), null, hourly))).toBe('2026-05-01T12:00:00.000Z')
  })

  test('a running entry is never due', () => {
    const d = due(at('2026-05-01T11:00:00Z'), last, { ...hourly, running: true })
    expect(d.decision).toBe('wait')
    expect(d.reason).toContain('in flight')
  })

  test('an expression that never matches waits with no slot', () => {
    const d = due(at('2026-05-01T11:00:00Z'), null, { cron: '0 0 31 2 *', tz: 'UTC' })
    expect(d).toMatchObject({ decision: 'wait', slot: null })
  })
})

describe('daylight saving', () => {
  const NY: ScheduleEntry = { cron: '30 2 * * *', tz: 'America/New_York' }
  const LON: ScheduleEntry = { cron: '30 1 * * *', tz: 'Europe/London' }

  test('New York spring forward: the nonexistent 02:30 slot runs at 03:00 EDT', () => {
    const lastRun = at('2026-03-07T07:30:00Z')
    expect(due(at('2026-03-08T06:59:00Z'), lastRun, NY).decision).toBe('wait')
    const d = due(at('2026-03-08T07:00:20Z'), lastRun, NY)
    expect(d.decision).toBe('run')
    expect(slotIso(d)).toBe('2026-03-08T07:00:00.000Z')
  })

  test('New York fall back: 01:30 runs once, not again at the repeated 01:30', () => {
    const entry: ScheduleEntry = { cron: '30 1 * * *', tz: 'America/New_York' }
    const lastRun = at('2026-10-31T05:30:00Z')
    expect(due(at('2026-11-01T05:30:10Z'), lastRun, entry).decision).toBe('run')
    expect(due(at('2026-11-01T06:30:10Z'), at('2026-11-01T05:30:10Z'), entry).decision).toBe('wait')
  })

  test('London spring forward: 01:30 does not exist, runs at 02:00 BST (01:00Z)', () => {
    const lastRun = at('2026-03-28T01:30:00Z')
    const d = due(at('2026-03-29T01:00:05Z'), lastRun, LON)
    expect(d.decision).toBe('run')
    expect(slotIso(d)).toBe('2026-03-29T01:00:00.000Z')
  })

  test('London fall back: 01:30 runs once', () => {
    const lastRun = at('2026-10-24T00:30:00Z')
    expect(due(at('2026-10-25T00:30:05Z'), lastRun, LON).decision).toBe('run')
    expect(due(at('2026-10-25T01:30:05Z'), at('2026-10-25T00:30:05Z'), LON).decision).toBe('wait')
  })

  test('half-interval rule uses real elapsed time across the jump', () => {
    // Daily slot 02:30 NY on 2026-03-08 fires at 07:00Z; next slot is 2026-03-09 06:30Z (23.5h).
    const lastRun = at('2026-03-07T07:30:00Z')
    expect(due(at('2026-03-08T18:00:00Z'), lastRun, NY).decision).toBe('run') // 12.5h remain > 11.75h
    expect(due(at('2026-03-08T19:00:00Z'), lastRun, NY).decision).toBe('skip') // 11.5h remain
  })
})

describe('contract and cost', () => {
  const NY = 'America/New_York'

  test('a skip repeats until the caller advances last to the slot', () => {
    const now = at('2026-05-01T11:45:00Z')
    const first = due(now, last, hourly)
    expect(first.decision).toBe('skip')
    // not advanced: same decision again
    expect(due(at('2026-05-01T11:50:00Z'), last, hourly).decision).toBe('skip')
    // advanced to the skipped slot: nothing more to decide
    expect(due(at('2026-05-01T11:50:00Z'), first.slot, hourly).decision).toBe('wait')
  })

  test('last equal to a slot, or later than now, waits', () => {
    expect(due(at('2026-05-01T11:10:00Z'), at('2026-05-01T11:00:00Z'), hourly).decision).toBe(
      'wait',
    )
    expect(due(at('2026-05-01T11:10:00Z'), at('2026-05-01T12:00:00Z'), hourly).decision).toBe(
      'wait',
    )
  })

  test('an invalid entry throws', () => {
    expect(() => due(at('2026-05-01T11:00:00Z'), last, { cron: 'nope' })).toThrow()
    expect(() =>
      due(at('2026-05-01T11:00:00Z'), last, { cron: '* * * * *', tz: 'Mars/X' }),
    ).toThrow(RangeError)
    expect(() => due(new Date(Number.NaN), last, hourly)).toThrow('now is not a valid time')
    expect(() => due(last, new Date(Number.NaN), hourly)).toThrow('last is not a valid time')
  })

  test('the machine zone is accepted when tz is omitted', () => {
    expect(() => due(at('2026-05-01T11:00:00Z'), last, { cron: '0 * * * *' })).not.toThrow()
  })

  test('a minutely cron with a year-old last is fast', () => {
    const t0 = performance.now()
    const d = due(at('2026-05-01T11:00:30Z'), at('2025-05-01T11:00:00Z'), {
      cron: '* * * * *',
      tz: NY,
    })
    expect(performance.now() - t0).toBeLessThan(200)
    expect(d.decision).toBe('run')
    expect(slotIso(d)).toBe('2026-05-01T11:00:00.000Z')
    expect(d.reason).toContain('earlier missed slots dropped')
  })

  test('sub-daily entry across fall back runs on real elapsed time', () => {
    const e: ScheduleEntry = { cron: '0 * * * *', tz: NY }
    // 06:00Z is the repeated 01:00 (EST): a real slot
    const d = due(at('2026-11-01T06:30:00Z'), at('2026-11-01T05:00:00Z'), e)
    expect(slotIso(d)).toBe('2026-11-01T06:00:00.000Z')
    expect(d.decision).toBe('skip') // 30 of 60 min remain: exactly half
    const onTime = due(at('2026-11-01T06:00:20Z'), at('2026-11-01T05:00:00Z'), e)
    expect(onTime.decision).toBe('run')
    expect(slotIso(onTime)).toBe('2026-11-01T06:00:00.000Z')
    // the interval is a real hour, not a distorted two
    const w = due(at('2026-11-01T05:30:00Z'), at('2026-11-01T05:00:00Z'), e)
    expect(w.decision).toBe('wait')
    expect(slotIso(w)).toBe('2026-11-01T06:00:00.000Z')
  })

  test('*/30 across fall back keeps running through the repeated hour', () => {
    const e: ScheduleEntry = { cron: '*/30 * * * *', tz: NY }
    const w = due(at('2026-11-01T05:40:00Z'), at('2026-11-01T05:30:00Z'), e)
    expect(w.decision).toBe('wait')
    expect(slotIso(w)).toBe('2026-11-01T06:00:00.000Z')
    const r = due(at('2026-11-01T06:30:10Z'), at('2026-11-01T06:00:00Z'), e)
    expect(r.decision).toBe('run')
    expect(slotIso(r)).toBe('2026-11-01T06:30:00.000Z')
  })

  test('daily entry across fall back runs once', () => {
    const e: ScheduleEntry = { cron: '30 1 * * *', tz: NY }
    const r = due(at('2026-11-01T05:30:10Z'), at('2026-10-31T05:30:00Z'), e)
    expect(r.decision).toBe('run')
    expect(slotIso(r)).toBe('2026-11-01T05:30:00.000Z')
    // the repeated 01:30 (06:30Z) is not a second slot
    const after = due(at('2026-11-01T06:30:10Z'), at('2026-11-01T05:30:00Z'), e)
    expect(after.decision).toBe('wait')
    expect(slotIso(after)).toBe('2026-11-02T06:30:00.000Z')
    // asked late, in the repeated hour, with last before: the slot is still the first reading
    const late = due(at('2026-11-01T06:10:00Z'), at('2026-10-31T05:30:00Z'), {
      ...e,
      onLate: 'run',
    })
    expect(slotIso(late)).toBe('2026-11-01T05:30:00.000Z')
  })
})
