// The committed generated/ is what pack.yaml builds, every kind's JSON Schema compiles
// under an independent validator, and the bound validator reads a document.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '@osdlc/pack-schema'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { Principle } from '../src/types.ts'
import { validate } from '../src/validate.ts'

const DIR = join(import.meta.dirname, '..', 'src')

describe('@osdlc/pack-intent', () => {
  it('has an up-to-date generated/', () => {
    const r = build(DIR, { check: true })
    expect(r.errors).toEqual([])
    expect(r.files.filter((f) => f.status !== 'unchanged')).toEqual([])
  })

  it.each(readdirSync(join(DIR, 'generated', 'schema')))('compiles %s under ajv', (file) => {
    const ajv = new Ajv2020({ strict: true, strictRequired: false })
    addFormats.default(ajv)
    expect(() =>
      ajv.compile(JSON.parse(readFileSync(join(DIR, 'generated', 'schema', file), 'utf8'))),
    ).not.toThrow()
  })

  it('validates a principle and fills its defaults', () => {
    const r = validate('principle', {
      type: 'principle',
      id: 'P-0001',
      title: 'Prefer deterministic over LLM',
      created: '2026-05-01',
    })
    expect(r.issues).toEqual([])
    if (!r.ok) return
    expectTypeOf(r.value).toEqualTypeOf<Principle>()
    expect(r.value).toMatchObject({ state: 'open/draft', tags: ['principle/project'], related: [] })
  })

  it('reads refs as wikilinks with the target kind’s id', () => {
    const base = { type: 'driver', id: 'DR-0001', title: 'Slow CI', created: '2026-05-01' }
    expect(
      validate('driver', { ...base, kind: 'pain-point', product: '[[PR-0001-widget]]' }).ok,
    ).toBe(true)
    expect(
      validate('driver', { ...base, kind: 'pain-point', product: '[[P-0001]]' }).issues,
    ).toEqual([expect.objectContaining({ path: '/product', rule: 'ref' })])
  })
})
