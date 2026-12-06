/**
 * Writes the expected values of the harness-knowledge conformance suite.
 *
 *   pnpm --filter @osdlc/harness-knowledge conformance:write
 *
 * Inputs are written by hand in `packages/conformance/harness-knowledge/suite.json`.
 * This rewrites every case's `expect` or `error` from what this package, the
 * family's reference, gives, and stamps `referenceVersion`. Build first: the
 * lookups read the compiled `data/harness-knowledge.json`.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SUITE_PATH, outcome, readSuite } from './conformance.ts'

const suite = readSuite()
const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as {
  version: string
}
suite.referenceVersion = pkg.version
for (const [name, section] of Object.entries(suite.sections)) {
  section.cases = section.cases.map((c) => ({
    name: c.name,
    input: c.input,
    ...outcome(name, c.input),
  }))
}
writeFileSync(SUITE_PATH, `${JSON.stringify(suite, null, 2)}\n`)
