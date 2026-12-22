// Edges are refs: every ref prop of a kind implies a relation in the IR.
import { describe, expect, it } from 'vitest'
import { emitTypes } from '../src/index.ts'
import { fixtureIr, loadTree } from './helpers.ts'

const head = (id: string, more = '') => `pack: ${id}\nversion: 0.1.0\n${more}`
const ir = fixtureIr()

describe('relations a ref implies', () => {
  it('names one <kind>.<prop>, or by the ref’s relation, with its inverse', () => {
    expect(ir.relations['base.note.about']).toEqual({
      name: 'base.note.about',
      pack: 'base',
      from: ['base.note'],
      to: ['base.package', 'base.note'],
      via: 'about',
      props: {},
      meta: {},
    })
    expect(ir.relations['base.child_of']).toMatchObject({
      from: ['base.package'],
      to: ['base.package'],
      inverse: 'parent_of',
      via: 'parent',
    })
    expect(ir.relations['base.note.mentions']!.to).toEqual(['*'])
    expect(ir.relations['acme.team.acme.owner']!.to).toEqual(['acme.team'])
  })

  it('keeps the declared relations, and leaves implied ones out of types.ts', () => {
    expect(ir.relations['base.depends_on']!.via).toBeUndefined()
    expect(emitTypes(ir, 'base')).toContain("export type Relation = 'depends_on'\n")
  })

  it('shares a named relation across the kinds that inherit the ref', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          "records:\n  D: { props: { up: { ref: '*', relation: under } } }\nkinds:\n  k: { extends: D, props: {} }\n  j: { extends: D, props: {} }\n",
        ),
      },
      'a',
    )
    expect(r.errors).toEqual([])
    expect(r.ir!.relations['a.under']).toMatchObject({ from: ['a.k', 'a.j'], to: ['*'] })
  })

  it('lets refs store a declared relation whose ends they fit, with other targets each', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          [
            'records:',
            "  Node: { props: { up: { ref: '*', relation: inside } } }",
            'kinds:',
            '  box: { extends: Node, props: {} }',
            '  item: { extends: Node, props: { up: { ref: box, relation: inside } } }',
            'relations:',
            "  inside: { from: '*', to: '*', inverse: holds, meta: { note: x } }",
            '  near: { from: item, to: [box, item] }',
            '',
          ].join('\n'),
        ),
      },
      'a',
    )
    expect(r.errors).toEqual([])
    expect(r.ir!.relations['a.inside']).toMatchObject({
      from: ['*'],
      to: ['*'],
      inverse: 'holds',
      via: 'up',
      meta: { note: 'x' },
    })
    expect(r.ir!.relations['a.near']!.via).toBeUndefined()
  })

  it('lets a ref store a relation a required pack declares', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          "kinds:\n  box: { props: {} }\nrelations:\n  inside: { from: '*', to: '*', inverse: holds }\n",
        ),
        'b/pack.yaml': head(
          'b',
          'requires: { a: ^0.1.0 }\nkinds:\n  item: { props: { up: { ref: a.box, relation: a.inside } } }\n',
        ),
      },
      'b',
    )
    expect(r.errors).toEqual([])
    expect(r.ir!.relations['a.inside']).toMatchObject({ via: 'up', inverse: 'holds' })
    expect(r.ir!.relations['b.up']).toBeUndefined()
  })

  it('rejects a bare relation that a required pack declares', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          "kinds:\n  box: { props: {} }\nrelations:\n  inside: { from: '*', to: '*', inverse: holds }\n",
        ),
        'b/pack.yaml': head(
          'b',
          'requires: { a: ^0.1.0 }\nkinds:\n  item: { props: { up: { ref: a.box, relation: inside } } }\n',
        ),
      },
      'b',
    )
    expect(r.errors.map((e) => [e.path, e.message])).toEqual([
      [
        'kinds.item.props.up.relation',
        "'inside' is declared by a.inside; qualify it, or name this pack's own relation otherwise",
      ],
    ])
  })

  it('reads a relation qualified by its own pack as the unqualified one', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head('a', 'kinds:\n  k: { props: { r: { ref: k, relation: a.links } } }\n'),
      },
      'a',
    )
    expect(r.errors).toEqual([])
    expect(r.ir!.relations['a.links']).toMatchObject({ from: ['a.k'], via: 'r' })
  })

  it.each([
    [
      'a relation of a pack it does not require',
      'c.inside',
      "'c' is not this pack or one it requires",
    ],
    ['a relation its pack does not declare', 'a.under', "'a.under' is not declared"],
  ])('rejects a ref naming %s', (_, relation, message) => {
    const r = loadTree(
      {
        'a/pack.yaml': head('a', 'kinds:\n  box: { props: {} }\n'),
        'b/pack.yaml': head(
          'b',
          `requires: { a: ^0.1.0 }\nkinds:\n  item: { props: { up: { ref: a.box, relation: ${relation} } } }\n`,
        ),
      },
      'b',
    )
    expect(r.errors.map((e) => e.message)).toEqual([message])
  })

  it.each([
    [
      'a holder outside a declared relation’s from',
      'kinds:\n  k: { props: {} }\n  j: { props: { r: { ref: k, relation: links } } }\nrelations:\n  links: { from: k, to: k }\n',
      "relation 'a.links' does not run from a.j to a.k",
    ],
    [
      'a target outside a declared relation’s to',
      "kinds:\n  k: { props: { r: { ref: '*', relation: links } } }\nrelations:\n  links: { from: k, to: k }\n",
      "relation 'a.links' does not run from a.k to *",
    ],
    [
      'an inverse on a ref to a declared relation',
      'kinds:\n  k: { props: { r: { ref: k, relation: links, inverse: back } } }\nrelations:\n  links: { from: k, to: k }\n',
      "relation 'a.links' declares its inverse; the ref may not",
    ],
    [
      'a declared relation with props',
      'kinds:\n  k: { props: { r: { ref: k, relation: links } } }\nrelations:\n  links: { from: k, to: k, props: { n: { type: integer } } }\n',
      "relation 'a.links' has props, which a ref cannot store",
    ],
    [
      'a declared relation two props store',
      'kinds:\n  k: { props: { r: { ref: k, relation: links }, s: { ref: k, relation: links } } }\nrelations:\n  links: { from: k, to: k }\n',
      "relation 'a.links' is stored by another prop, 'r'",
    ],
    [
      'a declared relation one of its from kinds does not store',
      'kinds:\n  k: { props: { r: { ref: k, relation: links } } }\n  j: { props: {} }\nrelations:\n  links: { from: [k, j], to: k }\n',
      "relation 'a.links' runs from a.j, which does not store it in 'r'",
    ],
    [
      'one name with two targets',
      'kinds:\n  k: { props: { r: { ref: k, relation: links } } }\n  j: { props: { r: { ref: j, relation: links } } }\n',
      "relation 'a.links' is stored by a.k.r with other targets or name",
    ],
  ])('rejects %s', (_, yaml, message) => {
    const r = loadTree({ 'a/pack.yaml': head('a', yaml) }, 'a')
    expect(r.errors.map((e) => e.message)).toEqual([message])
  })

  it('points a from kind that does not store its relation at the relation', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          'kinds:\n  k: { props: { r: { ref: k, relation: links } } }\n  j: { props: {} }\nrelations:\n  links: { from: [k, j], to: k }\n',
        ),
      },
      'a',
    )
    expect(r.errors.map((e) => e.path)).toEqual(['relations.links.from.1'])
  })

  it('rejects relation and inverse on what is not a ref', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head('a', 'kinds:\n  k: { props: { r: { type: string, relation: x } } }\n'),
      },
      'a',
    )
    expect(r.errors.map((e) => [e.path, e.message])).toEqual([
      ['kinds.k.props.r', "'relation' applies to a ref"],
    ])
  })
})

describe('the relations block', () => {
  it("takes '*' for either end", () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          "kinds:\n  k: { props: {} }\nrelations:\n  any: { from: k, to: '*' }\n",
        ),
      },
      'a',
    )
    expect(r.errors).toEqual([])
    expect(r.ir!.relations['a.any']).toMatchObject({ from: ['a.k'], to: ['*'] })
  })
})

describe('enums', () => {
  it('carry each value’s meta into the IR', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          'enums:\n  Layer: [{ value: code, description: Modules., meta: { concern: built } }, data]\n',
        ),
      },
      'a',
    )
    expect(r.errors).toEqual([])
    expect(r.ir!.enums['a.Layer']!.values).toEqual([
      { value: 'code', description: 'Modules.', meta: { concern: 'built' } },
      { value: 'data' },
    ])
  })
})
