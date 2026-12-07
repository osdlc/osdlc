/**
 * Runs `packages/conformance/agent-observe/suite.json`, the cases this package
 * and the Rust `agent-observe` crate must agree on. The runner is `run` in
 * `conformance.ts`.
 */
import { describe, expect, test } from 'vitest'

import { CASE_KEYS, INPUT_KEYS, checkInput, readSuite, run } from './conformance.ts'

const suite = readSuite()
const sections = suite.sections
const platform = process.platform === 'win32' ? 'windows' : 'unix'

describe('conformance suite', () => {
  test('is the agent-observe suite, with this package as its reference', () => {
    expect([suite.family, suite.reference]).toEqual(['agent-observe', 'ts'])
  })

  test('has exactly the sections this implementation runs', () => {
    expect(Object.keys(sections).sort()).toEqual(Object.keys(INPUT_KEYS).sort())
  })

  test('every case has a shape this implementation knows', () => {
    for (const [name, section] of Object.entries(sections)) {
      expect(section.cases.length, name).toBeGreaterThan(0)
      for (const c of section.cases) {
        expect(
          Object.keys(c).filter((k) => !CASE_KEYS.includes(k)),
          c.name,
        ).toEqual([])
        expect('expect' in c !== 'error' in c, `${c.name}: expect or error`).toBe(true)
        checkInput(name, c.input)
      }
    }
  })

  for (const [name, section] of Object.entries(sections)) {
    describe(name, () => {
      for (const c of section.cases) {
        const runs = c.platforms === undefined || c.platforms.includes(platform)
        test.runIf(runs && c.skip?.['ts'] === undefined)(c.name, async () => {
          const want = c.error === undefined ? { expect: c.expect } : { error: c.error }
          expect(await run(name, c.input)).toEqual(want)
        })
      }
    })
  }
})
