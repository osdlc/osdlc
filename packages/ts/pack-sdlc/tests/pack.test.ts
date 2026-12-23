// The committed generated/ is what pack.yaml builds, every kind's JSON Schema compiles
// under an independent validator, and the bound validator reads a document, with intent's
// kinds reachable as ref targets.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '@osdlc/pack-schema'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { WorkItem } from '../src/types.ts'
import { validate } from '../src/validate.ts'

const DIR = join(import.meta.dirname, '..', 'src')

describe('@osdlc/pack-sdlc', () => {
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

  it('validates a work item, whose documents say type: task', () => {
    const r = validate('work_item', { type: 'task', id: 'T-0001', title: 'Ship it' })
    expect(r.issues).toEqual([])
    if (!r.ok) return
    expectTypeOf(r.value).toEqualTypeOf<WorkItem>()
    expect(r.value).toMatchObject({
      state: 'planning/draft',
      impact: 'medium',
      complexity: 'medium',
    })
  })

  it('narrows a promoted backlog item’s result to a link of the promoted kind', () => {
    const item = { type: 'backlog', id: 'B-0001', state: 'promoted/decision' }
    expect(validate('backlog', { ...item, result: '[[D-0001-structure]]' }).ok).toBe(true)
    expect(validate('backlog', { ...item, result: '[[T-0001]]' }).issues).toEqual([
      expect.objectContaining({ path: '/result', rule: 'matchesWhen' }),
    ])
  })
})
