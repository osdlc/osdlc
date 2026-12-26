import { describe, expect, test } from 'vitest'

import {
  CASE_KEYS,
  INPUT_KEYS,
  SECTION_FILES,
  readSuiteFiles,
  run,
  unknownInputKeys,
} from './conformance.ts'
import type { SectionName, SuiteCase } from './conformance.ts'
import { BLOCK_SECTIONS, specExamples } from './spec.ts'

/**
 * Runs `packages/conformance/markdown-blocks/`, the cases this package and the
 * Rust `markdown-blocks` crate must agree on. `conformance.ts` holds the
 * runner, which also writes the suite's expected values. The suite's files
 * and sections must be exactly the ones this package runs, and every case's
 * shape and input are checked before `platforms` and `skip` filter the cases,
 * as the Rust runner does.
 */

const files = readSuiteFiles()
const HOST = process.platform === 'win32' ? 'windows' : 'unix'

function runsHere(c: SuiteCase): boolean {
  if (c.skip?.['ts'] !== undefined) return false
  return c.platforms === undefined || c.platforms.includes(HOST)
}

test('the suite has exactly the section files this implementation runs', () => {
  expect([...files.keys()].sort()).toEqual(Object.values(SECTION_FILES).sort())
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
      }
      expect(INPUT_KEYS[section]).toContain('source')
    })

    for (const c of cases.filter(runsHere)) {
      test(c.name, () => {
        expect(run(section, c.input).expect).toEqual(c.expect)
      })
    }
  })
}
