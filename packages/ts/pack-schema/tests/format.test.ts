import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPack } from '../src/index.ts'
import { FIXTURES, loadTree, PATHS, tree } from './helpers.ts'

const head = (id: string, more = '') => `pack: ${id}\nversion: 0.1.0\n${more}`

/** An error names its file with the platform's separator: compare it with `/`. */
const slashed = (path: string) => path.replaceAll('\\', '/')

describe('loadPack', () => {
  it('reads every key of the format and qualifies names', () => {
    const { pack, errors } = loadPack(PATHS.base)
    expect(errors).toEqual([])
    expect(pack!.records.Document).toMatchObject({
      props: { created: { type: 'base.IsoDate', required: true } },
    })
    expect(pack!.enums.Scope).toEqual([
      { value: 'prod' },
      { value: 'dev' },
      { value: 'peer' },
      { value: 'optional', description: 'Installed when present.' },
    ])
    expect(pack!.kinds.note).toMatchObject({
      extends: ['base.Document'],
      props: { about: { list: { ref: ['base.package', 'base.note'] } } },
      rules: [
        { requiredWhen: { prop: 'closed_on', where: { state: 'closed' } } },
        { allowedWhen: { prop: 'reason', where: { state: 'closed' } } },
        { forbiddenWhen: { prop: 'replaced_by', where: { state: 'open' } } },
        {
          matchesWhen: {
            prop: 'replaced_by',
            where: { state: 'closed' },
            spec: { ref: ['base.note'] },
          },
        },
        { contains: { prop: 'tags', pattern: '^area/', min: 0, max: 1 } },
      ],
      document: {
        links: 'wikilink',
        body: {
          order: 'strict',
          allowUnknown: false,
          sections: [{ name: 'Summary' }, { name: 'Details', optional: true, aliases: ['More'] }],
        },
      },
    })
    expect(pack!.kinds.package!.meta).toEqual({
      layer: 'code',
      aligns: [{ std: 'spdx', element: 'Package', fit: 'refines' }],
    })
    expect(pack!.relations.depends_on).toMatchObject({
      from: ['base.package'],
      to: ['base.package'],
      inverse: 'depended_on_by',
    })
  })

  it('merges included files and loads required packs first', () => {
    const r = loadPack(PATHS.acme, { paths: { base: PATHS.base } })
    expect(r.errors).toEqual([])
    expect(r.packs.map((p) => p.pack)).toEqual(['base', 'acme'])
    expect(Object.keys(r.pack!.kinds)).toEqual(['team'])
    expect(Object.keys(r.pack!.augment)).toEqual(['base.Document', 'base.package'])
  })

  it('loads a required pack from its built pack.json, through the resolver', () => {
    const r = loadPack(PATHS.acme, {
      resolve: (id) => join(FIXTURES, id, 'generated', 'pack.json'),
    })
    expect(r.errors).toEqual([])
    expect(r.packs[0]).toEqual(
      JSON.parse(readFileSync(join(PATHS.base, 'generated', 'pack.json'), 'utf8')),
    )
  })

  it.each([
    [
      'a missing key',
      head('a').replace('version: 0.1.0\n', ''),
      'a/pack.yaml',
      'version',
      /expected string/,
    ],
    ['an unknown key', head('a', 'colour: red\n'), 'a/pack.yaml', '', /Unrecognized key: "colour"/],
    ['a bad version', 'pack: a\nversion: one\n', 'a/pack.yaml', 'version', /not a semver version/],
    [
      'a bad kind name',
      head('a', 'kinds:\n  Widget: { props: {} }\n'),
      'a/pack.yaml',
      'kinds.Widget',
      /not a valid kind name/,
    ],
    [
      'a spec with two forms',
      head('a', 'aliases:\n  T: { type: string, enum: [x] }\n'),
      'a/pack.yaml',
      'aliases.T',
      /exactly one of type, enum/,
    ],
    [
      'a spec with no form',
      head('a', 'kinds:\n  k:\n    props:\n      p: { required: true }\n'),
      'a/pack.yaml',
      'kinds.k.props.p',
      /found none/,
    ],
    [
      'an unknown spec key',
      head('a', 'kinds:\n  k:\n    props:\n      p: { type: string, size: 3 }\n'),
      'a/pack.yaml',
      'kinds.k.props.p',
      /size/,
    ],
    [
      'a rule with two kinds',
      head(
        'a',
        'kinds:\n  k:\n    props: { p: { type: string } }\n    rules:\n      - { requiredWhen: { prop: p, where: { p: x } }, allowedWhen: { prop: p, where: { p: x } } }\n',
      ),
      'a/pack.yaml',
      'kinds.k.rules.0',
      /exactly one of requiredWhen/,
    ],
    ['bad YAML', 'pack: [a\n', 'a/pack.yaml', '', /.+/],
  ])('reports %s with its file and path', (_, yaml, file, path, message) => {
    const r = loadTree({ 'a/pack.yaml': yaml }, 'a')
    expect(r.errors.length).toBeGreaterThan(0)
    expect(slashed(r.errors[0]!.file).endsWith(file)).toBe(true)
    expect(r.errors[0]!.path).toBe(path)
    expect(r.errors[0]!.message).toMatch(message)
  })

  it('reports an include that matches nothing, and a name declared twice', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          'include: [kinds/*.yaml, none/*.yaml]\nkinds:\n  k: { props: {} }\n',
        ),
        'a/kinds/k.yaml': 'kinds:\n  k: { props: {} }\n',
      },
      'a',
    )
    expect(
      r.errors.map((e) => [slashed(e.file).split('/').slice(-2).join('/'), e.path, e.message]),
    ).toEqual([
      ['kinds/k.yaml', 'kinds.k', 'already declared in this pack'],
      ['a/pack.yaml', 'include', "'none/*.yaml' matches no files"],
    ])
  })

  it('rejects the reserved pack id `schema`, as the pack and as a required pack', () => {
    const own = loadTree({ 'schema/pack.yaml': head('schema') }, 'schema')
    expect(own.errors.map((e) => [e.path, e.message])).toEqual([
      ['pack', "the pack id 'schema' is reserved: @osdlc/pack-schema is this tool"],
    ])
    const req = loadTree({ 'a/pack.yaml': head('a', "requires:\n  schema: '^0.1.0'\n") }, 'a')
    expect(req.errors.map((e) => e.message)).toContain(
      "the pack id 'schema' is reserved: @osdlc/pack-schema is this tool",
    )
    expect(loadTree({ 'schemas/pack.yaml': head('schemas') }, 'schemas').errors).toEqual([])
  })

  it('resolves a name in the pack, then in the packs it requires; `pack.Name` qualifies', () => {
    const files = {
      'a/pack.yaml': head('a', 'aliases:\n  T: { type: string }\n  U: { type: string }\n'),
      'b/pack.yaml': head('b', 'aliases:\n  T: { type: integer }\n'),
      'c/pack.yaml': head(
        'c',
        "requires: { a: '^0.1', b: '^0.1' }\naliases:\n  U: { type: boolean }\nkinds:\n  k:\n    props:\n      own: { type: U }\n      up: { type: a.U }\n      picked: { type: b.T }\n",
      ),
    }
    const r = loadTree(files, 'c')
    expect(r.errors).toEqual([])
    expect(r.pack!.kinds.k!.props).toEqual({
      own: { type: 'c.U' },
      up: { type: 'a.U' },
      picked: { type: 'b.T' },
    })
  })

  it.each([
    ['ambiguous', 'p: { type: T }', "'T' is ambiguous: a.T, b.T"],
    ['unknown', 'p: { type: V }', "unknown type 'V'"],
    ['not required', 'p: { type: z.T }', "'z' is not this pack or one it requires"],
    ['not declared there', 'p: { type: a.V }', "'a.V' is not declared"],
    ['an unknown kind', 'p: { ref: widget }', "unknown kind 'widget'"],
    ['an unknown enum', 'p: { enum: Colour }', "unknown enum 'Colour'"],
  ])('reports a name that is %s', (_, prop, message) => {
    const files = {
      'a/pack.yaml': head('a', 'aliases:\n  T: { type: string }\n'),
      'b/pack.yaml': head('b', 'aliases:\n  T: { type: integer }\n'),
      'c/pack.yaml': head(
        'c',
        `requires: { a: '^0.1', b: '^0.1' }\nkinds:\n  k:\n    props:\n      ${prop}\n`,
      ),
    }
    const r = loadTree(files, 'c')
    expect(r.errors.map((e) => [e.path.split('.').slice(0, 4).join('.'), e.message])).toEqual([
      ['kinds.k.props.p', message],
    ])
  })

  it('reports a cycle in requires, a missing pack and a version out of range', () => {
    const cycle = loadTree(
      {
        'a/pack.yaml': head('a', "requires: { b: '*' }\n"),
        'b/pack.yaml': head('b', "requires: { a: '*' }\n"),
      },
      'a',
    )
    expect(cycle.errors).toEqual([
      expect.objectContaining({ path: 'requires.a', message: 'requires cycle: a -> b -> a' }),
    ])
    const missing = loadTree({ 'a/pack.yaml': head('a', "requires: { nope: '*' }\n") }, 'a')
    expect(missing.errors).toEqual([
      expect.objectContaining({ path: 'requires.nope', message: "cannot find pack 'nope'" }),
    ])
    const self = loadTree({ 'a/pack.yaml': head('a', "requires: { a: '*' }\n") }, 'a')
    expect(self.errors).toEqual([
      expect.objectContaining({ path: 'requires.a', message: 'requires cycle: a -> a' }),
    ])
    const range = loadTree(
      { 'a/pack.yaml': head('a', "requires: { b: '^1' }\n"), 'b/pack.yaml': head('b') },
      'a',
    )
    expect(range.errors).toEqual([
      expect.objectContaining({ path: 'requires.b', message: "'b' is 0.1.0, which is not ^1" }),
    ])
  })
})

