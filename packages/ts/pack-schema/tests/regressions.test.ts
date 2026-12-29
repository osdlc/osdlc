// One test per bug, each with the input that reproduced it.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { emitZod } from '../src/emit/zod.ts'
import {
  build,
  buildCorpus,
  compile,
  createValidator,
  emitCorpusProfile,
  emitJsonSchema,
  emitTypes,
  loadPack,
  type Ir,
} from '../src/index.ts'
import { ajv, loadTree, tree } from './helpers.ts'

const head = (id: string, more = '') => `pack: ${id}\nversion: 0.1.0\n${more}`
const one = (yaml: string) => loadTree({ 'a/pack.yaml': head('a', yaml) }, 'a')
const irOf = (yaml: string): Ir => {
  const r = one(yaml)
  expect(r.errors).toEqual([])
  return r.ir!
}
const brief = (errors: { path: string; message: string }[]) =>
  errors.map((e) => [e.path, e.message])

/** Whether each reader accepts `value`: the validator, the JSON Schema through ajv, zod. */
const readers = (ir: Ir, kind: string, value: unknown) => ({
  validator: createValidator(ir)(kind, value).ok,
  schema: ajv().compile(emitJsonSchema(ir, kind))(value),
  zod: emitZod(ir, kind).safeParse(value).success,
})
const all = (ok: boolean) => ({ validator: ok, schema: ok, zod: ok })

/** What TypeScript reports for a module's source. */
function diagnose(source: string): string[] {
  const file = join(mkdtempSync(join(tmpdir(), 'pack-schema-')), 'types.ts')
  writeFileSync(file, source)
  const program = ts.createProgram([file], { strict: true, noEmit: true, types: [] })
  const own = program.getSourceFile(file) // the lib files are not under test
  return [...program.getSyntacticDiagnostics(own), ...program.getSemanticDiagnostics(own)].map(
    (d) => ts.flattenDiagnosticMessageText(d.messageText, ' '),
  )
}

describe('an error names the file its declaration was read from', () => {
  const files = (include: string, main = '') => ({
    'a/pack.yaml': head('a', `include: [more.yaml]\n${main}`),
    'a/more.yaml': include,
  })
  const where = (r: ReturnType<typeof loadTree>, root = r.errors[0]!.file) =>
    r.errors.map((e) => [relative(join(root, '..'), e.file), e.path])

  it.each([
    ['a kind', 'kinds:\n  k: { props: { p: { type: Nope } } }\n', 'kinds.k.props.p.type'],
    ['a record', 'records:\n  R: { props: { p: { type: Nope } } }\n', 'records.R.props.p.type'],
    ['an alias', 'aliases:\n  A: { type: Nope }\n', 'aliases.A.type'],
    ['a relation', 'relations:\n  r: { from: nope, to: "*" }\n', 'relations.r.from.0'],
    ['an augment', 'augment:\n  Nope: { props: {} }\n', 'augment.Nope'],
  ])('an unknown name in %s of an included file', (_, yaml, path) => {
    expect(where(loadTree(files(yaml), 'a'))).toEqual([['more.yaml', path]])
  })

  it('and goes back to pack.yaml for the next declaration', () => {
    const r = loadTree(
      files(
        'records:\n  R: { props: { p: { type: Nope } } }\n',
        'kinds:\n  k: { props: { p: { type: Nope } } }\n',
      ),
      'a',
    )
    expect(where(r)).toEqual([
      ['more.yaml', 'records.R.props.p.type'],
      ['pack.yaml', 'kinds.k.props.p.type'],
    ])
  })

  it('an enum of an included file whose TypeScript name is taken', () => {
    const r = loadTree(files('enums:\n  S: [x]\n', 'aliases:\n  S: { type: string }\n'), 'a')
    expect(where(r)).toEqual([['more.yaml', 'enums.S']])
  })

  it('a pack read from its pack.json', () => {
    const pack = structuredClone(one('kinds:\n  k: { props: { p: { type: string } } }\n').pack!)
    pack.kinds.k!.props.p!.minimum = 1
    const file = join(tree({ 'a/pack.json': JSON.stringify(pack) }), 'a', 'pack.json')
    expect(compile(loadPack(file).packs).errors.map((e) => e.file)).toEqual([file])
  })
})

