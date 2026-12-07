/**
 * Writes the expected values of the agent-observe conformance suite.
 *
 *   pnpm --filter @osdlc/observe conformance:write
 *
 * Inputs are written by hand in `packages/conformance/agent-observe/suite.json`.
 * This rewrites every case's `expect` or `error` from what this package, the
 * family's reference, gives, and stamps `referenceVersion`.
 *
 * A redactor case that sets no `lint` runs with this package's secret rule
 * set (secretlint). It is also run with an empty rule set, and the two must
 * agree unless the case skips the implementations that have no rule set yet,
 * so a case that a rule set decides is never shared by accident. A skip that
 * the two runs do not need is an error too.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { isDeepStrictEqual } from 'node:util'

import { type Case, RULE_SET_SECTIONS, SUITE_PATH, readSuite, run } from './conformance.ts'

const suite = readSuite()
const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as {
  version: string
}
suite.referenceVersion = pkg.version
const problems: string[] = []
for (const [name, section] of Object.entries(suite.sections)) {
  const cases: Case[] = []
  for (const c of section.cases) {
    const outcome = await run(name, c.input)
    if (RULE_SET_SECTIONS.has(name) && !('lint' in c.input)) {
      const without = await run(name, c.input, { noRuleSet: true })
      const decided = !isDeepStrictEqual(outcome, without)
      if (decided && c.skip?.['rust'] === undefined) {
        problems.push(`${name}/${c.name}: the rule set decides this case; skip it for rust`)
      }
      if (!decided && c.skip?.['rust'] !== undefined) {
        problems.push(`${name}/${c.name}: the rule set does not decide this case; drop its skip`)
      }
    }
    cases.push({
      name: c.name,
      input: c.input,
      ...outcome,
      ...(c.platforms === undefined ? {} : { platforms: c.platforms }),
      ...(c.skip === undefined ? {} : { skip: c.skip }),
    })
  }
  section.cases = cases
}
if (problems.length > 0) throw new Error(problems.join('\n'))
writeFileSync(SUITE_PATH, `${JSON.stringify(suite, null, 2)}\n`)
