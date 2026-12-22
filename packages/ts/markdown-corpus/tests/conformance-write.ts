/**
 * Writes the expected values of the markdown-corpus conformance suite.
 *
 *   pnpm --filter @osdlc/markdown-corpus conformance:write
 *
 * Inputs are written by hand in `packages/conformance/markdown-corpus/suite.json`.
 * This rewrites every case's `expect` from what this package, the family's
 * reference, gives, and stamps `referenceVersion`. A case that the Rust crate
 * answers differently carries a `skip` for `rust`, with the reason.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SUITE_PATH, readSuite, run } from './conformance.ts'
import type { Case } from './conformance.ts'

const suite = readSuite()
const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as {
  version: string
}
suite.referenceVersion = pkg.version

for (const [name, section] of Object.entries(suite.sections)) {
  const cases: Case[] = []
  for (const c of section.cases) {
    cases.push({
      name: c.name,
      input: c.input,
      expect: await run(name, c.input),
      ...(c.skip === undefined ? {} : { skip: c.skip }),
    })
  }
  section.cases = cases
}
writeFileSync(SUITE_PATH, `${JSON.stringify(suite, null, 2)}\n`)
