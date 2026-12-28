// Runs the BUILT package under Node. The unit tests run the TypeScript source
// (vitest.config.ts aliases the package name to it), so dist/ is compiled but
// never run anywhere else.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `package-checks ts` copies it into a clean project that
// installed the tarball, so it must not import other repo files.

import { strict as assert } from 'node:assert'

import { CronParseError, describeCron, due, nextSlot, parseCron } from '@osdlc/cron-slots'

const next = nextSlot(
  parseCron('30 2 * * *'),
  Date.parse('2026-03-08T00:00:00Z'),
  'America/New_York',
)
assert.equal(new Date(next).toISOString(), '2026-03-08T07:00:00.000Z')
assert.throws(() => parseCron('nope'), CronParseError)
assert.equal(describeCron('0 9 * * 1-5'), 'Every weekday at 09:00')

const last = new Date('2026-05-01T10:00:00Z')
const entry = { cron: '0 * * * *', tz: 'UTC' }
assert.equal(due(new Date('2026-05-01T11:00:30Z'), last, entry).decision, 'run')

process.stdout.write('cron-slots smoke: OK\n')
