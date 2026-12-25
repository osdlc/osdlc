// A kind's `document.crossProject`: its refs may name a record of another project,
// `[[<project>:<id>]]`. Every reader of the pack admits the same values.
import { describe, expect, it } from 'vitest'
import { createValidator, emitCorpusProfile, emitJsonSchema, refPattern } from '../src/index.ts'
import { emitZod } from '../src/emit/zod.ts'
import { ajv, loadTree } from './helpers.ts'

const pack = (more: string) => `pack: a
version: 0.1.0
kinds:
  driver:
    props:
      id: { type: string, pattern: '^DR-[0-9]{4}$', required: true }
    document: { type: driver, links: wikilink }
  capability:
    props:
      id: { type: string, pattern: '^C-[0-9]{4}$', required: true }
      drivers: { list: { ref: driver } }
      parent: { ref: capability, nullable: true }
      anything: { ref: '*' }
    document: { type: capability, links: wikilink, crossProject: true }
  local:
    props:
      driver: { ref: driver }
    document: { type: local, links: wikilink }
  bare:
    props:
      driver: { ref: driver }
    document: { crossProject: true }
${more}`

const load = (more = '') => loadTree({ 'a/pack.yaml': pack(more) }, 'a')

describe('document.crossProject', () => {
  const { ir, errors } = load()

  it('is carried into the IR, and is off unless a kind sets it', () => {
    expect(errors).toEqual([])
    expect(ir!.kinds['a.capability']!.document).toMatchObject({
      links: 'wikilink',
      crossProject: true,
    })
    expect(ir!.kinds['a.local']!.document.crossProject).toBeUndefined()
  })

  it('must be true or false', () => {
    const yaml = pack('').replace(
      'crossProject: true }\n  local',
      'crossProject: sometimes }\n  local',
    )
    const r = loadTree({ 'a/pack.yaml': yaml }, 'a')
    expect(r.errors.map((e) => e.path)).toEqual(['kinds.capability.document.crossProject'])
  })

  // Each value of a capability's `drivers`, and whether every reader admits it.
  const DRIVERS: [value: string, ok: boolean][] = [
    ['[[DR-0001]]', true],
    ['[[DR-0001-no-signal]]', true],
    ['[[trailhead:DR-0001]]', true],
    ['[[trailhead:DR-0001-no-signal]]', true],
    ['[[Field Notes.app:DR-0001]]', true],
    // The id is checked against the field's kinds, whatever the project.
    ['[[trailhead:C-0001]]', false],
    ['[[trailhead:nonsense]]', false],
    ['[[:DR-0001]]', false],
    ['[[a:b:DR-0001]]', false],
    ['trailhead:DR-0001', false],
  ]

  it.each(DRIVERS)('the validator, JSON Schema and zod agree on %s', (value, ok) => {
    const record = { type: 'capability', id: 'C-0001', drivers: [value] }
    const r = createValidator(ir!)('capability', record)
    expect(r.ok).toBe(ok)
    if (!ok) expect(r.issues).toMatchObject([{ path: '/drivers/0', rule: 'ref' }])
    expect(ajv().compile(emitJsonSchema(ir!, 'capability'))(record)).toBe(ok)
    expect(emitZod(ir!, 'capability').safeParse(record).success).toBe(ok)
  })

  it('leaves a kind that does not set it as it was: a project is no part of its refs', () => {
    const validate = createValidator(ir!)
    expect(validate('local', { type: 'local', driver: '[[DR-0001]]' }).ok).toBe(true)
    const r = validate('local', { type: 'local', driver: '[[trailhead:DR-0001]]' })
    expect(r.issues).toMatchObject([{ path: '/driver', rule: 'ref' }])
    const check = ajv().compile(emitJsonSchema(ir!, 'local'))
    expect(check({ type: 'local', driver: '[[trailhead:DR-0001]]' })).toBe(false)
  })

  it('admits a project before a bare id, under links: id', () => {
    const validate = createValidator(ir!)
    expect(validate('bare', { driver: 'DR-0001' }).ok).toBe(true)
    expect(validate('bare', { driver: 'trailhead:DR-0001' }).ok).toBe(true)
    expect(validate('bare', { driver: 'trailhead:C-0001' }).ok).toBe(false)
    expect(validate('bare', { driver: '[[trailhead:DR-0001]]' }).ok).toBe(false)
  })

  it('checks a nullable ref and a ref to any kind the same way', () => {
    const validate = createValidator(ir!)
    const base = { type: 'capability', id: 'C-0001' }
    expect(validate('capability', { ...base, parent: null }).ok).toBe(true)
    expect(validate('capability', { ...base, parent: '[[tiles:C-0002]]' }).ok).toBe(true)
    expect(validate('capability', { ...base, parent: '[[tiles:DR-0001]]' }).ok).toBe(false)
    expect(validate('capability', { ...base, anything: '[[tiles:whatever]]' }).ok).toBe(true)
  })

  it('checks a default in the encoding of the kind that holds it', () => {
    const withDefault = (kind: string, crossProject: boolean) =>
      load(`  ${kind}:
    props:
      driver: { ref: driver, default: '[[trailhead:DR-0001]]' }
    document: { type: ${kind}, links: wikilink, crossProject: ${crossProject} }
`).errors.map((e) => e.path)
    expect(withDefault('far', true)).toEqual([])
    expect(withDefault('near', false)).toEqual(['kinds.near.props.driver.default'])
  })

  it('lets a rule of a record compare a ref in any form, since a record has no encoding', () => {
    const rule = (value: string) =>
      load(`  held:
    extends: [a.Holder]
    document: { type: held, links: wikilink, crossProject: true }
records:
  Holder:
    props:
      driver: { ref: driver }
      note: { type: string }
    rules:
      - requiredWhen: { prop: note, where: { driver: '${value}' } }
`).errors.map((e) => e.path)
    expect(rule('[[trailhead:DR-0001]]')).toEqual([])
    expect(rule('[[DR-0001]]')).toEqual([])
    expect(rule('[[trailhead:C-0001]]')).toEqual([
      'records.Holder.rules.0.requiredWhen.where.driver',
    ])
  })

  it('reaches the corpus-schema profile as the pattern beside x-ref', () => {
    const profile = emitCorpusProfile(ir!, 'a')
    const schema = JSON.parse(profile['_schema/capability/capability.schema.json']!)
    expect(schema.properties.drivers.items).toEqual({
      type: 'string',
      pattern: refPattern(ir!, ['a.driver'], 'wikilink', { crossProject: true }),
      'x-ref': 'driver',
      'x-ref-form': 'wikilink',
    })
  })
})
