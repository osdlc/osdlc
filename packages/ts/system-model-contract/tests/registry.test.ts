// The registry is derived from the system pack. This pins what it derives against
// registry.snapshot.json: every concern, layer, kind, relation, aspect category and evidence
// kind, field by field, a kind's `props` included.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import pack from '@osdlc/pack-system/pack.json' with { type: 'json' }
import * as R from '../src/registry.ts'

const before = JSON.parse(readFileSync(join(import.meta.dirname, 'registry.snapshot.json'), 'utf8'))

describe('the registry, derived from the system pack', () => {
  it.each(['CONCERNS', 'LAYERS', 'ASPECT_CATEGORIES', 'EVIDENCE'])(
    '%s equals the snapshot',
    (name) => {
      expect(R[name as keyof typeof R]).toEqual(before[name])
    },
  )

  it('RELATIONS equals the snapshot', () => {
    expect(R.RELATIONS).toEqual(before.RELATIONS)
  })

  it('KINDS equals the snapshot, each with the props the pack declares', () => {
    expect(R.KINDS).toEqual(before.KINDS)
  })
})

describe('the identity schemes', () => {
  const scheme = (layer: string) => R.IDS.find((s) => s.layer === layer)!

  it('name a layer, or `authored`', () => {
    const layers = R.LAYERS.map((l) => l.id)
    expect(R.IDS.map((s) => s.layer).filter((l) => !layers.includes(l))).toEqual(['authored'])
  })

  it('keep a package name as the manifest gives it, not percent-encoded', () => {
    expect(scheme('package').example).toBe('pkg:npm/@osdlc/system-model')
    expect(scheme('code').example.startsWith(`${scheme('package').example} `)).toBe(true)
  })

  it('give examples the pack accepts as ids', () => {
    const { capability, package: pkg } = pack.kinds
    // The pattern admits a percent-encoded name too; the test above rules that out.
    expect(scheme('package').example).toMatch(new RegExp(pkg.props.id.pattern))
    expect(scheme('authored').example).toMatch(new RegExp(capability.props.id.pattern))
  })
})

it('every alignment and identity scheme names a standard in STANDARDS', () => {
  const known = new Set(R.STANDARDS.map((s) => s.id))
  const aligned = [...R.KINDS, ...R.RELATIONS, ...R.ASPECT_CATEGORIES].flatMap((x) => x.aligns)
  const named = [...aligned.map((a) => a.std), ...R.IDS.flatMap((s) => s.std ?? [])]
  expect(named.filter((std) => !known.has(std))).toEqual([])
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