describe('loadPack', () => {
  it('reads a file that two include globs match once', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head('a', 'include: [kinds/*.yaml, kinds/k.yaml]\n'),
        'a/kinds/k.yaml': 'kinds:\n  k: { props: {} }\n',
      },
      'a',
    )
    expect(r.errors).toEqual([])
    expect(Object.keys(r.pack!.kinds)).toEqual(['k'])
  })

  it('refuses a pack.json whose id is not a pack id', () => {
    const pack = { ...one('').pack!, pack: '../a' }
    const file = join(tree({ 'a/pack.json': JSON.stringify(pack) }), 'a', 'pack.json')
    expect(brief(loadPack(file).errors)).toEqual([['pack', 'not a valid pack name']])
  })
})

describe('compile returns errors and does not throw', () => {
  it('for a default or a where value of a prop whose pattern does not compile', () => {
    const r = one(
      "kinds:\n  k:\n    props: { p: { type: string, pattern: '(', default: x }, q: { type: string } }\n    rules: [{ requiredWhen: { prop: q, where: { p: x } } }]\n",
    )
    expect(brief(r.errors)).toEqual([
      ['kinds.k.props.p', expect.stringContaining('invalid pattern')],
      ['kinds.k.props.p.default', expect.stringContaining('invalid default: cannot be checked')],
      ['kinds.k.rules.0.requiredWhen.where.p', expect.stringContaining('cannot be checked')],
    ])
  })

  it('for a record whose default contains itself without end', () => {
    const r = one('records:\n  N: { props: { n: { type: N, default: {} } } }\n')
    expect(brief(r.errors)).toEqual([
      ['records.N.props.n.default', expect.stringContaining('cannot be checked')],
    ])
  })

  it('for a ref that stores a relation of a pack that was not given', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          "kinds:\n  box: { props: {} }\nrelations:\n  inside: { from: '*', to: '*' }\n",
        ),
        'b/pack.yaml': head(
          'b',
          'requires: { a: ^0.1.0 }\nkinds:\n  item: { props: { up: { ref: a.box, relation: a.inside } } }\n',
        ),
      },
      'b',
    )
    expect(brief(compile([r.pack!]).errors)).toEqual([
      ['requires.a', "requires 'a', which is not loaded"],
      ['kinds.item.props.up', "unknown kind 'a.box'"],
    ])
  })
})

