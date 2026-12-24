import { describe, expect, test } from 'vitest'

import { INPUT_KEYS, checkCase, readSuite, run } from './conformance.ts'
import type { Case } from './conformance.ts'

/**
 * Runs `packages/conformance/typed-gh/suite.json`, the cases this package
 * and the Rust `typed-gh` crate must agree on. `conformance.ts` holds the
 * runner, which the generator also uses to write the suite's expected values.
 * The suite's sections must be exactly the ones this package runs, and every
 * case's shape and input are checked on every host, before `platforms`
 * filters the cases, as the Rust runner does. A case skips only for `rust`.
 */

const suite = readSuite()
const sections = suite.sections

const HOST = process.platform === 'win32' ? 'windows' : 'unix'

/** Whether the case names this host, or names no platform. */
function onThisPlatform(c: Case): boolean {
  return c.platforms === undefined || c.platforms.includes(HOST)
}

describe('conformance suite', () => {
  test('is the typed-gh suite, with this package as its reference', () => {
    expect([suite.family, suite.reference]).toEqual(['typed-gh', 'ts'])
  })

  test('has exactly the sections this implementation runs', () => {
    expect(Object.keys(sections).sort()).toEqual(Object.keys(INPUT_KEYS).sort())
  })

  test('every case has a shape this implementation knows', () => {
    for (const [name, section] of Object.entries(sections)) {
      for (const c of section.cases) {
        checkCase(name, c)
        const outcomes = ['expect', 'error'].filter((k) => k in c)
        expect(outcomes, `${c.name}: exactly one of expect and error`).toHaveLength(1)
      }
    }
  })

  for (const [name, section] of Object.entries(sections)) {
    describe(name, () => {
      for (const c of section.cases) {
        test.skipIf(!onThisPlatform(c))(c.name, () => {
          expect(run(name, c.input)).toEqual(
            c.error === undefined ? { expect: c.expect } : { error: { kind: c.error.kind } },
          )
        })
      }
    })
  }
})
