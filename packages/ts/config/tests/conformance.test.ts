/**
 * Runs `packages/conformance/config/suite.json`, the cases every reader of
 * the osdlc config must agree on. `conformance.ts` holds the runner, which
 * also writes the suite's expected values. `readSuite` fails on a section,
 * case field or error field the runner does not know, and every case either
 * runs here or is skipped for a reason the suite gives.
 */
import { describe, expect, test } from 'vitest'

import { SECTION_NAMES, readSuite, run } from './conformance.ts'
import type { Case } from './conformance.ts'

const suite = readSuite()

/** Whether a case runs on this host. */
function runsHere(c: Case): boolean {
  if (c.skip?.['ts'] !== undefined) return false
  if (c.platforms === undefined) return true
  return c.platforms.includes(process.platform === 'win32' ? 'windows' : 'unix')
}

describe('conformance suite', () => {
  test('is the config suite, with every section this package runs', () => {
    expect(suite.family).toBe('config')
    expect(Object.keys(suite.sections).sort()).toEqual([...SECTION_NAMES].sort())
  })

  for (const [name, section] of Object.entries(suite.sections)) {
    describe(name, () => {
      for (const c of section.cases) {
        test.skipIf(!runsHere(c))(c.name, () => {
          if ((c.expect === undefined) === (c.error === undefined)) {
            throw new Error('give exactly one of expect and error')
          }
          const got = run(name, c.input)
          if (c.error === undefined) {
            expect(got).toEqual({ expect: c.expect })
            return
          }
          expect('error' in got).toBe(true)
          expect('error' in got ? got.error.kind : undefined).toBe(c.error.kind)
        })
      }
    })
  }
})
