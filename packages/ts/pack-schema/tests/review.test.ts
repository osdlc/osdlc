// One test per bug PR #4069's review found, each with the input that reproduced it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  compile,
  createValidator,
  emitJsonSchema,
  loadPack,
} from '../src/index.ts'
import { generate } from '../src/build.ts'
import { SPEC_CONSTRAINTS } from '../src/format.ts'
import { CONSTRAINT_BASE } from '../src/pack.ts'
import { ajv, FIXTURES, loadTree, PATHS, tree } from './helpers.ts'

const head = (id: string, more = '') => `pack: ${id}\nversion: 0.1.0\n${more}`
const errorsOf = (files: Record<string, string>, id: string) =>
  loadTree(files, id).errors.map((e) => [e.path, e.message])

describe('compile', () => {
  it("checks a rule's where values against the prop", () => {
    const yaml = head(
      'a',
      "enums:\n  E: [x, y]\nkinds:\n  k:\n    props: { e: { enum: E }, n: { type: integer }, f: { type: string } }\n    rules:\n      - requiredWhen: { prop: f, where: { e: z } }\n      - requiredWhen: { prop: f, where: { n: '3' } }\n",
    )
    expect(errorsOf({ 'a/pack.yaml': yaml }, 'a')).toEqual([
      ['kinds.k.rules.0.requiredWhen.where.e', '"z" must be one of x, y'],
      ['kinds.k.rules.1.requiredWhen.where.n', '"3" must be an integer'],
    ])
  })

  it('keys an augmented prop by its pack, so a kind may declare the same name', () => {
    const files = {
      'b/pack.yaml': head('b', 'records:\n  Doc: { props: { title: { type: string } } }\n'),
      'x/pack.yaml': head(
        'x',
        "requires: { b: '*' }\naugment:\n  b.Doc: { props: { slack: { type: integer, required: true } } }\n",
      ),
      'a/pack.yaml': head(
        'a',
        "requires: { b: '*', x: '*' }\nkinds:\n  team: { extends: b.Doc, props: { slack: { type: string } } }\n",
      ),
    }
    const { ir, errors } = loadTree(files, 'a')
    expect(errors).toEqual([])
    expect(Object.keys(ir!.kinds['a.team']!.props)).toEqual(['title', 'x.slack', 'slack'])
  })

  it('rejects an augment target given twice', () => {
    const files = {
      'b/pack.yaml': head('b', 'records:\n  Doc: { props: { title: { type: string } } }\n'),
      'a/pack.yaml': head(
        'a',
        "requires: { b: '*' }\naugment:\n  Doc: { props: { p1: { type: string } } }\n  b.Doc: { props: { p2: { type: string } } }\n",
      ),
    }
    expect(errorsOf(files, 'a')).toEqual([
      ['augment.b.Doc', "augments 'b.Doc' a second time; give it one entry"],
    ])
  })

  it.each([
    ['a top-level alternation', '^A-\\d+$|^B-\\d+$'],
    ['no anchors', 'T-\\d+'],
    ['an escaped closing $', '^T-\\d+\\$'],
  ])('rejects a ref to a kind whose id pattern has %s', (_, id) => {
    const yaml = head(
      'a',
      `kinds:\n  t: { props: { id: { type: string, pattern: '${id}' } } }\n  k: { props: { r: { ref: t } } }\n`,
    )
    const errors = errorsOf({ 'a/pack.yaml': yaml }, 'a')
    expect(errors).toEqual([
      ['kinds.k.props.r', expect.stringContaining("a ref to 'a.t' needs its id pattern")],
    ])
  })

  it('embeds an id pattern with alternation inside a group, under wikilink', () => {
    const yaml = head(
      'a',
      "kinds:\n  t: { props: { id: { type: string, pattern: '^(?:A|B)-\\d+$' } } }\n  k: { props: { r: { ref: t } }, document: { links: wikilink } }\n",
    )
    const { ir, errors } = loadTree({ 'a/pack.yaml': yaml }, 'a')
    expect(errors).toEqual([])
    const validate = createValidator(ir!)
    const check = ajv().compile(emitJsonSchema(ir!, 'k'))
    for (const [r, ok] of [
      ['[[A-1]]', true],
      ['[[B-2-a-slug]]', true],
      ['[[C-1]]', false],
      ['A-1', false],
    ] as const) {
      expect(validate('k', { r }).ok).toBe(ok)
      expect(check({ r })).toBe(ok)
    }
  })

  it('rejects pattern on a ref', () => {
    const yaml = head(
      'a',
      "kinds:\n  t: { props: { id: { type: string, pattern: '^T-\\d+$' } } }\n  k: { props: { r: { ref: t, pattern: '^T-1' } } }\n",
    )
    expect(errorsOf({ 'a/pack.yaml': yaml }, 'a')).toEqual([
      ['kinds.k.props.r', "'pattern' applies to a string, not a ref"],
    ])
  })

  it('rejects contains with min over max', () => {
    const yaml = head(
      'a',
      'kinds:\n  k:\n    props: { t: { list: { type: string } } }\n    rules: [{ contains: { prop: t, pattern: x, min: 2, max: 1 } }]\n',
    )
    expect(errorsOf({ 'a/pack.yaml': yaml }, 'a')).toEqual([
      ['kinds.k.rules.0.contains', 'min 2 is more than max 1; it can never hold'],
    ])
  })

  it('rejects one pack given twice at one version with different declarations', () => {
    const a = loadTree({ 'a/pack.yaml': head('a') }, 'a').pack!
    const stale = { ...a, description: 'stale' }
    expect(compile([a, stale]).errors).toEqual([
      expect.objectContaining({ message: expect.stringContaining('given twice at 0.1.0') }),
    ])
    expect(compile([a, structuredClone(a)]).errors).toEqual([])
  })
})

