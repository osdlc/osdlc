/**
 * Runs `packages/conformance/detect-harness/suite.json`, the cases this
 * package and the Rust `detect-harness` crate must agree on. The runner is
 * `outcome` in `conformance.ts`.
 */
import { describe, expect, test } from 'vitest'

import { CASE_KEYS, INPUT_KEYS, checkInput, outcome, readSuite } from './conformance.ts'

const suite = readSuite()
const sections = suite.sections

describe('conformance suite', () => {
  test('is the detect-harness suite, with this package as its reference', () => {
    expect([suite.family, suite.reference]).toEqual(['detect-harness', 'ts'])
  })

  test('has exactly the sections this implementation runs', () => {
    expect(Object.keys(sections).sort()).toEqual(Object.keys(INPUT_KEYS).sort())
  })

  test('every case has a shape this implementation knows', () => {
    for (const [name, section] of Object.entries(sections)) {
      for (const c of section.cases) {
        expect(
          Object.keys(c).filter((k) => !CASE_KEYS.includes(k)),
          c.name,
        ).toEqual([])
        checkInput(name, c.input)
      }
    }
  })

  for (const [name, section] of Object.entries(sections)) {
    describe(name, () => {
      for (const c of section.cases) {
        const runs =
          c.skip?.['ts'] === undefined &&
          (c.platforms === undefined ||
            c.platforms.includes(process.platform === 'win32' ? 'windows' : 'unix'))
        test.runIf(runs)(c.name, async () => {
          const { expect: want, error } = c
          expect(await outcome(name, c.input)).toEqual(
            error === undefined ? { expect: want } : { error },
          )
        })
      }
    })
  }
})