describe('rules', () => {
  it('that two bases inherit from one record hold once', () => {
    const ir = irOf(
      'records:\n  Base: { props: { s: { type: string }, c: { type: string } }, rules: [{ requiredWhen: { prop: c, where: { s: x } } }] }\n  L: { extends: Base }\n  R: { extends: Base }\nkinds:\n  k: { extends: [L, R], props: {} }\n',
    )
    expect(createValidator(ir)('k', { s: 'x' }).issues).toHaveLength(1)
    expect(emitJsonSchema(ir, 'k').allOf).toHaveLength(1)
    expect(() => emitZod(ir, 'k', { rules: { 'requiredWhen:c': () => {} } })).not.toThrow()
  })

  it('may ask what a list named by an alias contains', () => {
    const ir = irOf(
      'aliases:\n  Tags: { list: { type: string } }\nkinds:\n  k: { props: { t: { type: Tags } }, rules: [{ contains: { prop: t, pattern: ^a } }] }\n',
    )
    expect(readers(ir, 'k', { t: ['a'] })).toEqual(all(true))
    expect(readers(ir, 'k', { t: ['b'] })).toEqual(all(false))
  })

  it.each([
    ['a nullable list', '{ list: { type: string }, nullable: true }'],
    ['a nullable alias of a list', '{ type: Tags }'],
  ])('let null pass a contains on %s, in every reader', (_, prop) => {
    const ir = irOf(
      `aliases:\n  Tags: { list: { type: string }, nullable: true }\nkinds:\n  k: { props: { t: ${prop} }, rules: [{ contains: { prop: t, pattern: ^a } }] }\n`,
    )
    expect(readers(ir, 'k', { t: null })).toEqual(all(true))
    expect(readers(ir, 'k', { t: ['a'] })).toEqual(all(true))
    expect(readers(ir, 'k', { t: ['b'] })).toEqual(all(false))
  })

  it('of a record may compare a ref in the encoding of the kinds that extend it', () => {
    const ir = irOf(
      `records:\n  D: { props: { up: { ref: t }, c: { type: string } }, rules: [{ requiredWhen: { prop: c, where: { up: '[[T-1]]' } } }] }\nkinds:\n  t: { props: { id: { type: string, pattern: '^T-[0-9]$' } } }\n  k: { extends: D, props: {}, document: { links: wikilink } }\n`,
    )
    expect(readers(ir, 'k', { up: '[[T-1]]' })).toEqual(all(false))
    expect(readers(ir, 'k', { up: '[[T-2]]' })).toEqual(all(true))
  })

  it('of a record may not compare a ref with what is a ref in no encoding', () => {
    const r = one(
      "records:\n  D: { props: { up: { ref: t }, c: { type: string } }, rules: [{ requiredWhen: { prop: c, where: { up: [T-1, '[[T-1]]', 'T 1', 5] } } }] }\nkinds:\n  t: { props: { id: { type: string, pattern: '^T-[0-9]$' } } }\n",
    )
    const at = 'records.D.rules.0.requiredWhen.where.up'
    expect(brief(r.errors)).toEqual([
      [at, expect.stringMatching(/^"T 1" must be a ref/)],
      [at, expect.stringMatching(/^5 must be a ref/)],
    ])
  })
})

