import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runApp } from '@osdlc/cli-tool/testing'
import { describe, expect, it } from 'vitest'
import { app } from '../src/app.ts'
import { diffPacks, type Level } from '../src/diff.ts'
import type { KindDecl, Pack, Prop, RecordDecl, RelationDecl } from '../src/index.ts'
import { PATHS, tree } from './helpers.ts'

const pack = (version: string, decls: Partial<Pack> = {}): Pack => ({
  pack: 'p',
  version,
  requires: {},
  records: {},
  aliases: {},
  enums: {},
  kinds: {},
  relations: {},
  augment: {},
  ...decls,
})

/** The changes between two sets of declarations, each as `level path`. */
const found = (a: Partial<Pack>, b: Partial<Pack>): string[] =>
  diffPacks(pack('0.1.0', a), pack('0.1.0', b)).changes.map((c) => `${c.level} ${c.path}`)

const text: Prop = { type: 'string' }
const kind = (k: Partial<KindDecl>): Partial<Pack> => ({ kinds: { k: { props: {}, ...k } } })
const prop = (p: Prop) => kind({ props: { x: p } })
const record = (r: Partial<RecordDecl>): Partial<Pack> => ({ records: { R: { props: {}, ...r } } })
const relation = (r: Partial<RelationDecl>): Partial<Pack> => ({
  relations: { r: { from: ['p.a'], to: ['p.b'], ...r } },
})
const X = 'kinds.k.props.x'
const when = { prop: 'x', where: { y: 1 } }

