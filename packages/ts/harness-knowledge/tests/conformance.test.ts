/**
 * Runs `packages/conformance/harness-knowledge/suite.json`, the cases this
 * package and the Rust `harness-knowledge` crate must agree on. The runner is
 * `outcome` in `conformance.ts`.
 */
import { describe, expect, test } from 'vitest'

import { CASE_KEYS, INPUT_KEYS, checkInput, outcome, readSuite } from './conformance.ts'

const suite = readSuite()
const sections = suite.sections

describe('conformance suite', () => {
  test('is the harness-knowledge suite, with this package as its reference', () => {
    expect([suite.family, suite.reference]).toEqual(['harness-knowledge', 'ts'])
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

  test('refuses a case whose input lacks a key or has an unknown one', () => {
    expect(() => checkInput('fact', { harness: 'codex' })).toThrow('missing input keys subject')
    expect(() => checkInput('harness_ids', { name: 'pi', nmae: 'pi' })).toThrow(
      'unknown input keys',
    )
    expect(() => checkInput('fact', { harness: 'codex', subject: 'cli/binary' })).not.toThrow()
  })

  for (const [name, section] of Object.entries(sections)) {
    describe(name, () => {
      for (const c of section.cases) {
        test(c.name, () => {
          const { expect: want, error } = c
          expect(outcome(name, c.input)).toEqual(error === undefined ? { expect: want } : { error })
        })
      }
    })
  }
})