describe('an inherited rule on a prop declared anew', () => {
  const rule = {
    forbiddenWhen: '{ forbiddenWhen: { prop: c, where: { s: open } } }',
    allowedWhen: '{ allowedWhen: { prop: c, where: { s: closed } } }',
    matchesWhen:
      "{ matchesWhen: { prop: c, where: { s: open }, spec: { type: string, pattern: '^y' } } }",
  }
  const base = (r: string, name = 'R') =>
    `  ${name}: { props: { s: { type: string }, c: { type: string } }, rules: [${r}] }\n`
  const defaulted = (kind: string) =>
    `rules.0 of a.R: 'c' has a default, so it is always present; ${kind} cannot test it`

  it.each(Object.entries(rule))('is refused when the prop gains a default: %s', (kind, r) => {
    const yaml = `records:\n${base(r)}kinds:\n  k: { extends: R, props: { c: { type: string, default: x } } }\n`
    expect(brief(one(yaml).errors)).toEqual([['kinds.k.props.c', defaulted(kind)]])
  })

  it('is refused at `extends` when a later base gives the default', () => {
    const D = '  D: { props: { c: { type: string, default: x } } }\n'
    const kind = (bases: string) =>
      `records:\n${base(rule.forbiddenWhen)}${D}kinds:\n  k: { extends: [${bases}], props: {} }\n`
    expect(brief(one(kind('R, D')).errors)).toEqual([
      ['kinds.k.extends', defaulted('forbiddenWhen')],
    ])
    // An earlier base's default is replaced with the prop.
    const ir = irOf(kind('D, R'))
    expect(readers(ir, 'k', { s: 'open' })).toEqual(all(true))
    expect(readers(ir, 'k', { s: 'open', c: 'x' })).toEqual(all(false))
  })

  it('is refused once, where the default is, not in what extends that', () => {
    const yaml = `records:\n  Leaf: { extends: Mid, props: {} }\n${base(rule.forbiddenWhen)}  Mid: { extends: R, props: { c: { type: string, default: x } } }\nkinds:\n  k: { extends: Leaf, props: {} }\n`
    expect(brief(one(yaml).errors)).toEqual([['records.Mid.props.c', defaulted('forbiddenWhen')]])
  })

  it('is refused for each rule on the prop, named where it is declared', () => {
    const rules = [rule.matchesWhen, rule.matchesWhen.replace('open', 'closed')].join(', ')
    const yaml = `records:\n${base(rules)}  Mid: { extends: R, props: {} }\nkinds:\n  k: { extends: Mid, props: { c: { type: string, default: x } } }\n`
    const message = defaulted('matchesWhen')
    expect(brief(one(yaml).errors)).toEqual([
      ['kinds.k.props.c', message],
      ['kinds.k.props.c', message.replace('rules.0', 'rules.1')],
    ])
  })

  it('is refused at `document.type` when that gives the prop', () => {
    const yaml =
      'records:\n  R: { props: { type: { list: { type: string } } }, rules: [{ contains: { prop: type, pattern: ^a } }] }\nkinds:\n  k: { extends: R, props: {}, document: { type: adr } }\n'
    expect(brief(one(yaml).errors)).toEqual([
      ['kinds.k.document.type', "rules.0 of a.R: 'type' is not a list"],
    ])
  })

  it('is refused in the file and pack of the new declaration', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head('a', `records:\n${base(rule.forbiddenWhen)}`),
        'b/pack.yaml': head('b', "requires: { a: '*' }\ninclude: [more.yaml]\n"),
        'b/more.yaml':
          'kinds:\n  k: { extends: a.R, props: { c: { type: string, default: x } } }\n',
      },
      'b',
    )
    expect(brief(r.errors)).toEqual([['kinds.k.props.c', defaulted('forbiddenWhen')]])
    expect(r.errors[0]!.file).toMatch(/more\.yaml$/)
  })

  it('is refused when the prop is no longer the shape the rule reads', () => {
    const matches = `records:\n${base(rule.matchesWhen)}kinds:\n  k: { extends: R, props: { c: { type: integer } } }\n`
    expect(brief(one(matches).errors)).toEqual([
      [
        'kinds.k.props.c',
        "rules.0 of a.R: its spec is a string, but 'c' is a number; it can never hold",
      ],
    ])
    const contains =
      'records:\n  R: { props: { t: { list: { type: string } } }, rules: [{ contains: { prop: t, pattern: ^a } }] }\nkinds:\n  k: { extends: R, props: { t: { type: string } } }\n'
    expect(brief(one(contains).errors)).toEqual([
      ['kinds.k.props.t', "rules.0 of a.R: 't' is not a list"],
    ])
  })

  it('holds when the prop is narrowed, or is one requiredWhen names and gains a default', () => {
    const narrowed = irOf(
      `records:\n${base(rule.forbiddenWhen)}kinds:\n  k: { extends: R, props: { s: { enum: [closed, done] }, c: { enum: [x, y] } } }\n`,
    )
    expect(readers(narrowed, 'k', { s: 'closed', c: 'x' })).toEqual(all(true))
    const required = irOf(
      `records:\n${base('{ requiredWhen: { prop: c, where: { s: open } } }')}kinds:\n  k: { extends: R, props: { c: { type: string, default: x } } }\n`,
    )
    expect(createValidator(required)('k', { s: 'open' }).value).toEqual({ s: 'open', c: 'x' })
  })
})