/** Each class of change, from the first declarations to the second, and back. */
const CASES: [string, Partial<Pack>, Partial<Pack>, string[], string[]][] = [
  // [what, old, new, changes old to new, changes new to old]
  ['a kind', {}, kind({}), ['addition kinds.k'], ['breaking kinds.k']],
  ['a record', {}, record({}), ['addition records.R'], ['breaking records.R']],
  ['an alias', {}, { aliases: { A: text } }, ['addition aliases.A'], ['breaking aliases.A']],
  ['a relation', {}, relation({}), ['addition relations.r'], ['breaking relations.r']],
  ['an enum', {}, { enums: { E: [{ value: 'a' }] } }, ['addition enums.E'], ['breaking enums.E']],
  [
    'an enum value',
    { enums: { E: [{ value: 'a' }] } },
    { enums: { E: [{ value: 'a' }, { value: 'b' }] } },
    ['addition enums.E'],
    ['breaking enums.E'],
  ],
  ['an optional prop', kind({}), prop(text), [`addition ${X}`], [`breaking ${X}`]],
  [
    'a prop with a default',
    kind({}),
    prop({ ...text, required: true, default: '' }),
    [`addition ${X}`],
    [`breaking ${X}`],
  ],
  [
    'a required prop',
    kind({}),
    prop({ ...text, required: true }),
    [`breaking ${X}`],
    [`breaking ${X}`],
  ],
  ['required', prop(text), prop({ ...text, required: true }), [`breaking ${X}`], [`addition ${X}`]],
  [
    'a default',
    prop(text),
    prop({ ...text, default: 'a' }),
    [`breaking ${X}.default`],
    [`breaking ${X}.default`],
  ],
  [
    'another default',
    prop({ ...text, default: 'a' }),
    prop({ ...text, default: 'b' }),
    [`breaking ${X}.default`],
    [`breaking ${X}.default`],
  ],
  ['a type', prop(text), prop({ type: 'number' }), [`breaking ${X}.type`], [`breaking ${X}.type`]],
  [
    'integer to number',
    prop({ type: 'integer' }),
    prop({ type: 'number' }),
    [`addition ${X}.type`],
    [`breaking ${X}.type`],
  ],
  [
    'an inline enum value',
    prop({ enum: ['a'] }),
    prop({ enum: ['a', 'b'] }),
    [`addition ${X}.enum`],
    [`breaking ${X}.enum`],
  ],
  [
    'a const',
    prop({ const: 'a' }),
    prop({ const: null }),
    [`breaking ${X}.const`],
    [`breaking ${X}.const`],
  ],
  [
    'nullable',
    prop(text),
    prop({ ...text, nullable: true }),
    [`addition ${X}.nullable`],
    [`breaking ${X}.nullable`],
  ],
  [
    'unique',
    prop({ list: text }),
    prop({ list: text, unique: true }),
    [`breaking ${X}.unique`],
    [`addition ${X}.unique`],
  ],
  [
    'a pattern',
    prop(text),
    prop({ ...text, pattern: '^a' }),
    [`breaking ${X}.pattern`],
    [`addition ${X}.pattern`],
  ],
  [
    'another pattern',
    prop({ ...text, pattern: '^a' }),
    prop({ ...text, pattern: '^[ab]' }),
    [`breaking ${X}.pattern`],
    [`breaking ${X}.pattern`],
  ],
  [
    'a format',
    prop(text),
    prop({ ...text, format: 'date' }),
    [`breaking ${X}.format`],
    [`addition ${X}.format`],
  ],
  [
    'a lower bound',
    prop({ ...text, minLength: 1 }),
    prop({ ...text, minLength: 2 }),
    [`breaking ${X}.minLength`],
    [`addition ${X}.minLength`],
  ],
  [
    'an upper bound',
    prop({ type: 'number', maximum: 1 }),
    prop({ type: 'number', maximum: 2 }),
    [`addition ${X}.maximum`],
    [`breaking ${X}.maximum`],
  ],
  [
    'a change inside a list of maps',
    prop({ list: { map: text } }),
    prop({ list: { map: { ...text, maxLength: 9 } } }),
    [`breaking ${X}.list.map.maxLength`],
    [`addition ${X}.list.map.maxLength`],
  ],
  [
    'a ref target',
    prop({ ref: ['p.a'] }),
    prop({ ref: ['p.a', 'p.b'] }),
    [`addition ${X}.ref`],
    [`breaking ${X}.ref`],
  ],
  [
    'a ref to any kind',
    prop({ ref: ['p.a'] }),
    prop({ ref: ['*'] }),
    [`addition ${X}.ref`],
    [`breaking ${X}.ref`],
  ],
  [
    'the relation a ref stores',
    prop({ ref: ['p.a'] }),
    prop({ ref: ['p.a'], relation: 'p.r' }),
    [`breaking ${X}.relation`],
    [`breaking ${X}.relation`],
  ],
  [
    'a key this version does not know',
    prop(text),
    prop({ ...text, later: 1 } as Prop),
    [`breaking ${X}.later`],
    [`breaking ${X}.later`],
  ],
  [
    'strict',
    record({}),
    record({ strict: true }),
    ['breaking records.R.strict'],
    ['addition records.R.strict'],
  ],
  [
    'strict, where a base may set it',
    record({ extends: ['q.B'] }),
    record({ extends: ['q.B'], strict: false }),
    ['addition records.R.strict'],
    ['breaking records.R.strict'],
  ],
  [
    'extends',
    record({}),
    record({ extends: ['q.B'], strict: false }),
    ['breaking records.R.extends'],
    ['breaking records.R.extends'],
  ],
  [
    'a rule',
    kind({}),
    kind({ rules: [{ requiredWhen: when }] }),
    ['breaking kinds.k.rules'],
    ['addition kinds.k.rules'],
  ],
  [
    'the wording of a rule',
    kind({ rules: [{ matchesWhen: { ...when, spec: { list: text } } }] }),
    kind({
      rules: [
        { matchesWhen: { ...when, spec: { list: { ...text, description: 'd' } }, message: 'm' } },
      ],
    }),
    ['patch kinds.k.rules.0'],
    ['patch kinds.k.rules.0'],
  ],
  [
    'a kind version',
    kind({ version: '1' }),
    kind({ version: '2' }),
    ['addition kinds.k.version'],
    ['addition kinds.k.version'],
  ],
  [
    'how refs are written',
    kind({}),
    kind({ document: { links: 'wikilink' } }),
    ['breaking kinds.k.document.links'],
    ['breaking kinds.k.document.links'],
  ],
  [
    'whether a ref may name another project',
    kind({}),
    kind({ document: { crossProject: true } }),
    ['addition kinds.k.document.crossProject'],
    ['breaking kinds.k.document.crossProject'],
  ],
  [
    'a document folder',
    kind({ document: { type: 'k' } }),
    kind({ document: { type: 'k', folder: 'ks' } }),
    ['breaking kinds.k.document.folder'],
    ['breaking kinds.k.document.folder'],
  ],
  [
    'an end of a relation',
    relation({}),
    relation({ from: ['p.a', 'p.c'] }),
    ['addition relations.r.from'],
    ['breaking relations.r.from'],
  ],
  [
    'the inverse of a relation',
    relation({}),
    relation({ inverse: 'i' }),
    ['breaking relations.r.inverse'],
    ['breaking relations.r.inverse'],
  ],
  [
    'a prop of a relation',
    relation({}),
    relation({ props: { x: text } }),
    ['breaking relations.r.props', 'addition relations.r.props.x'],
    ['breaking relations.r.props.x'],
  ],
  [
    'a second prop of a relation',
    relation({ props: { x: text } }),
    relation({ props: { x: text, z: text } }),
    ['addition relations.r.props.z'],
    ['breaking relations.r.props.z'],
  ],
  ...(
    [
      ['sealed', { sealed: true }],
      ['kinds.k.sealed', kind({ sealed: true } as Partial<KindDecl>)],
      ['records.R.sealed', record({ sealed: true } as Partial<RecordDecl>)],
      ['relations.r.sealed', relation({ sealed: true } as Partial<RelationDecl>)],
      ['enums.E.a.sealed', { enums: { E: [{ value: 'a', sealed: true }] } }],
      ['augment.q.B.sealed', { augment: { 'q.B': { props: {}, sealed: true } } }],
    ] as [string, Partial<Pack>][]
  ).map(([path, to]): (typeof CASES)[number] => [
    `an unknown key at ${path}`,
    JSON.parse(
      JSON.stringify(to, (k, v: unknown) => (k === 'sealed' ? undefined : v)),
    ) as Partial<Pack>,
    to,
    [`breaking ${path}`],
    [`breaking ${path}`],
  ]),
  [
    'an augmented prop',
    {},
    { augment: { 'q.B': { props: { 'p.x': text } } } },
    ['addition augment.q.B.props.p.x'],
    ['breaking augment.q.B.props.p.x'],
  ],
  [
    'a required pack',
    {},
    { requires: { q: '^0.1.0' } },
    ['breaking requires.q'],
    ['breaking requires.q'],
  ],
  [
    'the range of a required pack',
    { requires: { q: '^0.1.0' } },
    { requires: { q: '>=0.1.0 <0.3.0' } },
    ['addition requires.q'],
    ['breaking requires.q'],
  ],
  [
    'descriptions and meta',
    { ...relation({}), ...prop(text), enums: { E: [{ value: 'a' }] } },
    {
      description: 'd',
      ...relation({ meta: { m: 1 } }),
      kinds: {
        k: { description: 'd', meta: { aligns: [] }, props: { x: { ...text, description: 'd' } } },
      },
      enums: { E: [{ value: 'a', description: 'd' }] },
    },
    [
      'patch description',
      'patch enums.E.a.description',
      'patch kinds.k.description',
      'patch kinds.k.meta',
      `patch ${X}.description`,
      'patch relations.r.meta',
    ],
    [
      'patch description',
      'patch enums.E.a.description',
      'patch kinds.k.description',
      'patch kinds.k.meta',
      `patch ${X}.description`,
      'patch relations.r.meta',
    ],
  ],
  ['order alone', prop({ enum: ['a', 'b'] }), prop({ enum: ['b', 'a'] }), ['patch '], ['patch ']],
]

