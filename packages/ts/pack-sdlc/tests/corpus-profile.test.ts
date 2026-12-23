// The profile `pack-schema corpus src --inline` writes from this pack: every type accepts exactly
// what the packs' validator accepts, over a sample of each kind and variants of it.
import {
  createValidator,
  emitCorpusProfile,
  enumValues,
  folderOf,
  type CorpusProfile,
  type CorpusProfileOptions,
  type Ir,
  type KindDef,
} from '@osdlc/pack-schema'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { describe, expect, it } from 'vitest'
import { ir } from '../src/validate.ts'
import { samples, wikilink } from './corpus-samples.ts'

/** The profile `pack-schema corpus` writes with `--inline`. */
const PROFILE: CorpusProfileOptions = { inline: true }

/** ajv as a corpus-schema validator reads a type: strict, with its keywords registered. */
function compile(schema: object) {
  const ajv = new Ajv2020({ strict: true, strictRequired: false })
  addFormats.default(ajv)
  for (const keyword of [
    'x-ref',
    'x-ref-form',
    'x-id-pattern',
    'x-extends',
    'x-record-file',
    'x-abstract',
  ])
    ajv.addKeyword({ keyword })
  return ajv.compile(schema)
}

const schemaOf = (files: CorpusProfile, type: string) =>
  JSON.parse(files[`_schema/${type}/${type}.schema.json`]!) as object
const kindIn = (i: Ir, folder: string): KindDef =>
  Object.values(i.kinds).find((k) => folderOf(k) === folder)!

/** A sample, then variants that break or keep it, each named. */
function variants(i: Ir, k: KindDef, v: Record<string, unknown>): [string, unknown][] {
  const out: [string, unknown][] = [['as is', v]]
  for (const [p, spec] of Object.entries(k.props)) {
    if (spec.required && spec.default === undefined) {
      const { [p]: _, ...rest } = v
      out.push([`without ${p}`, rest])
    }
    if (spec.enum) out.push([`${p}: nope`, { ...v, [p]: 'nope' }])
    if (p === 'state' && spec.enum)
      for (const s of enumValues(i, spec.enum)) out.push([`state: ${s}`, { ...v, state: s }])
    if (spec.ref) out.push([`${p}: a ref of no kind`, { ...v, [p]: '[[X-0000]]' }])
    if (spec.list?.ref) out.push([`${p}: a ref of no kind`, { ...v, [p]: ['[[X-0000]]'] }])
  }
  out.push(
    ['an unknown key', { ...v, colour: 'red' }],
    ["another pack's key", { ...v, 'other.colour': 'red' }],
    ['a bad id', { ...v, id: 'bad' }],
  )
  return out
}

describe('the sdlc profile', () => {
  const files = emitCorpusProfile(ir, 'sdlc', PROFILE)

  it('holds the fourteen intent and sdlc types and extends nothing', () => {
    expect(files['sdlc.corpus-schema.md']).not.toContain('extends')
    expect(
      Object.keys(files)
        .filter((f) => f.endsWith('.schema.json'))
        .map((f) => f.split('/')[1]),
    ).toEqual(Object.keys(samples(wikilink)).sort())
  })

  const validate = createValidator(ir)
  for (const [folder, sample] of Object.entries(samples(wikilink))) {
    const k = kindIn(ir, folder)
    const check = compile(schemaOf(files, folder))
    it.each(variants(ir, k, sample))(`${folder}: %s`, (_, v) => {
      expect(check(v), JSON.stringify(check.errors)).toBe(validate(k.name, v).ok)
    })
    it(`${folder}: the sample is valid`, () => {
      expect(validate(k.name, sample).issues).toEqual([])
    })
  }
})