describe('a rule and a prop with a default', () => {
  const kind = (props: string, rule: string) =>
    irOf(`kinds:\n  k: { props: { ${props} }, rules: [${rule}] }\n`)
  const state = 's: { type: string, default: open }, c: { type: string }'

  it.each([
    // The default meets the condition, so a value that leaves `s` out does too.
    ['requiredWhen', '{ prop: c, where: { s: open } }', {}, false],
    ['requiredWhen', '{ prop: c, where: { s: [open, held] } }', {}, false],
    ['requiredWhen', '{ prop: c, where: { s: open } }', { s: 'closed' }, true],
    ['allowedWhen', '{ prop: c, where: { s: open } }', { c: 'x' }, true],
    ['forbiddenWhen', '{ prop: c, where: { s: open } }', { c: 'x' }, false],
    ['matchesWhen', '{ prop: c, where: { s: open }, spec: { const: y } }', { c: 'x' }, false],
    // The default does not meet it.
    ['requiredWhen', '{ prop: c, where: { s: closed } }', {}, true],
    ['requiredWhen', '{ prop: c, where: { s: closed } }', { s: 'closed' }, false],
    ['allowedWhen', '{ prop: c, where: { s: closed } }', { c: 'x' }, false],
    ['forbiddenWhen', '{ prop: c, where: { s: closed } }', { c: 'x' }, true],
  ])('read one value alike in every reader: %s %s on %j', (name, body, value, ok) => {
    expect(readers(kind(state, `{ ${name}: ${body} }`), 'k', value)).toEqual(all(ok))
  })

  it('requires nothing of a value that leaves out a prop its default fills', () => {
    const ir = kind(
      's: { type: string }, c: { type: string, default: x }',
      '{ requiredWhen: { prop: c, where: { s: open } } }',
    )
    expect(readers(ir, 'k', { s: 'open' })).toEqual(all(true))
  })

  it('read alike in a corpus profile, whose schema has no `default`', () => {
    const ir = kind(state, '{ requiredWhen: { prop: c, where: { s: open } } }')
    const schema = ajv().compile(emitJsonSchema(ir, 'k', { defaults: false }))
    expect([schema({}), schema({ c: 'x' })]).toEqual([false, true])
  })

  it.each(['[]', '[b, b]'])('is refused when the default %s fails a contains', (list) => {
    const t = `t: { list: { type: string }, default: ${list} }`
    const contains = '{ contains: { prop: t, pattern: ^a } }'
    const message =
      "the default of 't' fails it: must contain at least 1 item(s) matching ^a; found 0"
    expect(brief(one(`kinds:\n  k: { props: { ${t} }, rules: [${contains}] }\n`).errors)).toEqual([
      ['kinds.k.rules.0.contains', message],
    ])
    const inherited = `records:\n  R: { props: { t: { list: { type: string } } }, rules: [${contains}] }\nkinds:\n  k: { extends: R, props: { ${t} } }\n`
    expect(brief(one(inherited).errors)).toEqual([
      ['kinds.k.props.t', `rules.0 of a.R: ${message}`],
    ])
  })

  it('compiles when the default holds a contains, or is null', () => {
    const contains = '{ contains: { prop: t, pattern: ^a } }'
    for (const t of [
      '{ list: { type: string }, default: [a] }',
      '{ list: { type: string }, nullable: true, default: null }',
    ])
      expect(readers(kind(`t: ${t}`, contains), 'k', {})).toEqual(all(true))
  })
})

describe('the validator does not read what an object has from its prototype', () => {
  it('so a __proto__ key does not stand in for a required prop', () => {
    const ir = irOf(
      'kinds:\n  k: { props: { s: { type: string }, c: { type: string } }, rules: [{ requiredWhen: { prop: c, where: { s: x } } }] }\n',
    )
    const value: unknown = JSON.parse('{ "s": "x", "__proto__": { "c": "y" } }')
    expect(readers(ir, 'k', value)).toEqual(all(false))
    const out = createValidator(ir)('k', value).value as object
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.keys(out)).toEqual(['s', '__proto__'])
  })

  it('so an absent prop named as one of Object.prototype is absent', () => {
    const ir = irOf(
      'kinds:\n  k: { props: { constructor: { type: string }, id: { type: string } }, rules: [{ forbiddenWhen: { prop: constructor, where: { id: x } } }] }\n',
    )
    const validate = createValidator(ir)
    expect(validate('k', { id: 'x' })).toEqual({ ok: true, value: { id: 'x' }, issues: [] })
    // zod and ajv both take the function every object inherits for the prop; the README says so.
    expect(readers(ir, 'k', { id: 'x' })).toEqual({ validator: true, schema: false, zod: false })
    expect(validate('k', { id: 'x', constructor: 'c' }).issues.map((i) => i.rule)).toEqual([
      'forbiddenWhen',
    ])
  })
})

