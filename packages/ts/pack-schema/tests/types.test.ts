// The fixture packs' generated types.ts compile (typecheck covers tests/) and say what the
// packs declare. A failing expectation here is a typecheck error, not a test failure.
import { describe, expect, expectTypeOf, it } from 'vitest'
import { emitTypes } from '../src/index.ts'
import { loadTree } from './helpers.ts'
import type * as Acme from './fixtures/acme/generated/types.ts'
import type * as Base from './fixtures/base/generated/types.ts'
import { validate } from './fixtures/intent/generated/index.ts'
import type {
  Kinds,
  Principle,
  PrincipleState,
  Standard,
} from './fixtures/intent/generated/types.ts'

describe('emitTypes', () => {
  it('writes enums as unions, consts as literals and defaulted props as present', () => {
    expectTypeOf<PrincipleState>().toEqualTypeOf<
      'open/draft' | 'open/published' | 'closed/retired'
    >()
    expectTypeOf<Principle['type']>().toEqualTypeOf<'principle'>()
    expectTypeOf<Principle['state']>().toEqualTypeOf<PrincipleState>()
    expectTypeOf<Principle['tags']>().toEqualTypeOf<string[]>()
    expectTypeOf<Principle>().toHaveProperty('last_reviewed')
    expectTypeOf<Pick<Principle, 'last_reviewed'>>().toEqualTypeOf<{ last_reviewed?: string }>()
    expectTypeOf<Standard['applies_to']>().toEqualTypeOf<{ paths: string[] }>()
    expectTypeOf<Kinds>().toEqualTypeOf<{ principle: Principle; standard: Standard }>()
  })

  it('writes records, maps and relations', () => {
    expectTypeOf<Base.Package['loc']>().toEqualTypeOf<Base.LocStats | undefined>()
    expectTypeOf<Base.Package['scripts']>().toEqualTypeOf<Record<string, string> | undefined>()
    expectTypeOf<Base.Relations>().toEqualTypeOf<{ depends_on: Base.DependsOnProps }>()
    expectTypeOf<Base.DependsOnProps['scope']>().toEqualTypeOf<Base.Scope>()
    expectTypeOf<Base.Kind>().toEqualTypeOf<'package' | 'note'>()
    expectTypeOf<Base.Package['parent']>().toEqualTypeOf<string | null>()
  })

  it('writes another pack’s types inline', () => {
    expectTypeOf<Acme.Team['created']>().toEqualTypeOf<string>()
    expectTypeOf<Acme.Relation>().toEqualTypeOf<never>()
  })

  it('writes a self-referring record from another pack as unknown where it recurs', () => {
    const r = loadTree(
      {
        'a/pack.yaml':
          'pack: a\nversion: 0.1.0\nrecords:\n  Node: { props: { children: { list: { type: Node } } } }\n',
        'b/pack.yaml':
          "pack: b\nversion: 0.1.0\nrequires: { a: '*' }\nkinds:\n  tree: { props: { root: { type: a.Node } } }\n",
      },
      'b',
    )
    expect(emitTypes(r.ir!, 'b')).toContain('root?: { children?: unknown[] }')
  })

  it('tags every declaration @experimental while the pack is 0.x', () => {
    const source = (version: string) =>
      emitTypes(
        loadTree(
          {
            'a/pack.yaml': `pack: a
version: ${version}
enums: { E: [x] }
aliases: { A: { type: string, description: 'Ends */ here.' } }
records: { R: { description: "Two\\nlines.", props: {} } }
kinds: { k: { props: { p: { type: string, description: A prop. } } } }
relations: { r: { from: k, to: k } }
`,
          },
          'a',
        ).ir!,
        'a',
      )
    const untagged = (ts: string) =>
      ts.split('\n\n').filter((d) => /^export /m.test(d) && !d.includes('@experimental'))
    const early = source('0.9.0')
    // A comment holds a blank ` *` line, never an empty one, so each part is one declaration.
    expect(early.match(/^export /gm)).toHaveLength(9)
    expect(untagged(early)).toEqual([])
    expect(early).toContain('/** @experimental */\nexport type E =')
    expect(early).toContain('/**\n * Ends *\\/ here.\n *\n * @experimental\n */\nexport type A =')
    expect(early).toContain(
      '/**\n * Two\n * lines.\n *\n * @experimental\n */\nexport interface R ',
    )
    expect(early).toContain('  /** A prop. */\n  p?: string')
    expect(source('1.0.0')).not.toContain('@experimental')
  })

  it('types the bound validator by kind', () => {
    const r = validate('principle', {})
    if (r.ok) expectTypeOf(r.value).toEqualTypeOf<Principle>()
    // @ts-expect-error not a kind of this pack
    validate('widget', {})
  })
})
