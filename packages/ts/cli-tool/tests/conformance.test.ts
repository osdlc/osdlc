/**
 * Runs `packages/conformance/cli-tool/suite.json`, the cases this package and
 * the Rust `osdlc-cli-tool` crate must agree on. The runner is `run` in
 * `conformance.ts`. The suite's sections must be exactly the ones this package
 * runs, and a case key or input key it does not know fails it.
 */
import { describe, expect, test } from 'vitest'

import { CASE_KEYS, INPUT_KEYS, checkInput, readSuite, run } from './conformance.ts'

const suite = readSuite()
const sections = suite.sections

describe('conformance suite', () => {
  test('is the cli-tool suite, with this package as its reference', () => {
    expect([suite.family, suite.reference]).toEqual(['cli-tool', 'ts'])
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
        expect(c.expect, c.name).toBeDefined()
        // The reference writes every `expect`, so it skips nothing.
        expect(c.skip?.['ts'], c.name).toBeUndefined()
        for (const reason of Object.values(c.skip ?? {})) expect(reason, c.name).not.toBe('')
        checkInput(name, c.input)
      }
    }
  })

  for (const [name, section] of Object.entries(sections)) {
    describe(name, () => {
      for (const c of section.cases) {
        test(c.name, () => {
          expect(run(name, c.input)).toEqual(c.expect)
        })
      }
    })
  }
})