describe('an alias that contains itself', () => {
  const TREE = 'aliases:\n  Tree: { map: { type: Tree } }\n'
  const kind = 'kinds:\n  k: { props: { t: { type: Tree } } }\n'

  it('reads the same in every reader', () => {
    const ir = irOf(TREE + kind)
    expect(readers(ir, 'k', { t: { a: { b: {} } } })).toEqual(all(true))
    expect(readers(ir, 'k', { t: { a: { b: 3 } } })).toEqual(all(false))
  })

  it.each([
    ['itself', TREE],
    ['another', 'aliases:\n  Tree: { map: { type: Leaf } }\n  Leaf: { map: { type: Tree } }\n'],
    ['itself in a list and a map', 'aliases:\n  Tree: { list: { map: { type: Tree } } }\n'],
    ['itself in a map and a list', 'aliases:\n  Tree: { map: { list: { type: Tree } } }\n'],
    [
      'another that lists it',
      'aliases:\n  Tree: { map: { type: Leaf } }\n  Leaf: { list: { type: Tree } }\n',
    ],
    ['itself as an item, or null', 'aliases:\n  Tree: { list: { type: Tree, nullable: true } }\n'],
  ])('is a type TypeScript accepts, when it names %s', (_, yaml) => {
    expect(diagnose(emitTypes(irOf(yaml), 'a'))).toEqual([])
  })

  it('is written inline once in the types of another pack', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head('a', TREE),
        'b/pack.yaml': head(
          'b',
          'requires: { a: ^0.1.0 }\nkinds:\n  k: { props: { t: { type: a.Tree } } }\n',
        ),
      },
      'b',
    )
    expect(r.errors).toEqual([])
    expect(emitTypes(r.ir!, 'b')).toContain('  t?: Record<string, unknown>\n')
  })
})

describe('an alias of a list of the record that holds it', () => {
  it('is written inline in the types of another pack down to the record', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          'aliases:\n  Kids: { list: { type: Node } }\nrecords:\n  Node: { props: { kids: { type: Kids } } }\n',
        ),
        'b/pack.yaml': head(
          'b',
          'requires: { a: ^0.1.0 }\nkinds:\n  k: { props: { t: { type: a.Kids } } }\n',
        ),
      },
      'b',
    )
    expect(emitTypes(r.ir!, 'b')).toContain('  t?: Array<{ kids?: unknown[] }>\n')
  })
})

describe('emitTypes writes source TypeScript accepts', () => {
  it('when a kind or record is named Record or Array', () => {
    const yaml =
      'records:\n  Array: { props: {} }\nkinds:\n  record: { props: { m: { map: { type: string } }, l: { list: { enum: [a, b] } } } }\n'
    expect(diagnose(emitTypes(irOf(yaml), 'a'))).toEqual([])
  })

  it('when a value holds a line break, a quote or a backslash', () => {
    const source = emitTypes(irOf(`enums:\n  E: ["a\\nb", "it's", 'say "x"', 'c\\"d']\n`), 'a')
    expect(diagnose(source)).toEqual([])
    expect(source).toContain(`export type E = 'a\\nb' | 'it\\'s' | 'say "x"' | 'c\\\\"d'\n`)
  })
})

describe('emitZod', () => {
  it('fills the defaults of a record inside a default, as the validator does', () => {
    const ir = irOf(
      'records:\n  R: { props: { x: { type: integer, default: 1 } } }\nkinds:\n  k: { props: { r: { type: R, default: {} } } }\n',
    )
    expect(emitZod(ir, 'k').parse({})).toEqual({ r: { x: 1 } })
    expect(emitZod(ir, 'k').parse({})).toEqual(createValidator(ir)('k', {}).value)
    expect(emitZod(ir, 'k', { zodNative: true }).parse({})).toEqual({ r: {} })
  })

  it('leaves a default as written where the consumer replaces a type in it or the prop', () => {
    const ir = irOf(
      'records:\n  R: { props: { x: { type: integer, default: 1 } } }\n  S: { props: { r: { type: R, default: {} } } }\nkinds:\n  k: { props: { s: { type: S, default: {} } } }\n',
    )
    const types = { 'a.R': z.object({ y: z.string().optional() }) }
    expect(emitZod(ir, 'k').parse({})).toEqual({ s: { r: { x: 1 } } })
    expect(emitZod(ir, 'k', { types }).parse({})).toEqual({ s: {} })
    expect(emitZod(ir, 'k', { props: { s: (base) => base } }).parse({})).toEqual({ s: {} })
  })

  it('gives each parse its own copy of a default', () => {
    const ir = irOf(
      'kinds:\n  k: { props: { m: { map: { list: { type: string } }, default: { a: [] } } } }\n',
    )
    for (const schema of [emitZod(ir, 'k'), emitZod(ir, 'k', { zodNative: true })]) {
      ;(schema.parse({}) as { m: { a: string[] } }).m.a.push('x')
      expect(schema.parse({})).toEqual({ m: { a: [] } })
    }
  })
})

