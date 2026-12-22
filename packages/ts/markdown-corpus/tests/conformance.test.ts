import { describe, expect, test } from 'vitest'

import { CASE_KEYS, INPUT_KEYS, SECTIONS, checkInput, readSuite, run } from './conformance.ts'

/**
 * Runs `packages/conformance/markdown-corpus/suite.json`, the cases this
 * package and the Rust `markdown-corpus` crate share. This package is the
 * family's reference: its generator writes every `expect`. A case with a
 * `skip.ts` is not run here; one with a `skip.rust` records a known difference
 * the crate has, and is not run there.
 */
const suite = readSuite()

describe('conformance suite', () => {
  test('is the markdown-corpus suite, with this package as its reference', () => {
    expect([suite.family, suite.reference]).toEqual(['markdown-corpus', 'ts'])
    expect(Object.keys(suite.sections).sort()).toEqual([...SECTIONS].sort())
  })

  test('uses only the case and input keys the runner knows', () => {
    expect(CASE_KEYS.length).toBeGreaterThan(0)
    expect(INPUT_KEYS.length).toBeGreaterThan(0)
    const problems = Object.values(suite.sections).flatMap((s) =>
      s.cases.flatMap((c) => checkInput(c.name, c as unknown as Record<string, unknown>)),
    )
    expect(problems).toEqual([])
  })

  for (const [section, body] of Object.entries(suite.sections)) {
    describe(section, () => {
      for (const c of body.cases) {
        const skipped = c.skip?.['ts'] !== undefined
        test.skipIf(skipped)(c.name, async () => {
          expect(await run(section, c.input)).toEqual(c.expect)
        })
      }
    })
  }
})
