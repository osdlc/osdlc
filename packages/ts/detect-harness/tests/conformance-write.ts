/**
 * Writes the expected values of the detect-harness conformance suite.
 *
 *   pnpm --filter @osdlc/detect-harness conformance:write
 *
 * Inputs are written by hand in `packages/conformance/detect-harness/suite.json`.
 * This rewrites every case's `expect` or `error` from what this package, the
 * family's reference, gives, and stamps `referenceVersion`. Build the
 * workspace dependencies first (`pnpm --filter @osdlc/detect-harness... build`):
 * they resolve to their `dist/`.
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
  const cases = []
  for (const c of section.cases) {
    cases.push({
      name: c.name,
      input: c.input,
      ...(c.platforms !== undefined ? { platforms: c.platforms } : {}),
      ...(c.skip !== undefined ? { skip: c.skip } : {}),
      ...(await outcome(name, c.input)),
    })
  }
  section.cases = cases
}
writeFileSync(SUITE_PATH, `${JSON.stringify(suite, null, 2)}\n`)
