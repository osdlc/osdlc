// The README's examples, run through the package name.
import { describeCron, due, nextSlot, parseCron, prevSlot } from '@osdlc/cron-slots'
import { expect, test } from 'vitest'

test('quick start', () => {
  const weekdays = parseCron('0 9 * * mon-fri')
  const friday = Date.parse('2026-05-01T14:00:00Z')

  const next = nextSlot(weekdays, friday, 'America/New_York')
  expect(new Date(next!).toISOString()).toBe('2026-05-04T13:00:00.000Z')
  const previous = prevSlot(weekdays, friday, 'America/New_York')
  expect(new Date(previous!).toISOString()).toBe('2026-05-01T13:00:00.000Z')
  expect(describeCron('0 9 * * mon-fri')).toBe('Every weekday at 09:00')
})

test('is a job due', () => {
  const entry = { cron: '0 * * * *', tz: 'UTC' }
  let last: Date | null = new Date('2026-05-01T10:00:00Z')

  const decision = due(new Date('2026-05-01T11:20:00Z'), last, entry)
  expect(decision.decision).toBe('run')
  expect(decision.slot).toEqual(new Date('2026-05-01T11:00:00Z'))
  if (decision.decision !== 'wait') last = decision.slot

  expect(due(new Date('2026-05-01T11:21:00Z'), last, entry).decision).toBe('wait')
})