describe('build', () => {
  it('imports each required pack under a name of its own', () => {
    const ids = ['a-1', 'a1', 'b--c', 'my-pack']
    const root = tree({
      ...Object.fromEntries(ids.map((id) => [`${id}/pack.yaml`, head(id)])),
      'm/pack.yaml': head('m', `requires: { ${ids.map((id) => `${id}: '*'`).join(', ')} }\n`),
    })
    const paths = Object.fromEntries(ids.map((id) => [id, join(root, id)]))
    expect(build(join(root, 'm'), { paths }).errors).toEqual([])
    const source = readFileSync(join(root, 'm', 'generated', 'packs.ts'), 'utf8')
    expect(source).toContain('[...a_1Packs, ...a1Packs, ...b_CPacks, ...myPackPacks, pack]')
  })

  const KIND = 'kinds:\n  k: { props: {}, document: { type: k } }\n'
  const LINK = 'is a symbolic link, and a build would write through it'

  it('writes nothing through a symbolic link at a path it writes', () => {
    const root = tree({ 'a/pack.yaml': head('a', KIND), 'mine.txt': 'mine\n' })
    mkdirSync(join(root, 'a', 'generated'))
    const link = join(root, 'a', 'generated', 'types.ts')
    symlinkSync(join(root, 'mine.txt'), link)
    for (const check of [false, true])
      expect(build(join(root, 'a'), { check })).toEqual({
        files: [],
        errors: [{ file: link, path: '', message: LINK }],
      })
    expect(readFileSync(join(root, 'mine.txt'), 'utf8')).toBe('mine\n')
    expect(readdirSync(join(root, 'a', 'generated'))).toEqual(['types.ts'])
  })

  it('reports files missing on a check when a file stands where their folder goes', () => {
    const root = tree({
      'a/pack.yaml': head('a', KIND),
      'a/generated': '',
      'out/a.corpus-schema.md': '',
      'out/_schema': '',
    })
    const statuses = (r: ReturnType<typeof build>) => new Set(r.files.map((f) => f.status))
    expect(statuses(build(join(root, 'a'), { check: true }))).toEqual(new Set(['missing']))
    expect(buildCorpus(join(root, 'a'), join(root, 'out'), { check: true }).files).toContainEqual({
      path: '_schema/k/k.schema.json',
      status: 'missing',
    })
  })

  it('writes no profile through a type folder that is a symbolic link', () => {
    const root = tree({ 'a/pack.yaml': head('a', KIND), 'else/keep.txt': 'mine\n' })
    const target = join(root, 'b')
    mkdirSync(target)
    writeFileSync(join(target, 'a.corpus-schema.md'), 'root\n')
    mkdirSync(join(target, '_schema'))
    symlinkSync(join(root, 'else'), join(target, '_schema', 'k'))
    expect(buildCorpus(join(root, 'a'), target).errors).toEqual([
      { file: join(target, '_schema', 'k'), path: '', message: LINK },
    ])
    expect(readdirSync(join(root, 'else'))).toEqual(['keep.txt'])
  })

  it('refuses an output folder that is a link to nothing, or given with a trailing slash', () => {
    const root = tree({ 'a/pack.yaml': head('a', KIND), 'real/x.corpus-schema.md': '' })
    symlinkSync(join(root, 'nowhere'), join(root, 'dangling'))
    symlinkSync(join(root, 'real'), join(root, 'link'))
    symlinkSync(join(root, 'nowhere'), join(root, 'a', 'generated'))
    for (const out of [join(root, 'dangling'), `${join(root, 'link')}/`])
      expect(buildCorpus(join(root, 'a'), out).errors.map((e) => e.message)).toEqual([LINK])
    expect(build(join(root, 'a')).errors.map((e) => e.message)).toEqual([LINK])
    expect(existsSync(join(root, 'nowhere'))).toBe(false)
  })
})