describe('loadPack, more', () => {
  it('reads a record with no props of its own', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          'records:\n  A: { props: { x: { type: string } } }\n  B: { extends: A, strict: true }\n',
        ),
      },
      'a',
    )
    expect(r.errors).toEqual([])
    expect(Object.keys((r.ir!.types['a.B'] as { props: object }).props)).toEqual(['x'])
  })

  it('reports a pack.json that is not one', () => {
    const root = tree({
      'base/pack.json': '{ "pack": "base" }\n',
      'a/pack.yaml': head('a', "requires: { base: '*' }\n"),
    })
    const r = loadPack(join(root, 'a'), { paths: { base: join(root, 'base', 'pack.json') } })
    expect(r.errors[0]).toMatchObject({ file: join(root, 'base', 'pack.json'), path: 'version' })
  })
})

describe('compile', () => {
  it('checks a ref default in the encoding of the kind that holds it', () => {
    const files = {
      'a/pack.yaml': head(
        'a',
        "kinds:\n  t: { props: { id: { type: string, pattern: '^T-[0-9]$' } } }\n  w: { props: {}, document: { links: wikilink } }\n",
      ),
      'b/pack.yaml': head(
        'b',
        "requires: { a: '^0.1' }\naugment:\n  w: { props: { owner: { ref: t, default: '[[T-1]]' } } }\n",
      ),
    }
    expect(loadTree(files, 'b').errors).toEqual([])
    const bare = { ...files, 'b/pack.yaml': files['b/pack.yaml'].replace("'[[T-1]]'", 'T-1') }
    expect(loadTree(bare, 'b').errors).toEqual([
      expect.objectContaining({
        file: expect.stringMatching(/b[\\/]pack\.yaml$/),
        path: 'augment.a.w.props.owner.default',
      }),
    ])
  })

  it('flattens extends: bases in order, then own props; an override keeps its place', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          'records:\n  A: { props: { x: { type: string }, y: { type: string } } }\n  B: { props: { y: { type: integer }, z: { type: string } } }\nkinds:\n  k:\n    extends: [A, B]\n    props:\n      x: { type: boolean }\n      w: { type: string }\n',
        ),
      },
      'a',
    )
    expect(r.errors).toEqual([])
    const props = r.ir!.kinds['a.k']!.props
    expect(Object.keys(props)).toEqual(['x', 'y', 'z', 'w'])
    expect(props.x).toEqual({ type: 'boolean' })
    expect(props.y).toEqual({ type: 'integer' })
  })

  it('applies augment across packs, to the record and every kind that extends it', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          'records:\n  D: { props: { t: { type: string } } }\nkinds:\n  k: { extends: D, props: { id: { type: string } } }\n',
        ),
        'b/pack.yaml': head(
          'b',
          "requires: { a: '^0.1' }\naugment:\n  D: { props: { owner: { type: string } } }\n",
        ),
      },
      'b',
    )
    expect(r.errors).toEqual([])
    // Added to D, so it comes with D: before the kind's own props.
    expect(Object.keys(r.ir!.kinds['a.k']!.props)).toEqual(['t', 'b.owner', 'id'])
    expect(Object.keys((r.ir!.types['a.D'] as { props: object }).props)).toEqual(['t', 'b.owner'])
  })

  it.each([
    [
      'an augment of a kind and the record it extends',
      "requires: { a: '^0.1' }\naugment:\n  a.D: { props: { t: { type: string } } }\n  a.j: { props: { t: { type: string } } }\n",
      'augment.a.j.props.t',
      "'a.j' already has 'b.t' from a record it extends",
    ],
    [
      'an extends cycle',
      'records:\n  X: { extends: Y, props: {} }\n  Y: { extends: X, props: {} }\n',
      'records.X.extends',
      'extends cycle: b.X -> b.Y -> b.X',
    ],
    [
      'extends of an alias',
      'aliases:\n  S: { type: string }\nkinds:\n  m: { extends: S, props: {} }\n',
      'kinds.m.extends.0',
      "'b.S' is not a record",
    ],
    [
      'a constraint that does not fit',
      'kinds:\n  m: { props: { p: { type: integer, pattern: x } } }\n',
      'kinds.m.props.p',
      "'pattern' applies to a string, not a number",
    ],
    [
      'a bad pattern',
      'kinds:\n  m: { props: { p: { type: string, pattern: "(" } } }\n',
      'kinds.m.props.p',
      /^invalid pattern/,
    ],
    [
      'a bad default',
      'kinds:\n  m: { props: { p: { type: integer, default: x } } }\n',
      'kinds.m.props.p.default',
      'invalid default: must be an integer',
    ],
    [
      'a rule on an unknown prop',
      'kinds:\n  m: { props: { q: { type: integer } }, rules: [{ requiredWhen: { prop: p, where: { q: 1 } } }] }\n',
      'kinds.m.rules.0.requiredWhen',
      "'p' is not a property of b.m",
    ],
    [
      'matchesWhen with a constraint that does not fit',
      'kinds:\n  m: { props: { p: { type: string } }, rules: [{ matchesWhen: { prop: p, where: { p: a }, spec: { type: string, minimum: 1 } } }] }\n',
      'kinds.m.rules.0.matchesWhen.spec',
      "'minimum' applies to a number, not a string",
    ],
    [
      'forbiddenWhen on a defaulted prop',
      'kinds:\n  m: { props: { s: { type: string }, f: { type: boolean, default: false } }, rules: [{ forbiddenWhen: { prop: f, where: { s: a } } }] }\n',
      'kinds.m.rules.0.forbiddenWhen',
      "'f' has a default, so it is always present; forbiddenWhen cannot test it",
    ],
    [
      'matchesWhen with a spec of another shape',
      'kinds:\n  m: { props: { s: { type: string }, l: { list: { type: string } } }, rules: [{ matchesWhen: { prop: l, where: { s: a }, spec: { ref: m } } }] }\n',
      'kinds.m.rules.0.matchesWhen',
      "its spec is a string, but 'l' is a list; it can never hold",
    ],
    [
      'contains on a scalar',
      'kinds:\n  m: { props: { p: { type: string } }, rules: [{ contains: { prop: p, pattern: x } }] }\n',
      'kinds.m.rules.0.contains',
      "'p' is not a list",
    ],
    [
      'a kind whose TypeScript name is taken',
      'aliases:\n  M: { type: string }\nkinds:\n  m: { props: {} }\n',
      'kinds.m',
      "its TypeScript name 'M' is also aliases.M",
    ],
    [
      'a type and an enum of one name',
      'aliases:\n  S: { type: string }\nenums:\n  S: [a]\n',
      'enums.S',
      "its TypeScript name 'S' is also aliases.S",
    ],
    [
      'a relation whose props type is taken',
      'records:\n  LinksProps: { props: {} }\nkinds:\n  m: { props: {} }\nrelations:\n  links: { from: m, to: m }\n',
      'relations.links',
      "its TypeScript name 'LinksProps' is also records.LinksProps",
    ],
    [
      'a name types.ts declares',
      'records:\n  Kinds: { props: {} }\n',
      'records.Kinds',
      "its TypeScript name 'Kinds' is also a name types.ts declares",
    ],
    [
      'an alias cycle',
      'aliases:\n  A: { type: B }\n  B: { type: A }\n',
      'aliases.A',
      'alias cycle: b.A -> b.B -> b.A',
    ],
  ])('reports %s', (_, yaml, path, message) => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          'records:\n  D: { props: {} }\nkinds:\n  k: { props: { t: { type: string } } }\n  j: { extends: D, props: {} }\n',
        ),
        'b/pack.yaml': head('b', yaml),
      },
      'b',
    )
    expect(r.errors).toEqual([
      {
        file: expect.stringMatching(/b[\\/]pack\.yaml$/),
        path,
        message: expect.stringMatching(message),
      },
    ])
  })
})
