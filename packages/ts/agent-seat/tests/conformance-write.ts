/**
 * Writes the expected values of the agent-seat conformance suite.
 *
 *   pnpm --filter @osdlc/agent-seat conformance:write
 *
 * Inputs live in `packages/conformance/agent-seat/`, one file per section.
 * This rewrites every case's `expect` or `error` from what this package, the
 * family's reference, gives, and stamps `referenceVersion`. Running it twice
 * writes the same bytes. It runs the sources, so the workspace packages this
 * one imports must be built (`pnpm --filter @osdlc/agent-seat... build`).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SECTION_NAMES, readSections, run } from './conformance.ts'
import type { Case } from './conformance.ts'

const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as {
  version: string
}

const files = readSections()
const stray = [...files.keys()].filter((name) => !SECTION_NAMES.includes(name))
if (stray.length > 0) throw new Error(`no runner for the section files ${stray.join(', ')}`)
const missing = SECTION_NAMES.filter((name) => !files.has(name))
if (missing.length > 0) throw new Error(`no section file for ${missing.join(', ')}`)

for (const { name, path, suite } of files.values()) {
  suite.referenceVersion = pkg.version
  const section = suite.sections[name]
  if (section === undefined || Object.keys(suite.sections).length !== 1) {
    throw new Error(`${name}.json holds exactly one section, named ${name}`)
  }
  const cases: Case[] = []
  for (const c of section.cases) {
    const outcome = run(name, c.input)
    cases.push({
      name: c.name,
      input: c.input,
      ...outcome,
      ...(c.platforms === undefined ? {} : { platforms: c.platforms }),
      ...(c.skip === undefined ? {} : { skip: c.skip }),
    })
  }
  section.cases = cases
  writeFileSync(path, `${JSON.stringify(suite, null, 2)}\n`)
}
