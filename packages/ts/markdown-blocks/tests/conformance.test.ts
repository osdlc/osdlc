import { describe, expect, test } from 'vitest'

import { CASE_KEYS, SECTION_FILES, readSuiteFiles, run, unknownInputKeys } from './conformance.ts'
import type { SectionName, SuiteCase } from './conformance.ts'
import { BLOCK_SECTIONS, specExamples } from './spec.ts'

/**
 * Runs `packages/conformance/markdown-blocks/`, the cases this package and the
 * Rust `markdown-blocks` crate must agree on. `conformance.ts` holds the
 * runner, which also writes the suite's expected values. The suite's files
 * and sections must be exactly the ones this package runs, and every case's
 * shape and input are checked before `platforms` filters the cases, as the
 * Rust runner does. A case this language skips still runs, and fails when it
 * passes, so the skip goes with the fix.
 */

const files = readSuiteFiles()
const HOST = process.platform === 'win32' ? 'windows' : 'unix'

function runsHere(c: SuiteCase): boolean {
  return c.platforms === undefined || c.platforms.includes(HOST)
}

test('the suite has exactly the section files this implementation runs', () => {
  expect([...files.keys()].sort()).toEqual(Object.values(SECTION_FILES).sort())
})

test('every block section of the spec has examples', () => {
  const sections = new Set(specExamples().map((e) => e.section))
  expect(BLOCK_SECTIONS.filter((s) => !sections.has(s))).toEqual([])
})

test('the commonmark section holds the block examples of the vendored spec, as the generator writes them', () => {
  const cases = files.get(SECTION_FILES.commonmark)!.sections['commonmark']!.cases
  const examples = specExamples().filter((e) => BLOCK_SECTIONS.includes(e.section))
  expect(cases.map((c) => [c.name, c.input])).toEqual(
    examples.map((e) => [
      `example ${e.number} (${e.section})`,
      { source: e.markdown, tables: false, frontmatter: false },
    ]),
  )
})

for (const [section, file] of Object.entries(SECTION_FILES) as [SectionName, string][]) {
  const suite = files.get(file)!
  describe(file, () => {
    test('is a markdown-blocks section file, with this package as the reference', () => {
      expect([suite.family, suite.reference]).toEqual(['markdown-blocks', 'ts'])
      expect(Object.keys(suite.sections)).toEqual([section])
    })

    const cases = suite.sections[section]!.cases
    test('every case has a shape and input this implementation knows', () => {
      expect(cases.length).toBeGreaterThan(0)
      for (const c of cases) {
        expect(
          Object.keys(c).filter((k) => !CASE_KEYS.includes(k)),
          c.name,
        ).toEqual([])
        expect('expect' in c, c.name).toBe(true)
        expect(unknownInputKeys(section, c.input), c.name).toEqual([])
        expect(typeof c.input['source'], c.name).toBe('string')
        // A skip names a language and says why.
        for (const [language, reason] of Object.entries(c.skip ?? {})) {
          expect(['ts', 'rust'], c.name).toContain(language)
          expect(typeof reason === 'string' && reason.trim() !== '', c.name).toBe(true)
        }
      }
    })

    for (const c of cases.filter(runsHere)) {
      const skipped = c.skip?.['ts']
      test(skipped === undefined ? c.name : `${c.name} (skipped: ${skipped})`, () => {
        if (skipped === undefined) {
          expect(run(section, c.input).expect).toEqual(c.expect)
          return
        }
        // A skipped case fails by a wrong value or by throwing. One that
        // passes has its fix: remove the skip.
        let got: unknown
        try {
          got = run(section, c.input).expect
        } catch {
          return
        }
        expect(got, 'the skipped case passes; remove its skip').not.toEqual(c.expect)
      })
    }
  })
}