describe('loadPack', () => {
  it('rejects a path that holds a different pack', () => {
    const files = {
      'other/pack.yaml': head('other'),
      'a/pack.yaml': head('a', "requires: { base: '*' }\n"),
    }
    const root = tree(files)
    const r = loadPack(join(root, 'a'), { paths: { base: join(root, 'other') } })
    expect(r.errors.map((e) => [e.path, e.message])).toEqual([
      ['requires.base', `found pack 'other' at ${join(root, 'other')}, where 'base' is required`],
    ])
  })
})

describe('validate', () => {
  it("resolves a bound pack's own kind first when another pack shares its name", () => {
    const files = {
      'b/pack.yaml': head(
        'b',
        'kinds:\n  note: { props: { b: { type: string, required: true } } }\n',
      ),
      'a/pack.yaml': head(
        'a',
        "requires: { b: '*' }\nkinds:\n  note: { props: { a: { type: string, required: true } } }\n",
      ),
    }
    const { ir } = loadTree(files, 'a')
    expect(createValidator(ir!, { pack: 'a' })('note', { a: 'x' }).ok).toBe(true)
    expect(createValidator(ir!)('note', { a: 'x' }).issues[0]!.rule).toBe('kind')
  })

  it('treats items that differ only in key order as equal under unique, as ajv does', () => {
    const yaml = head(
      'a',
      'kinds:\n  k: { props: { l: { list: { map: { type: integer } }, unique: true } } }\n',
    )
    const { ir } = loadTree({ 'a/pack.yaml': yaml }, 'a')
    const value = {
      l: [
        { a: 1, b: 2 },
        { b: 2, a: 1 },
      ],
    }
    expect(createValidator(ir!)('k', value).issues.map((i) => i.rule)).toEqual(['unique'])
    expect(ajv().compile(emitJsonSchema(ir!, 'k'))(value)).toBe(false)
  })
})

describe('generated modules', () => {
  it('do not depend on how a required pack was found', () => {
    const byPath = generate(PATHS.acme, { paths: { base: PATHS.base } })
    const byResolver = generate(PATHS.acme, {
      resolve: () => join(FIXTURES, 'base', 'generated', 'pack.json'),
    })
    expect(byPath.errors).toEqual([])
    expect(byResolver.files).toEqual(byPath.files)
  })

  it('keep the data in packs.ts, with no runtime import of the harness', () => {
    const packs = readFileSync(join(PATHS.acme, 'generated', 'packs.ts'), 'utf8')
    expect(packs).toContain("import type { Pack } from '@osdlc/pack-schema'")
    expect(packs).not.toMatch(/import \{[^}]*\} from '@osdlc\/pack-schema'/)
    expect(packs).toContain("from '@osdlc/pack-base/packs'")
  })
})

describe('the format', () => {
  it('declares in zod exactly the constraints CONSTRAINT_BASE lists', () => {
    expect(Object.keys(SPEC_CONSTRAINTS).sort()).toEqual(Object.keys(CONSTRAINT_BASE).sort())
  })
})

describe('compile, more', () => {
  it('rejects extends of a kind in a hand-built pack', () => {
    const a = loadTree(
      { 'a/pack.yaml': head('a', 'kinds:\n  k: { props: {} }\n  j: { props: {} }\n') },
      'a',
    ).pack!
    const pack = structuredClone(a)
    pack.kinds.j!.extends = ['a.k']
    expect(compile([pack]).errors.map((e) => [e.path, e.message])).toEqual([
      ['kinds.j.extends.0', "'a.k' is not a record"],
    ])
  })
})
