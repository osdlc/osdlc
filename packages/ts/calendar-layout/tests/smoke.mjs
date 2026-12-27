// Runs the BUILT package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so dist/ is compiled but
// never run anywhere else.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `package-checks ts` copies it into a clean project that
// installed the tarball, so it must not import other repo files.

import { strict as assert } from 'node:assert'

import { layoutBars, layoutDay, splitByDay, viewDays } from '@osdlc/calendar-layout'

const timeZone = 'Europe/Berlin'
const events = [
  { start: '2026-11-23T08:00:00Z', end: '2026-11-23T10:00:00Z' },
  { start: '2026-11-23T09:00:00Z', end: '2026-11-23T11:00:00Z' },
]
const days = viewDays('week', '2026-11-25')
assert.equal(days[0], '2026-11-23')

const [monday] = splitByDay(events, days, timeZone)
const { events: placed } = layoutDay(monday.segments, { day: days[0], timeZone, hourPx: 40 })
assert.deepEqual(
  placed.map((p) => [p.top, p.height, p.lane, p.lanes]),
  [
    [360, 80, 0, 2],
    [400, 80, 1, 2],
  ],
)
assert.deepEqual(layoutBars(events, days, timeZone, { maxLanes: 1 }).hidden, [2, 0, 0, 0, 0, 0, 0])

process.stdout.write('calendar-layout smoke: OK\n')