describe('the corpus-schema profile', () => {
  it('is refused, not written outside its folder, when a document type is a path', () => {
    const root = tree({
      'd/a/pack.yaml': head('a', "kinds:\n  x: { props: {}, document: { type: '../../evil' } }\n"),
    })
    const dir = join(root, 'd', 'a')
    expect(buildCorpus(dir, join(root, 'd', 'out'))).toEqual({
      files: [],
      errors: [
        {
          file: dir,
          path: '',
          message:
            "a.x: '../../evil' is not a type folder name; give the kind a document.folder that is one",
        },
      ],
    })
    expect(readdirSync(root)).toEqual(['d'])
    expect(readdirSync(join(root, 'd'))).toEqual(['a'])
  })

  it.each(['_schema', '_references', 'node_modules', 'x.', 'a|b', 'a:b', 'a\u0085b'])(
    'is refused when a document type cannot be a type folder: %s',
    (type) => {
      const root = tree({
        'a/pack.yaml': head('a', `kinds:\n  x: { props: {}, document: { type: '${type}' } }\n`),
      })
      const r = buildCorpus(join(root, 'a'), join(root, 'out'))
      expect(r.errors.map((e) => e.message)).toEqual([
        expect.stringMatching(/^a\.x: .*; give the kind a document\.folder that is one$/),
      ])
      expect(readdirSync(root)).toEqual(['a'])
    },
  )

  it('does not look at the folder of a kind whose type it would not name', () => {
    const r = loadTree(
      {
        'c/pack.yaml': head(
          'c',
          "aliases:\n  DocRef: { ref: doc }\nkinds:\n  doc: { props: {}, document: { type: 'x/y' } }\n",
        ),
        'a/pack.yaml': head('a', "requires: { c: '*' }\naliases:\n  R: { type: c.DocRef }\n"),
        'b/pack.yaml': head(
          'b',
          "requires: { a: '*' }\nkinds:\n  k: { props: { r: { type: a.R } }, document: { type: k } }\n",
        ),
      },
      'b',
    )
    expect(r.errors).toEqual([])
    expect(emitCorpusProfile(r.ir!, 'b')['_schema/k/k.schema.json']).not.toContain('x-ref')
  })

  it('throws what the consumer’s parent option throws', () => {
    const root = tree({
      'a/pack.yaml': head('a'),
      'b/pack.yaml': head('b', "requires: { a: '*' }\n"),
    })
    const parent = () => {
      throw new TypeError('mine')
    }
    const paths = { a: join(root, 'a') }
    expect(() => buildCorpus(join(root, 'b'), join(root, 'out'), { paths, parent })).toThrow('mine')
  })

  it('takes a document type that is a path when the kind gives a folder', () => {
    const ir = irOf("kinds:\n  x: { props: {}, document: { type: 'a/b', folder: ab } }\n")
    expect(Object.keys(emitCorpusProfile(ir, 'a'))).toContain('_schema/ab/ab.schema.json')
  })

  it('reports two kinds that keep their documents in one folder as an error', () => {
    const root = tree({
      'a/pack.yaml': head(
        'a',
        'kinds:\n  x: { props: {}, document: { type: x, folder: f } }\n  y: { props: {}, document: { type: y, folder: f } }\n',
      ),
    })
    expect(brief(buildCorpus(join(root, 'a'), join(root, 'out')).errors)).toEqual([
      ['', 'a.x and a.y both keep their documents in f/'],
    ])
  })

  it('leaves the type out of the README row of a kind that has only a folder', () => {
    const ir = irOf('kinds:\n  x: { props: {}, document: { folder: f } }\n')
    expect(emitCorpusProfile(ir, 'a')['README.md']).toContain('| `f/` | `a.x` |  | any |')
  })
})