describe('diffPacks', () => {
  it.each(CASES)('classes %s', (_, a, b, there, back) => {
    expect(found(a, b).sort()).toEqual([...there].sort())
    expect(found(b, a).sort()).toEqual([...back].sort())
  })

  it('finds no change in a default written out', () => {
    expect(
      found(
        kind({ document: { type: 'k' } }),
        kind({
          strict: false,
          document: { type: 'k', folder: 'k', links: 'id', crossProject: false },
        }),
      ).filter((c) => !c.startsWith('patch')),
    ).toEqual([])
  })

  it('compares a prop that moves between a record and its base with the inherited one', () => {
    const base = (x: Prop): RecordDecl => ({ props: { x } })
    const own = (props: Record<string, Prop>) => ({ k: { extends: ['p.B'], props } })
    const long: Prop = { ...text, minLength: 3 }
    // An own prop that tightens the inherited one, which looks like an added optional prop.
    expect(
      found(
        { records: { B: base(text) }, kinds: own({}) },
        { records: { B: base(text) }, kinds: own({ x: long }) },
      ),
    ).toEqual([`breaking ${X}.minLength`])
    // The same prop, no longer repeated.
    expect(
      found(
        { records: { B: base(text) }, kinds: own({ x: text }) },
        { records: { B: base(text) }, kinds: own({}) },
      ),
    ).toEqual(['patch '])
  })

  it('compares a prop that another base now gives, at each record that takes it', () => {
    const records = (b: Record<string, Prop>): Partial<Pack> => ({
      records: { A: { props: { x: text } }, B: { props: b } },
      kinds: { k: { extends: ['p.A', 'p.B'], props: {} } },
    })
    expect(found(records({}), records({ x: { type: 'integer' } }))).toEqual([
      `breaking ${X}.type`,
      'addition records.B.props.x',
    ])
  })

  it('says when a new prop may replace one a required pack gives', () => {
    const r = diffPacks(
      pack('0.1.0', kind({ extends: ['q.B'] })),
      pack('0.2.0', kind({ extends: ['q.B'], props: { x: text } })),
    )
    expect(r.changes).toEqual([
      {
        level: 'addition',
        path: X,
        message: 'added; breaking if it replaces one of q.B with a narrower one',
      },
    ])
  })

  it('says so when the required pack is reached through a record of this one', () => {
    const noted = (a: Partial<Pack>, b: Partial<Pack>) =>
      diffPacks(pack('0.1.0', a), pack('0.2.0', b)).changes.map((c) => [
        c.path,
        c.message.includes('replaces one of q.B '),
      ])
    const above = (props: Record<string, Prop>): Partial<Pack> => ({
      records: { A: { extends: ['q.B'], props: {} } },
      kinds: { k: { extends: ['p.A'], props } },
    })
    expect(noted(above({}), above({ x: text }))).toEqual([[X, true]])
    const beside = (props: Record<string, Prop>): Partial<Pack> => ({
      records: { A: { props } },
      kinds: { k: { extends: ['q.B', 'p.A'], props: {} } },
    })
    expect(noted(beside({}), beside({ x: text }))).toEqual([
      ['records.A.props.x', false],
      [X, true],
    ])
    // Noted at the record that extends it, and not again at the kind.
    const below = (props: Record<string, Prop>): Partial<Pack> => ({
      records: { A: { extends: ['q.B'], props } },
      kinds: { k: { extends: ['p.A'], props: {} } },
    })
    expect(noted(below({}), below({ x: text }))).toEqual([['records.A.props.x', true]])
  })

  it.each<[string, string, Level | undefined, string, boolean]>([
    ['0.1.0', '0.1.0', undefined, '0.1.0', true],
    ['0.1.1', '0.1.0', undefined, '0.1.1', false],
    ['0.1.0', '0.1.0', 'patch', '0.1.1', false],
    ['0.1.0', '0.1.1', 'patch', '0.1.1', true],
    ['0.1.0', '0.1.1', 'addition', '0.2.0', false],
    ['0.1.0', '0.1.1', 'breaking', '0.2.0', false],
    ['0.1.0', '0.2.0', 'breaking', '0.2.0', true],
    ['1.2.0', '1.2.1', 'addition', '1.3.0', false],
    ['1.2.0', '1.3.0', 'addition', '1.3.0', true],
    ['1.2.0', '1.3.0', 'breaking', '2.0.0', false],
    ['1.2.0', '2.0.0', 'breaking', '2.0.0', true],
    ['0.9.0', '1.0.0', 'breaking', '0.10.0', true],
    // A prerelease of a big enough version is one; the release after a prerelease needs no more.
    ['0.1.0', '0.2.0-rc.1', 'breaking', '0.2.0', true],
    ['0.2.0-rc.1', '0.2.0-rc.2', 'breaking', '0.2.0', true],
    ['0.2.0-rc.2', '0.2.0-rc.1', 'patch', '0.2.0', false],
  ])('%s to %s with a change of level %s needs %s: %s', (from, to, level, needs, ok) => {
    const [a, b]: [Partial<Pack>, Partial<Pack>] = {
      breaking: [kind({}), {}] as [Partial<Pack>, Partial<Pack>],
      addition: [{}, kind({})] as [Partial<Pack>, Partial<Pack>],
      patch: [{}, { description: 'd' }] as [Partial<Pack>, Partial<Pack>],
      none: [{}, {}] as [Partial<Pack>, Partial<Pack>],
    }[level ?? 'none']
    expect(diffPacks(pack(from, a), pack(to, b))).toMatchObject({ needs, ok })
  })
})

