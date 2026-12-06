/**
 * Writes the expected values of the agent-install conformance suite.
 *
 *   pnpm --filter @osdlc/agent-install conformance:write
 *
 * Inputs are written by hand in `packages/conformance/agent-install/suite.json`.
 * This rewrites every case's `expect` or `error` from what this package, the
 * family's reference, gives, and stamps `referenceVersion`.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type Case, SUITE_PATH, readSuite, run } from './conformance.ts'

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
      ...(await run(name, c.input)),
      ...(c.platforms === undefined ? {} : { platforms: c.platforms }),
      ...(c.skip === undefined ? {} : { skip: c.skip }),
    })
  }
  section.cases = cases
}
writeFileSync(SUITE_PATH, `${JSON.stringify(suite, null, 2)}\n`)
