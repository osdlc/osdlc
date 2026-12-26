// A kind's `document.crossProject`: its refs may name a record of another project,
// `[[<project>:<id>]]`. Every reader of the pack admits the same values.
import { join } from 'node:path'
import { validateCorpus } from '@osdlc/corpus-schema'
import { describe, expect, it } from 'vitest'
import {
  buildCorpus,
  createValidator,
  emitCorpusProfile,
  emitJsonSchema,
  refPattern,
} from '../src/index.ts'
import { emitZod } from '../src/emit/zod.ts'
import { ajv, loadTree, tree } from './helpers.ts'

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
    ['[[ :DR-0001]]', false],
    ['[[ trailhead:DR-0001]]', false],
    ['[[trailhead :DR-0001]]', false],
    ['[[a\u2028b:DR-0001]]', false],
    ['[[x:DR-0001]]', true],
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

  it.each([
    ['DR-0001', true],
    ['trailhead:DR-0001', true],
    ['trailhead:C-0001', false],
    ['[[trailhead:DR-0001]]', false],
  ])('under links: id, every reader agrees on %s', (driver, ok) => {
    expect(createValidator(ir!)('bare', { driver }).ok).toBe(ok)
    expect(ajv().compile(emitJsonSchema(ir!, 'bare'))({ driver })).toBe(ok)
    expect(emitZod(ir!, 'bare').safeParse({ driver }).success).toBe(ok)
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
`).errors
    expect(rule('[[trailhead:DR-0001]]')).toEqual([])
    expect(rule('[[DR-0001]]')).toEqual([])
    // The message quotes the plain id's pattern, not the longer one with a project.
    expect(rule('[[trailhead:C-0001]]')).toMatchObject([
      {
        path: 'records.Holder.rules.0.requiredWhen.where.driver',
        message: expect.stringContaining('(^DR-[0-9]{4}$)'),
      },
    ])
  })

  it('checks a rule of a kind in the encoding of that kind', () => {
    const rule = (crossProject: boolean) =>
      load(`  ruled:
    props:
      driver: { ref: driver }
      note: { type: string }
    rules:
      - requiredWhen: { prop: note, where: { driver: '[[trailhead:DR-0001]]' } }
    document: { type: ruled, links: wikilink, crossProject: ${crossProject} }
`).errors.map((e) => e.path)
    expect(rule(true)).toEqual([])
    expect(rule(false)).toEqual(['kinds.ruled.rules.0.requiredWhen.where.driver'])
  })

  // Two kinds that inherit one prop share its spec, so nothing worked out for one may serve the other.
  const shared = (prop: string) =>
    load(`  far:
    extends: [a.Holder]
    document: { type: far, links: wikilink, crossProject: true }
  near:
    extends: [a.Holder]
    document: { type: near, links: wikilink }
records:
  Holder:
    props:
      driver: ${prop}
`)

  it('checks a prop two kinds inherit in the encoding of each', () => {
    const validate = createValidator(shared('{ ref: driver }').ir!)
    const driver = '[[trailhead:DR-0001]]'
    expect(validate('far', { type: 'far', driver }).ok).toBe(true)
    expect(validate('near', { type: 'near', driver }).ok).toBe(false)
    expect(validate('far', { type: 'far', driver }).ok).toBe(true)
  })

  it('checks an inherited default in the encoding of each kind', () => {
    const { errors } = shared("{ ref: driver, default: '[[trailhead:DR-0001]]' }")
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ path: 'kinds.near.props.driver.default' })
  })

  it('is an option of the zod schema of a record, which has no document binding', () => {
    const { ir } = shared('{ ref: driver }')
    const parse = (options: object) =>
      emitZod(ir!, 'a.Holder', { links: 'wikilink', ...options }).safeParse({
        driver: '[[trailhead:DR-0001]]',
      }).success
    expect(parse({ crossProject: true })).toBe(true)
    expect(parse({})).toBe(false)
  })

  it('reaches the corpus-schema profile as the pattern beside x-ref, which refuses a project', () => {
    const profile = emitCorpusProfile(ir!, 'a')
    const type = JSON.parse(profile['_schema/capability/capability.schema.json']!)
    expect(type.properties.drivers.items).toEqual({
      type: 'string',
      pattern: refPattern(ir!, ['a.driver'], 'wikilink', { crossProject: true }),
      'x-ref': 'driver',
      'x-ref-form': 'wikilink',
    })

    // The limit the profile's README states. When corpus-schema learns the form, this fails.
    expect(profile['README.md']).toContain('corpus-schema has no form for that')
    const plain = loadTree({ 'a/pack.yaml': pack('').replaceAll(', crossProject: true', '') }, 'a')
    expect(emitCorpusProfile(plain.ir!, 'a')['README.md']).not.toContain('another project')
    const root = tree({
      'a/pack.yaml': pack(''),
      'mine/mine.corpus-schema.md':
        '---\ncorpus-schema: 0\nlevel: 2\nextends: { a: ../profile }\nuses: [a/*]\n---\n',
      'mine/driver/DR-0001.md': '---\ntype: driver\nid: DR-0001\n---\n',
      'mine/capability/C-0001.md':
        "---\ntype: capability\nid: C-0001\ndrivers: ['[[DR-0001]]', '[[far:DR-0001]]']\n---\n",
    })
    expect(buildCorpus(join(root, 'a'), join(root, 'profile')).errors).toEqual([])
    expect(validateCorpus(join(root, 'mine')).errors).toEqual([
      expect.stringContaining('far:DR-0001'),
    ])
  })
})