describe('pack-schema diff', () => {
  const published = join(PATHS.base, 'generated/pack.json')
  const edited = (edit: (p: Pack) => void): string => {
    const p = JSON.parse(readFileSync(published, 'utf8')) as Pack
    edit(p)
    const file = join(tree({}), 'pack.json')
    writeFileSync(file, JSON.stringify(p))
    return file
  }

  it('lists the changes and the bump, and exits 1 when the new version is too small', async () => {
    const drop = (version: string) =>
      edited((p) => {
        p.version = version
        p.description = 'Reworded.'
        delete p.kinds.note
      })
    const small = await runApp(app, ['diff', published, drop('0.1.1')])
    expect(small.exit).toBe(1)
    expect(small.out).toBe(
      'breaking kinds.note: removed\n' +
        'patch description: changed\n' +
        'base 0.1.0 -> 0.1.1: needs a minor bump, 0.2.0 or later; 0.1.1 is too small\n',
    )
    const enough = await runApp(app, ['diff', published, drop('0.2.0'), '--json'])
    expect(enough.exit).toBe(0)
    expect(enough.json()).toMatchObject({ pack: 'base', bump: 'minor', needs: '0.2.0', ok: true })
  })

  it('says when nothing changed', async () => {
    const r = await runApp(app, ['diff', published, published])
    expect([r.exit, r.out]).toEqual([0, 'base 0.1.0 -> 0.1.0: no changes\n'])
  })

  it('exits 2 on files it cannot compare', async () => {
    const intent = join(PATHS.intent, 'generated/pack.json')
    const bad = edited((p) => void (p.version = 'next'))
    for (const [a, b, why] of [
      [published, intent, 'two packs, not two versions of one: base and intent'],
      [published, bad, "'next' is not a semver version"],
      [join(PATHS.base, 'nope.json'), published, 'ENOENT'],
      [join(PATHS.base, 'pack.yaml'), published, 'JSON'],
    ] as const) {
      const r = await runApp(app, ['diff', a, b])
      expect(r.exit).toBe(2)
      expect(r.err).toContain(why)
    }
  })
})
