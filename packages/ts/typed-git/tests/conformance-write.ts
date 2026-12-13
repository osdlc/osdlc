/**
 * Writes the typed-git conformance suite.
 *
 *   pnpm --filter @osdlc/typed-git conformance:write
 *
 * The inputs are written by hand in `conformance-cases.ts`. This runs each
 * through `conformance.ts`, the runner `conformance.test.ts` checks with,
 * and writes one file per section to `packages/conformance/typed-git/`,
 * with the expected values this package, the family's reference, gives,
 * stamped with its version. Running it twice writes the same bytes. A
 * section file with no inputs here is removed.
 */
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SECTIONS } from './conformance-cases.ts'
import { SECTION_NAMES, SUITE_DIR, run, type Case, type Suite } from './conformance.ts'

const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as {
  version: string
}

const missing = SECTION_NAMES.filter((s) => SECTIONS[s] === undefined)
const extra = Object.keys(SECTIONS).filter((s) => !SECTION_NAMES.includes(s))
if (missing.length > 0 || extra.length > 0) {
  throw new Error(
    `sections without inputs: ${missing.join(', ')}; inputs without a runner: ${extra.join(', ')}`,
  )
}

for (const file of readdirSync(SUITE_DIR).filter((n) => n.endsWith('.json'))) {
  if (SECTIONS[file.slice(0, -'.json'.length)] === undefined) rmSync(join(SUITE_DIR, file))
}

for (const name of SECTION_NAMES) {
  const section = SECTIONS[name]!
  const seen = new Set<string>()
  const cases = section.cases.map((c): Case => {
    if (seen.has(c.name)) throw new Error(`${name}: two cases are named ${c.name}`)
    seen.add(c.name)
    return {
      name: c.name,
      input: c.input,
      expect: run(name, c.input),
      ...(c.platforms === undefined ? {} : { platforms: c.platforms }),
      ...(c.skip === undefined ? {} : { skip: c.skip }),
    }
  })
  const suite: Suite = {
    family: 'typed-git',
    reference: 'ts',
    referenceVersion: pkg.version,
    sections: { [name]: { description: section.description, cases } },
  }
  writeFileSync(join(SUITE_DIR, `${name}.json`), `${JSON.stringify(suite, null, 2)}\n`)
}
