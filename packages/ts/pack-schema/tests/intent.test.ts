// The intent fixture is a principle and a standard. Its emitted JSON Schema, read by an
// independent validator, must accept the sample notes' frontmatter (fixtures/intent/samples/)
// and reject what the kinds forbid. The bound validator must agree.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { emitJsonSchema } from '../src/index.ts'
import { ir, validate } from './fixtures/intent/generated/index.ts'
import { ajv, FIXTURES } from './helpers.ts'

const SAMPLES = join(FIXTURES, 'intent', 'samples')
const samples = readdirSync(SAMPLES)
  .sort()
  .map((f): [string, Record<string, unknown>] => [f, parse(readFileSync(join(SAMPLES, f), 'utf8'))])
const of = (prefix: string) => samples.filter(([f]) => f.startsWith(prefix))

/** A valid value of each kind to break, named so the cases do not depend on sort order. */
const base = {
  principle: samples.find(([f]) => f.startsWith('P-0001'))![1],
  standard: samples.find(([f]) => f.startsWith('S-0001'))![1],
}

const bad: [string, 'principle' | 'standard', Record<string, unknown>][] = [
  ['two category tags', 'principle', { tags: ['principle/product', 'principle/technical'] }],
  ['a related decision', 'principle', { related: ['[[D-0001-sample-layout]]'] }],
  ['a bad id', 'principle', { id: 'P-1' }],
  ['an unknown key', 'principle', { colour: 'red' }],
  ['a lifecycle value in status', 'principle', { status: 'open/draft' }],
  ['superseded without a successor', 'standard', { state: 'closed/superseded' }],
  ['a floor without block', 'standard', { severity_floor: 'drift' }],
  ['no paths', 'standard', { applies_to: { paths: [] } }],
  ['an unknown state', 'standard', { state: 'open/active-ish' }],
]

describe('the intent fixture against sample frontmatter', () => {
  for (const [prefix, kind] of [
    ['P-', 'principle'],
    ['S-', 'standard'],
  ] as const) {
    const check = ajv().compile(emitJsonSchema(ir, kind))

    it.each(of(prefix))(`accepts ${kind} %s`, (_, fm) => {
      expect(check(fm), JSON.stringify(check.errors)).toBe(true)
      expect(validate(kind, fm).issues).toEqual([])
    })

    it.each(bad.filter((b) => b[1] === kind))(`rejects ${kind} with %s`, (_, __, change) => {
      const fm = { ...base[kind], ...change }
      expect(check(fm)).toBe(false)
      expect(validate(kind, fm).ok).toBe(false)
    })
  }
})
