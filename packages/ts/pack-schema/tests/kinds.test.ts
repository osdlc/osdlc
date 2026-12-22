// What a kind declares beyond its props: document.type, version, strict, and keys augments add.
import { describe, expect, it } from 'vitest'
import { createValidator, emitJsonSchema } from '../src/index.ts'
import { ir as baseIr } from './fixtures/base/generated/index.ts'
import { ajv, fixtureIr, loadTree } from './helpers.ts'

const head = (id: string, more = '') => `pack: ${id}\nversion: 0.1.0\n${more}`
const one = (yaml: string) => loadTree({ 'a/pack.yaml': head('a', yaml) }, 'a')
const ir = fixtureIr()

describe('document.type', () => {
  it('makes type the first prop, the const it names, with the inherited description', () => {
    const k = ir.kinds['intent.principle']!
    expect(k.document.type).toBe('principle')
    expect(Object.keys(k.props)[0]).toBe('type')
    expect(k.props.type).toEqual({
      const: 'principle',
      required: true,
      description: 'Dispatch tag.',
    })
  })

  it('lets a kind declare type itself only as that const', () => {
    const ok = one(
      'kinds:\n  k: { props: { id: { type: string }, type: { const: task } }, document: { type: task } }\n',
    )
    expect(ok.errors).toEqual([])
    expect(Object.keys(ok.ir!.kinds['a.k']!.props)).toEqual(['type', 'id'])
    expect(ok.ir!.kinds['a.k']!.props.type).toEqual({ const: 'task' })
    const bad = one('kinds:\n  k: { props: { type: { const: x } }, document: { type: task } }\n')
    expect(bad.errors.map((e) => [e.path, e.message])).toEqual([
      ['kinds.k.props.type', "document.type is 'task', so type must be { const: task }"],
    ])
  })
})

describe('a kind', () => {
  it('carries its version', () => {
    expect(ir.kinds['base.note']!.version).toBe('2')
    expect(ir.kinds['base.package']!.version).toBeUndefined()
  })

  it('inherits strict from its bases, and may set it to override them', () => {
    const r = one(
      'records:\n  S: { strict: true, props: { a: { type: string } } }\nkinds:\n  k: { extends: S, props: {} }\n  j: { extends: S, strict: false, props: {} }\n',
    )
    expect(r.errors).toEqual([])
    expect(r.ir!.kinds['a.k']!.strict).toBe(true)
    expect(r.ir!.kinds['a.j']!.strict).toBe(false)
  })
})

describe('augmented keys', () => {
  const note = { id: 'N-0001', title: 'A note', created: '2026-11-07', 'acme.owner': 'x' }

  it('are ignored by a reader without the augmenting pack, strict kind or not', () => {
    expect(createValidator(baseIr)('note', note).ok).toBe(true)
    expect(ajv().compile(emitJsonSchema(baseIr, 'note'))(note)).toBe(true)
  })

  it('are checked by a reader with it', () => {
    expect(createValidator(ir)('note', note).issues.map((i) => i.rule)).toEqual(['ref'])
  })
})
