import { describe, expect, test } from 'vitest'

import { CASE_KEYS, SECTION_NAMES, readSections, run } from './conformance.ts'

/**
 * Runs the typed-git conformance suite, `packages/conformance/typed-git/`
 * (`verb_refs.json`, `url_parse_remote_url.json` and so on), the cases this
 * package and the Rust `typed-git` crate must agree on. `conformance.ts`
 * holds the runner, which also gives the expected values
 * `conformance-write.ts` writes. The suite is split into one file per
 * section, and its sections must be exactly the ones this package runs.
 */

const files = readSections()
const HOST = process.platform === 'win32' ? 'windows' : 'unix'

describe('conformance suite', () => {
  test('has exactly the sections this implementation runs, one per file', () => {
    expect([...files.keys()].sort()).toEqual([...SECTION_NAMES].sort())
    for (const { name, suite } of files.values()) {
      expect(Object.keys(suite.sections), name).toEqual([name])
    }
  })

  test('is the typed-git suite, with this package as its reference', () => {
    for (const { name, suite } of files.values()) {
      expect([suite.family, suite.reference], name).toEqual(['typed-git', 'ts'])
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
          // A failure is part of the expected value (`fails`), beside the calls made before it.
          expect('expect' in c && !('error' in c), `${c.name}: an expect and no error`).toBe(true)
        }
      }
    }
  })

  for (const { name, suite } of files.values()) {
    describe(name, () => {
      for (const c of suite.sections[name]?.cases ?? []) {
        const here = c.platforms === undefined || c.platforms.includes(HOST)
        const skip = c.skip?.['ts']
        test.skipIf(!here)(c.name, () => {
          if (skip === undefined) {
            expect(run(name, c.input)).toEqual(c.expect)
            return
          }
          // A skipped case still runs: once it passes, the skip goes with the fix.
          expect(skip.trim(), `${c.name}: a skip needs a reason`).not.toBe('')
          expect(run(name, c.input), `${c.name}: skipped for ts but passes`).not.toEqual(c.expect)
        })
      }
    })
  }
})
