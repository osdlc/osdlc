// The registry is derived from the system pack. This pins what it derives against
// registry.snapshot.json: every concern, layer, kind, relation, aspect category and evidence
// kind, field by field, plus each kind's `props` and `in_repo`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as R from '../src/registry.ts'

const before = JSON.parse(readFileSync(join(import.meta.dirname, 'registry.snapshot.json'), 'utf8'))

describe('the registry, derived from the system pack', () => {
  it.each(['CONCERNS', 'LAYERS', 'ASPECT_CATEGORIES', 'EVIDENCE'])(
    '%s equals the snapshot',
    (name) => {
      expect(R[name as keyof typeof R]).toEqual(before[name])
    },
  )

  it('RELATIONS equals the snapshot, with in_repo', () => {
    expect(R.RELATIONS.filter((r) => r.id !== 'in_repo')).toEqual(before.RELATIONS)
    expect(R.RELATIONS.find((r) => r.id === 'in_repo')).toMatchObject({
      inverse: 'repo_of',
      from: ['package', 'module', 'task', 'capability'],
      to: ['repo'],
    })
  })

  it('KINDS equals the snapshot, with the props the pack declares', () => {
    const kinds = R.KINDS.map((k) => ({ ...k, props: undefined }))
    expect(kinds).toEqual(before.KINDS)
    expect(R.KINDS.filter((k) => k.props).map((k) => k.id)).toEqual([
      'capability',
      'module',
      'repo',
      'package',
      'library',
      'tool',
      'task',
    ])
  })
})

describe('materializationOf', () => {
  const base = { layer: 'x', label: 'X', summary: 's', aligns: [] }
  it('uses the kind own value first', () => {
    expect(
      R.materializationOf({ ...base, id: 'a', origin: 'authored', materialize: 'on_demand' }),
    ).toBe('on_demand')
  })
  it('defaults an authored kind to persisted', () => {
    expect(R.materializationOf({ ...base, id: 'a', origin: 'authored' })).toBe('persisted')
  })
  it('defaults any other kind to snapshot', () => {
    expect(R.materializationOf({ ...base, id: 'a', origin: 'observed' })).toBe('snapshot')
    expect(R.materializationOf({ ...base, id: 'a', origin: 'either' })).toBe('snapshot')
  })
})
