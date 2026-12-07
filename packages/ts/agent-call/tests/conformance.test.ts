import { describe, expect, test } from 'vitest'

import { CASE_KEYS, SECTION_NAMES, readSections, run } from './conformance.ts'

/**
 * Runs the agent-call conformance suite, `packages/conformance/agent-call/`
 * (`plan.json`, `parse_result.json` and so on), the cases this package and the
 * Rust `osdlc-agent-call` crate must agree on. `conformance.ts` holds the
 * runner, which also writes the suite's expected values. The suite is split
 * into one file per section, and its sections must be exactly the ones this
 * package runs.
 */

const files = readSections()

describe('conformance suite', () => {
  test('has exactly the sections this implementation runs, one per file', () => {
    expect([...files.keys()].sort()).toEqual([...SECTION_NAMES].sort())
    for (const { name, suite } of files.values()) {
      expect(Object.keys(suite.sections), name).toEqual([name])
    }
  })

  test('is the agent-call suite, with this package as its reference', () => {
    for (const { name, suite } of files.values()) {
      expect([suite.family, suite.reference], name).toEqual(['agent-call', 'ts'])
    }
  })

  test('every case has a shape this implementation knows', () => {
    for (const { suite } of files.values()) {
      for (const section of Object.values(suite.sections)) {
        for (const c of section.cases) {
          expect(
            Object.keys(c).filter((k) => !CASE_KEYS.includes(k)),
            c.name,
          ).toEqual([])
          expect('expect' in c !== 'error' in c, `${c.name}: an expect or an error`).toBe(true)
        }
      }
    }
  })

  for (const { name, suite } of files.values()) {
    describe(name, () => {
      for (const c of suite.sections[name]?.cases ?? []) {
        const skipped =
          c.skip?.['ts'] !== undefined ||
          (c.platforms !== undefined &&
            !c.platforms.includes(process.platform === 'win32' ? 'windows' : 'unix'))
        test.skipIf(skipped)(c.name, async () => {
          const outcome = await run(name, c.input)
          if (c.error !== undefined) expect(outcome).toEqual({ error: c.error })
          else expect(outcome).toEqual({ expect: c.expect })
        })
      }
    })
  }
})
