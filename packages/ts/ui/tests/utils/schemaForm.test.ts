import { describe, expect, test } from 'vitest'

import {
  type DsSchema,
  type DsSchemaField,
  type DsSchemaIssue,
  type DsSchemaKind,
  schemaFormEmpty,
  schemaFormGet,
  schemaFormIssuesUnder,
  schemaFormKind,
  schemaFormBranches,
  schemaFormDescription,
  schemaFormIsLeaf,
  schemaFormIsObject,
  schemaFormIsUnder,
  schemaFormMatch,
  schemaFormMistyped,
  schemaFormPlace,
  schemaFormShapeLabel,
  schemaFormUnder,
  schemaFormVariantChange,
  schemaFormRemove,
  schemaFormResolve,
  schemaFormSameJson,
  schemaFormParent,
  schemaFormSegments,
  schemaFormSet,
  schemaFormTag,
  schemaFormText,
  schemaFormVariant,
  schemaFormVariantLabel,
  schemaFormWords,
  schemaObjectDraws,
  schemaObjectKnows,
} from '../../app/utils/schemaForm'
import { SCHEMA_FORM_KEYWORDS, schemaFormDefinition } from '../../app/utils/schemaForm/internal'
import { schemaFormSampleDocument, schemaFormSampleSchema } from '../setup/schemaFormSample'

const root = schemaFormSampleSchema
const doc = schemaFormSampleDocument

/** The sample schema's node at a pointer into the schema itself. */
const node = (pointer: string) => schemaFormGet(root, pointer) as DsSchema
const def = (name: string) => node(`/definitions/${name}`)
const prop = (name: string) => node(`/definitions/Recipe/properties/${name}`)

const escape = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1')

/** Every pointer of a value, containers and leaves, in key and item order. */
function pointersOf(value: unknown, pointer = ''): string[] {
  const out = [pointer]
  if (Array.isArray(value)) {
    value.forEach((item, i) => out.push(...pointersOf(item, `${pointer}/${i}`)))
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      out.push(...pointersOf(item, `${pointer}/${escape(key)}`))
    }
  }
  return out
}

const leavesOf = (value: unknown) =>
  pointersOf(value).filter((p) => {
    const v = schemaFormGet(value, p)
    return typeof v !== 'object' || v === null
  })

describe('SCHEMA_FORM_KEYWORDS', () => {
  test('holds every keyword the sample schema uses', () => {
    const used = new Set<string>()
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk)
      else if (typeof v === 'object' && v !== null) {
        for (const [key, item] of Object.entries(v)) {
          used.add(key)
          if (key === 'properties' || key === 'definitions' || key === 'patternProperties') {
            Object.values(item as object).forEach(walk)
          } else walk(item)
        }
      }
    }
    walk(root)
    expect([...used].filter((k) => !SCHEMA_FORM_KEYWORDS.includes(k))).toEqual([])
  })
})

describe('schemaFormResolve', () => {
  test('a root that is a ref is read through it', () => {
    expect(schemaFormResolve(root, root)).toBe(def('Recipe'))
    expect(schemaFormKind(root, root)).toBe('object')
  })

  test('a schema with no ref is itself', () => {
    expect(schemaFormResolve(root, def('Course'))).toBe(def('Course'))
  })

  test('a ref that points at itself ends', () => {
    // Through a list: a step holds steps.
    const items = node('/definitions/Step/properties/substeps/items')
    expect(schemaFormResolve(root, items)).toBe(def('Step'))
    expect(schemaFormKind(root, node('/definitions/Step/properties/substeps'))).toBe('list')
    // With nothing between: any JSON.
    const loop: DsSchema = {
      definitions: {
        Self: { $ref: '#/definitions/Self' },
        A: { $ref: '#/definitions/B' },
        B: { $ref: '#/definitions/A', description: 'B' },
      },
    }
    expect(schemaFormResolve(loop, { $ref: '#/definitions/Self' })).toEqual({})
    expect(schemaFormResolve(loop, { $ref: '#/definitions/A' })).toEqual({ description: 'B' })
    expect(schemaFormKind(loop, { $ref: '#/definitions/Self' })).toBe('json')
  })

  test('keywords beside a ref win over the target', () => {
    expect(schemaFormResolve(root, prop('created'))).toEqual({
      type: 'string',
      format: 'date-time',
      description: 'When the recipe was written.',
    })
  })

  test('only the title, description and default beside a ref are carried', () => {
    const beside: DsSchema = {
      $ref: '#/definitions/Course',
      type: 'number',
      title: 'Course',
      anyOf: [{ type: 'string' }],
    }
    expect(schemaFormResolve(root, beside)).toEqual({ ...def('Course'), title: 'Course' })
    expect(schemaFormKind(root, beside)).toBe('enum')
    expect(schemaFormKind(root, { $ref: '#/definitions/Course', type: 'number' })).toBe('enum')
  })

  test('a ref is looked up in $defs, or at any local pointer', () => {
    const s: DsSchema = { $defs: { Name: { type: 'string' } } }
    expect(schemaFormResolve(s, { $ref: '#/$defs/Name' })).toEqual({ type: 'string' })
    expect(schemaFormResolve(root, { $ref: '#/definitions/Heat/anyOf/1' })).toBe(
      node('/definitions/Heat/anyOf/1'),
    )
  })

  test('a ref that is not local, or names nothing, throws', () => {
    expect(() => schemaFormResolve(root, { $ref: 'other.json#/definitions/X' })).toThrow(
      /Only a local \$ref/,
    )
    expect(() => schemaFormResolve(root, { $ref: '#/definitions/Missing' })).toThrow(/names no/)
  })
})

describe('schemaFormKind', () => {
  test.each([
    ['object', root],
    ['object', def('Ingredient')],
    ['object', { type: 'object', additionalProperties: false }],
    ['map', prop('labels')],
    ['map', prop('extras')],
    ['list', prop('steps')],
    ['tagged-union', prop('heat')],
    ['tagged-union', prop('if_missing')],
    ['union', def('Source')],
    ['union', prop('serve')],
    ['union', def('Days')],
    ['union', prop('yield')],
    ['enum', prop('course')],
    ['enum', prop('format')],
    ['enum', node('/definitions/Days/anyOf/1')],
    ['open-enum', prop('cuisine')],
    ['open-enum', { anyOf: [{ type: 'string', enum: ['a'] }, { type: 'string' }] }],
    ['string', prop('name')],
    ['string', prop('created')],
    ['number', prop('servings')],
    ['number', node('/definitions/Heat/anyOf/0/properties/temperature')],
    ['boolean', prop('vegetarian')],
    ['json', prop('notes')],
    ['json', { type: 'array' }],
    ['json', node('/definitions/Recipe/patternProperties/^x-')],
  ] as [string, DsSchema][])('%s: %j', (kind, schema) => {
    expect(schemaFormKind(root, schema)).toBe(kind)
  })

  test.each([
    { type: 'object', oneOf: [{ required: ['a'] }, { required: ['b'] }] },
    { allOf: [{ type: 'string' }] },
    { type: 'string', not: { const: 'x' } },
    { type: 'string', if: { const: 'a' } },
  ])('a keyword outside the list gives json, never an error: %j', (schema) => {
    expect(schemaFormKind(root, schema)).toBe('json')
  })

  test.each([
    { type: 'null' },
    { type: ['string', 'null'] },
    { anyOf: [{ type: 'string' }, { type: 'null' }] },
    { anyOf: [{ type: 'string' }, { $ref: '#/definitions/Nothing' }] },
  ])('a null type gives json: %j', (schema) => {
    const withNull = { ...root, definitions: { Nothing: { type: 'null' } } }
    expect(schemaFormKind(withNull, schema)).toBe('json')
  })
})

describe('schemaFormTag', () => {
  test('the key every branch holds as a const', () => {
    expect(schemaFormTag(root, prop('heat'))).toBe('type')
    expect(schemaFormTag(root, prop('if_missing'))).toBe('action')
  })

  test('none for a union with no tag, or a schema that is no union', () => {
    expect(schemaFormTag(root, def('Source'))).toBeUndefined()
    expect(schemaFormTag(root, def('Days'))).toBeUndefined()
    expect(schemaFormTag(root, def('Ingredient'))).toBeUndefined()
  })

  test('none where two branches hold the same const', () => {
    const branch = {
      type: 'object',
      properties: { type: { const: 'a' } },
      required: ['type'],
    }
    expect(schemaFormTag(root, { anyOf: [branch, branch] })).toBeUndefined()
    const objectTag = (n: number) => ({
      type: 'object',
      properties: { kind: { const: { n } } },
      required: ['kind'],
    })
    expect(schemaFormTag(root, { anyOf: [objectTag(1), objectTag(1)] })).toBeUndefined()
    expect(schemaFormTag(root, { anyOf: [objectTag(1), objectTag(2)] })).toBe('kind')
  })
})

describe('schemaFormVariant', () => {
  test.each([
    // EnvValue's shape: a string, or an object told by its one required key.
    ['Source', '/ingredients/1/source', 0],
    ['Source', '/ingredients/0/source', 1],
    ['Source', '/ingredients/2/source', 2],
    // A once schedule's `at`: told by the JSON type.
    ['Serve', '/serve', 1],
    ['Serve', '/created', 0],
    // A calendar rule's `days`: a list, or the branch whose const the string equals.
    ['Days', '/steps/1/substeps/0/days', 0],
    ['Days', '/steps/1/days', 2],
  ])("a union's branch is read from the value: %s at %s", (name, pointer, branch) => {
    expect(schemaFormVariant(root, def(name), schemaFormGet(doc, pointer))).toBe(branch)
  })

  test("a union's branch is read from the value: an open set and its words", () => {
    // CapabilityId's shape: the enum's branch for a known name, the plain string for any other.
    expect(schemaFormKind(root, def('Cuisine'))).toBe('open-enum')
    expect(schemaFormVariant(root, def('Cuisine'), doc.cuisine)).toBe(1)
    expect(schemaFormVariant(root, def('Cuisine'), 'greek')).toBe(0)
    expect(schemaFormVariant(root, def('Cuisine'), 3)).toBeUndefined()
  })

  test('a value that fits no branch gives undefined', () => {
    expect(schemaFormVariant(root, def('Days'), 'holidays')).toBeUndefined()
    expect(schemaFormVariant(root, def('Source'), 4)).toBeUndefined()
    expect(schemaFormVariant(root, def('Source'), undefined)).toBeUndefined()
  })

  test('an object with none of the required keys is the first branch it fits', () => {
    expect(schemaFormVariant(root, def('Source'), {})).toBe(1)
  })

  test("a tagged union's branch is the one with the value's tag", () => {
    expect(schemaFormVariant(root, prop('heat'), doc.heat)).toBe(0)
    expect(schemaFormVariant(root, prop('heat'), { type: 'stove' })).toBe(1)
    expect(schemaFormVariant(root, prop('if_missing'), doc.if_missing)).toBe(1)
    expect(schemaFormVariant(root, prop('heat'), { type: 'grill' })).toBeUndefined()
    expect(schemaFormVariant(root, prop('heat'), { level: 'low' })).toBeUndefined()
  })

  test('a type that is a list of types: one branch per type', () => {
    expect(schemaFormVariant(root, prop('yield'), doc.yield)).toBe(0)
    expect(schemaFormVariant(root, prop('yield'), 4)).toBe(1)
    expect(schemaFormVariant(root, prop('yield'), 4.5)).toBeUndefined()
  })
})

describe('schemaFormEmpty', () => {
  test('the smallest value holds the required keys only', () => {
    const empty = schemaFormEmpty(root, root)
    expect(empty).toEqual({
      format: 'recipe/1',
      name: '',
      servings: 0,
      course: 'starter',
      ingredients: [],
      steps: [],
    })
    expect(Object.keys(empty as object)).toEqual([
      'format',
      'name',
      'servings',
      'course',
      'ingredients',
      'steps',
    ])
    expect(schemaFormEmpty(root, def('Step'))).toEqual({ text: '' })
  })

  test.each([
    ['heat', { type: 'oven', temperature: 0 }],
    ['if_missing', { action: 'stop' }],
    ['cuisine', ''],
    ['serve', ''],
    ['labels', {}],
    ['extras', {}],
    ['yield', ''],
    ['vegetarian', false],
    ['notes', {}],
  ])('%s: a union is its first branch, a scalar its zero', (name, empty) => {
    expect(schemaFormEmpty(root, prop(name))).toEqual(empty)
  })

  test('a required key that leads back to its own schema ends', () => {
    const s: DsSchema = {
      definitions: {
        Node: {
          type: 'object',
          properties: { next: { $ref: '#/definitions/Node' } },
          required: ['next'],
        },
      },
    }
    expect(schemaFormEmpty(s, { $ref: '#/definitions/Node' })).toEqual({ next: { next: {} } })
  })
})

describe('schemaFormGet', () => {
  test.each([
    ['', doc],
    ['/name', 'Bread'],
    ['/ingredients/1/source', 'tap'],
    ['/labels/oven~1rack', 'middle'],
    ['/x-source~0page', 12],
    ['/steps/1/substeps/0/x-tip', 'wet hands'],
    ['/missing', undefined],
    ['/ingredients/9', undefined],
    ['/ingredients/01', undefined],
    ['/name/first', undefined],
  ])('%s', (pointer, value) => {
    expect(schemaFormGet(doc, pointer)).toEqual(value)
  })

  test('text that is not a pointer throws', () => {
    expect(() => schemaFormGet(doc, 'name')).toThrow(/Not a JSON pointer/)
  })
})

describe('schemaFormSet', () => {
  const changed = (v: unknown) =>
    typeof v === 'string' ? `${v}!` : typeof v === 'number' ? v + 1 : !v

  test('one pointer changes and every key keeps its place', () => {
    const before = JSON.stringify(doc)
    const pointers = JSON.stringify(pointersOf(doc))
    const leaves = leavesOf(doc)
    expect(leaves.length).toBeGreaterThan(40)
    for (const leaf of leaves) {
      const next = schemaFormSet(doc, leaf, changed(schemaFormGet(doc, leaf)))
      expect(JSON.stringify(pointersOf(next)), leaf).toBe(pointers)
      for (const other of leaves) {
        const want = other === leaf ? changed(schemaFormGet(doc, leaf)) : schemaFormGet(doc, other)
        expect(schemaFormGet(next, other), `${leaf} at ${other}`).toEqual(want)
      }
    }
    expect(JSON.stringify(doc)).toBe(before)
  })

  test('only the containers on the way are copied', () => {
    const next = schemaFormSet(doc, '/ingredients/1/amount', 400) as typeof doc
    expect(next).not.toBe(doc)
    expect(next.ingredients).not.toBe(doc.ingredients)
    expect(next.ingredients[1]).not.toBe(doc.ingredients[1])
    expect(next.ingredients[0]).toBe(doc.ingredients[0])
    expect(next.steps).toBe(doc.steps)
    expect(next.labels).toBe(doc.labels)
  })

  test('a value equal to the one there returns the same value', () => {
    expect(schemaFormSet(doc, '/name', 'Bread')).toBe(doc)
    expect(schemaFormSet(doc, '/heat', { type: 'oven', temperature: 230 })).toBe(doc)
    expect(schemaFormSet(doc, '', structuredClone(doc))).toBe(doc)
  })

  test('a new key goes last, and one past the end of a list appends', () => {
    const next = schemaFormSet(doc, '/labels/diet', 'none') as typeof doc
    expect(Object.keys(next.labels)).toEqual(['season', 'oven/rack', 'diet'])
    expect(Object.keys(next)).toEqual(Object.keys(doc))
    const added = schemaFormSet(doc, '/steps/3', { text: 'Cool' }) as typeof doc
    expect(added.steps.map((s) => s.text)).toEqual(['Mix', 'Rise', 'Bake', 'Cool'])
  })

  test('undefined removes the key or the item, and makes no key', () => {
    const next = schemaFormSet(doc, '/vegetarian', undefined) as Record<string, unknown>
    expect(Object.hasOwn(next, 'vegetarian')).toBe(false)
    expect(next).toEqual(schemaFormRemove(doc, '/vegetarian'))
    expect(schemaFormSet(doc, '/missing', undefined)).toBe(doc)
    const labels = schemaFormSet(doc, '/labels/diet', undefined) as typeof doc
    expect(labels).toBe(doc)
    const steps = schemaFormSet(doc, '/steps/0', undefined) as typeof doc
    expect(steps.steps.map((s) => s.text)).toEqual(['Rise', 'Bake'])
  })

  test('the root is replaced', () => {
    expect(schemaFormSet(doc, '', 3)).toBe(3)
  })

  test('a missing container on the way throws', () => {
    expect(() => schemaFormSet(doc, '/missing/key', 1)).toThrow(/nothing to hold/)
    expect(() => schemaFormSet(doc, '/steps/5/text', 'x')).toThrow(/no item/)
    expect(() => schemaFormSet(doc, '/name/first', 'x')).toThrow(/nothing to hold/)
  })
})

describe('schemaFormRemove', () => {
  test('a key goes, and the others keep their places', () => {
    const next = schemaFormRemove(doc, '/vegetarian') as Record<string, unknown>
    expect(Object.keys(next)).toEqual(Object.keys(doc).filter((k) => k !== 'vegetarian'))
    expect(next.steps).toBe(doc.steps)
  })

  test('an item goes, and the items after it move up', () => {
    const next = schemaFormRemove(doc, '/ingredients/0') as typeof doc
    expect(next.ingredients.map((i) => i.name)).toEqual(['water', 'salt'])
    expect(next.ingredients[0]).toBe(doc.ingredients[1])
    expect(doc.ingredients).toHaveLength(3)
  })

  test('only the containers on the way are copied', () => {
    const next = schemaFormRemove(doc, '/steps/1/substeps/0/x-tip') as typeof doc
    expect(next.steps[1]!.substeps![0]).toEqual({ text: 'Fold', days: ['sat', 'sun'] })
    expect(next.steps[0]).toBe(doc.steps[0])
    expect(next.ingredients).toBe(doc.ingredients)
  })

  test('a pointer that names nothing returns the same value', () => {
    expect(schemaFormRemove(doc, '/missing')).toBe(doc)
    expect(schemaFormRemove(doc, '/missing/deeper')).toBe(doc)
    expect(schemaFormRemove(doc, '/ingredients/7')).toBe(doc)
    expect(schemaFormRemove(doc, '/name/first')).toBe(doc)
  })
})

describe("a union's branches", () => {
  test('a type that is a list gives one branch per type; anything else none', () => {
    expect(schemaFormBranches(root, prop('yield'))).toEqual([
      { type: 'string' },
      { type: 'integer' },
    ])
    expect(schemaFormBranches(root, def('Serve'))[0]).toEqual({ $ref: '#/definitions/Timestamp' })
    expect(schemaFormBranches(root, prop('name'))).toEqual([])
  })

  test.each([
    ['Serve', ['Timestamp', 'Date, time, time zone']],
    ['Source', ['Text', 'Shop', 'Garden']],
    ['Days', ['List', 'Weekdays', 'Weekends']],
  ])('the shapes of %s are named %j', (name, labels) => {
    expect(schemaFormBranches(root, def(name)).map((b) => schemaFormShapeLabel(root, b))).toEqual(
      labels,
    )
  })

  test('a shape is named by its title first, and an open enum is "Text"', () => {
    const open = { anyOf: [{ type: 'string' }, { type: 'string', enum: ['a', 'b'] }] }
    expect(schemaFormShapeLabel(root, open)).toBe('Text')
    expect(schemaFormShapeLabel(root, { ...open, title: 'Spice' })).toBe('Spice')
    expect(schemaFormShapeLabel(root, { type: 'integer' })).toBe('Whole number')
  })

  test('a branch that is an open enum fits only a string', () => {
    const spice = {
      anyOf: [
        { type: 'integer' },
        { anyOf: [{ type: 'string' }, { type: 'string', enum: ['mild', 'hot'] }] },
      ],
    }
    expect(schemaFormVariant(root, spice, 3)).toBe(0)
    expect(schemaFormVariant(root, spice, 'medium')).toBe(1)
    expect(schemaFormVariant(root, spice, {})).toBeUndefined()
  })

  test('a changed variant keeps the keys both know, sets the tag and fills the required', () => {
    const stove = { type: 'stove', level: 'low', 'x-by': 'me' }
    expect(schemaFormVariantChange(root, prop('heat'), stove, 0)).toEqual({
      type: 'oven',
      'x-by': 'me',
      temperature: 0,
    })
    expect(
      JSON.stringify(schemaFormVariantChange(root, prop('if_missing'), doc.if_missing, 0)),
    ).toBe('{"action":"stop"}')
    // A tag the new branch does not list as required is set all the same.
    const loose = {
      anyOf: [
        { type: 'object', properties: { kind: { const: 'a' }, x: { type: 'string' } } },
        { type: 'object', properties: { kind: { const: 'b' } } },
      ],
    }
    expect(schemaFormVariantChange(root, loose, { kind: 'a', x: 'y' }, 1)).toEqual({ kind: 'b' })
    expect(schemaFormVariantChange(root, loose, 'not an object', 1)).toEqual({ kind: 'b' })
    expect(schemaFormVariant(root, loose, { kind: 'b' })).toBe(1)
    // With no tag, the new shape's smallest value.
    expect(schemaFormVariantChange(root, def('Source'), 'tap', 1)).toEqual({ shop: '' })
    expect(schemaFormVariantChange(root, def('Days'), 'weekends', 0)).toEqual([])
  })
})

describe('schemaFormMatch', () => {
  const field = (name: string, match: DsSchemaField['match']): DsSchemaField => ({
    match,
    component: { name },
  })
  const byFormat = field('format', { format: 'date-time' })
  const byDefinition = field('definition', { definition: 'Timestamp' })
  const byPointer = field('pointer', { pointer: '/created' })
  const fields = [byFormat, byDefinition, byPointer]

  test('a pointer match wins, then a definition, then a format', () => {
    const at = { pointer: '/created', definition: 'Timestamp', format: 'date-time' }
    expect(schemaFormMatch(fields, at)).toBe(byPointer)
    expect(schemaFormMatch(fields, { ...at, pointer: '/serve' })).toBe(byDefinition)
    expect(schemaFormMatch(fields, { pointer: '/serve', format: 'date-time' })).toBe(byFormat)
    expect(schemaFormMatch(fields, { pointer: '/serve' })).toBeUndefined()
  })

  test("within one, the list's order", () => {
    const second = field('second', { definition: 'Timestamp' })
    expect(schemaFormMatch([byDefinition, second], { pointer: '', definition: 'Timestamp' })).toBe(
      byDefinition,
    )
  })

  test('* fits one segment', () => {
    const steps = field('steps', { pointer: '/steps/*' })
    expect(schemaFormMatch([steps], { pointer: '/steps/2' })).toBe(steps)
    expect(schemaFormMatch([steps], { pointer: '/steps' })).toBeUndefined()
    expect(schemaFormMatch([steps], { pointer: '/steps/2/text' })).toBeUndefined()
  })

  test('a match with several keys fits when all fit, and one with none fits nothing', () => {
    const both = field('both', { pointer: '/ingredients/*/source', definition: 'Source' })
    expect(
      schemaFormMatch([both], { pointer: '/ingredients/0/source', definition: 'Source' }),
    ).toBe(both)
    expect(schemaFormMatch([both], { pointer: '/ingredients/0/source' })).toBeUndefined()
    expect(schemaFormMatch([field('none', {})], { pointer: '' })).toBeUndefined()
  })
})

const issues: DsSchemaIssue[] = [
  { path: '', severity: 'error', message: 'root' },
  { path: '/steps/1', severity: 'error', message: 'step' },
  { path: '/steps/1/text', severity: 'warning', message: 'text' },
  { path: '/steps/10', severity: 'info', message: 'another step' },
]

describe('schemaFormIssuesUnder', () => {
  test('the issues whose path is the pointer or below it', () => {
    expect(schemaFormIssuesUnder(issues, '/steps/1').map((i) => i.message)).toEqual([
      'step',
      'text',
    ])
    expect(schemaFormIssuesUnder(issues, '')).toEqual(issues)
  })
})

describe('schemaFormWords', () => {
  test.each([
    ['max_attempts', 'Max attempts'],
    ['name', 'Name'],
    ['time_zone', 'Time zone'],
    ['timeZone', 'Time zone'],
    ['x-tip', 'X tip'],
    ['days_of_month', 'Days of month'],
    ['HTTPServer', 'Http server'],
    ['IPv4Address', 'Ipv4 address'],
    ['OAuthToken', 'Oauth token'],
    ['parseURLText', 'Parse url text'],
  ])('%s is "%s"', (key, words) => {
    expect(schemaFormWords(key)).toBe(words)
  })
})

describe('schemaFormVariantLabel', () => {
  test.each([
    ['created_at', 'Created at'],
    ['-created_at', '-created_at'],
    ['-1', '-1'],
    ['-', '-'],
    ['_', '_'],
    [3, '3'],
  ])('%j reads "%s"', (tag, label) => {
    expect(schemaFormVariantLabel(tag)).toBe(label)
  })
})

describe('schemaFormParent, schemaFormIsUnder and schemaFormUnder', () => {
  test("a pointer's parent is the node that holds it", () => {
    expect(schemaFormParent('')).toBe('')
    expect(schemaFormParent('/a')).toBe('')
    expect(schemaFormParent('/a/b')).toBe('/a')
    expect(schemaFormParent('/a~1b/c')).toBe('/a~1b')
  })

  test('under is strictly under, by whole segments', () => {
    expect(schemaFormIsUnder('/a', '')).toBe(true)
    expect(schemaFormIsUnder('', '')).toBe(false)
    expect(schemaFormIsUnder('/a/b', '/a')).toBe(true)
    expect(schemaFormIsUnder('/a/b/c', '/a')).toBe(true)
    expect(schemaFormIsUnder('/a', '/a')).toBe(false)
    expect(schemaFormIsUnder('/ab', '/a')).toBe(false)
    expect(schemaFormIsUnder('/a', '/a/b')).toBe(false)
  })

  test('at or under is the pointer itself or strictly under it', () => {
    expect(schemaFormUnder('', '')).toBe(true)
    expect(schemaFormUnder('/a', '/a')).toBe(true)
    expect(schemaFormUnder('/a/b', '/a')).toBe(true)
    expect(schemaFormUnder('/ab', '/a')).toBe(false)
    expect(schemaFormUnder('/a', '/a/b')).toBe(false)
  })
})

describe('schemaFormMistyped', () => {
  test("names the type a text, number or switch leaf's value is not", () => {
    expect(schemaFormMistyped('number', { type: 'number' }, '30s')).toBe(
      'This value is not a number',
    )
    expect(schemaFormMistyped('number', { type: 'integer' }, 2.5)).toBe(
      'This value is not an integer',
    )
    expect(schemaFormMistyped('string', { type: 'string' }, 3)).toBe('This value is not a string')
    expect(schemaFormMistyped('boolean', { type: 'boolean' }, 'yes')).toBe(
      'This value is not a boolean',
    )
  })

  test('a value that fits, no value and a choice are not mistyped', () => {
    expect(schemaFormMistyped('number', { type: 'integer' }, 3)).toBeUndefined()
    expect(schemaFormMistyped('number', { type: 'number' }, undefined)).toBeUndefined()
    expect(schemaFormMistyped('enum', { type: 'string', enum: ['a'] }, 3)).toBeUndefined()
  })
})

describe('schemaFormSegments', () => {
  test('reads ~1 as / and ~0 as ~', () => {
    expect(schemaFormSegments('')).toEqual([])
    expect(schemaFormSegments('/a~1b/c~0d/~01')).toEqual(['a/b', 'c~d', '~1'])
    expect(() => schemaFormSegments('a')).toThrow('Not a JSON pointer')
  })

  test("a definition's name is read the same way", () => {
    expect(schemaFormDefinition({ $ref: '#/definitions/a~1b~0c' })).toBe('a/b~c')
    expect(schemaFormDefinition({ $ref: '#/$defs/One%20Two' })).toBe('One Two')
  })
})

describe('schemaFormIsObject', () => {
  test('is a JSON object, not null and not a list', () => {
    expect(schemaFormIsObject({})).toBe(true)
    expect(schemaFormIsObject(null)).toBe(false)
    expect(schemaFormIsObject([])).toBe(false)
    expect(schemaFormIsObject('x')).toBe(false)
  })
})

describe('schemaFormSameJson', () => {
  test('is equal as JSON, key order included', () => {
    expect(schemaFormSameJson({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true)
    expect(schemaFormSameJson({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(false)
    expect(schemaFormSameJson([1], [1, 2])).toBe(false)
  })
})

describe('schemaFormText', () => {
  test('is a string as written and anything else as JSON', () => {
    expect(schemaFormText('a b')).toBe('a b')
    expect(schemaFormText(3)).toBe('3')
    expect(schemaFormText(null)).toBe('null')
    expect(schemaFormText({ a: 1 })).toBe('{"a":1}')
  })
})

describe('schemaFormDescription', () => {
  test("is the schema's description; an empty one or none is undefined", () => {
    expect(schemaFormDescription({ description: 'Help' })).toBe('Help')
    expect(schemaFormDescription({ description: '' })).toBeUndefined()
    expect(schemaFormDescription({ description: 3 })).toBeUndefined()
    expect(schemaFormDescription({})).toBeUndefined()
  })
})

describe('schemaFormIsLeaf', () => {
  test.each<[DsSchemaKind, boolean]>([
    ['string', true],
    ['number', true],
    ['boolean', true],
    ['enum', true],
    ['open-enum', true],
    ['object', false],
    ['map', false],
    ['list', false],
    ['union', false],
    ['tagged-union', false],
    ['json', false],
  ])('%s is a leaf: %s', (kind, leaf) => {
    expect(schemaFormIsLeaf(kind)).toBe(leaf)
  })
})

describe('schemaObjectDraws and schemaFormPlace', () => {
  const recipe = def('Recipe')

  test('an object draws the keys the value has and the required leaves it lacks', () => {
    const { name: _, ingredients: __, vegetarian: ___, ...rest } = doc
    expect(schemaObjectDraws(root, recipe, rest, 'name')).toBe(true)
    expect(schemaObjectDraws(root, recipe, rest, 'ingredients')).toBe(false)
    expect(schemaObjectDraws(root, recipe, rest, 'vegetarian')).toBe(false)
    expect(schemaObjectDraws(root, recipe, rest, 'servings')).toBe(true)
  })

  test.each([
    ['/name', '/name', 'Dish'],
    ['/ingredients/1/amount', '/ingredients/1/amount', 'Amount'],
    ['/ingredients/1', '/ingredients/1', 'Ingredients 2'],
    // An item the list does not have: the list, labelled by the field the path names.
    ['/ingredients/7/name', '/ingredients', 'Name'],
    // A union is walked into the branch its value is: a shape with no tag at its own pointer,
    ['/ingredients/0/source/shop', '/ingredients/0/source/shop', 'Shop'],
    ['/ingredients/1/source/shop', '/ingredients/1/source', 'Source'],
    ['/steps/1/substeps/0/days/1', '/steps/1/substeps/0/days/1', 'Days 2'],
    // a tagged variant as an object whose tag is drawn,
    ['/heat/temperature', '/heat/temperature', 'Temperature'],
    ['/heat/type', '/heat/type', 'Type'],
    ['/heat/level', '/heat', 'Heat'],
    ['/if_missing/use/flour', '/if_missing/use', 'Use'],
    ['/labels/oven~1rack', '/labels/oven~1rack', 'oven/rack'],
    ['/labels/oven', '/labels', 'oven'],
    ['/extras/scores/1', '/extras/scores', 'scores'],
    ['/steps/1/substeps/0/x-tip', '/steps/1/substeps/0/x-tip', 'x-tip'],
    ['/proof/minutes', '', 'Minutes'],
    ['/x-source~0page', '/x-source~0page', 'x-source~page'],
    ['', '', undefined],
    ['not a pointer', '', undefined],
  ])('an issue at "%s" is drawn at "%s", labelled %s', (path, pointer, label) => {
    expect(schemaFormPlace(root, doc, path)).toEqual({ pointer, label, field: false })
  })

  test('a value of no branch is drawn whole, with nothing under it', () => {
    const grill = { ...doc, heat: { type: 'grill', temperature: 300 } }
    expect(schemaFormPlace(root, grill, '/heat/temperature')).toEqual({
      pointer: '/heat',
      label: 'Heat',
      field: false,
    })
  })

  test("with fields, it says whether the node is the field or the part's generated node", () => {
    const component = { name: 'Field' }
    const fields: DsSchemaField[] = [
      { match: { pointer: '/steps' }, component },
      { match: { format: 'date-time' }, component },
      { match: { pointer: '/heat' }, component, accepts: () => false },
    ]
    const place = (path: string) => schemaFormPlace(root, doc, path, fields)
    // A part: its field at its own pointer, its generated node below it.
    expect(place('/steps')).toEqual({ pointer: '/steps', label: 'Steps', field: true })
    expect(place('/steps/1')).toEqual({ pointer: '/steps/1', label: 'Steps 2', field: false })
    expect(place('/steps/9')).toEqual({ pointer: '/steps', label: 'Steps 10', field: false })
    // A leaf: only the field is drawn.
    expect(place('/created')).toEqual({ pointer: '/created', label: 'Created', field: true })
    // A field that does not accept the value is not drawn.
    expect(place('/heat')).toEqual({ pointer: '/heat', label: 'Heat', field: false })
  })

  test('an object knows the keys its properties name and its patterns fit', () => {
    const recipe = def('Recipe')
    expect(schemaObjectKnows(recipe, 'name')).toBe(true)
    expect(schemaObjectKnows(recipe, 'x-source~page')).toBe(true)
    expect(schemaObjectKnows(recipe, 'legacy')).toBe(false)
    // `\-` is refused with the `u` flag and read without it; a pattern neither reads fits nothing.
    const escaped = { type: 'object', patternProperties: { '^x\\-': {} } }
    expect(schemaObjectKnows(escaped, 'x-tip')).toBe(true)
    expect(schemaObjectKnows(escaped, 'tip')).toBe(false)
    expect(schemaObjectKnows({ patternProperties: { '(': {} } }, '(')).toBe(false)
  })
})

describe('a schema the form reads loosely or that is malformed', () => {
  test("an untagged union's branch is not one whose const or enum refuses the value", () => {
    // No `discriminator`, and no tag `schemaFormTag` finds: `b` names its tag by a one-word enum.
    const union = {
      anyOf: [
        { type: 'object', properties: { type: { const: 'a' }, x: { type: 'string' } } },
        { type: 'object', properties: { type: { enum: ['b'] }, y: { type: 'string' } } },
      ],
    }
    expect(schemaFormTag({}, union)).toBeUndefined()
    expect(schemaFormVariant({}, union, { type: 'b' })).toBe(1)
    expect(schemaFormVariant({}, union, { type: 'a' })).toBe(0)
    expect(schemaFormPlace(union, { type: 'b', y: 'drawn' }, '/y').label).toBe('Y')
  })

  test('a closed branch that refuses a key is not chosen', () => {
    const union = {
      anyOf: [
        { type: 'object', properties: { x: { type: 'string' } }, additionalProperties: false },
        { type: 'object', properties: { y: { type: 'string' } } },
      ],
    }
    expect(schemaFormVariant({}, union, { y: 'one' })).toBe(1)
    expect(schemaFormVariant({}, union, { x: 'one' })).toBe(0)
  })

  test('a stray key every closed branch refuses keeps the branch the rest of the value reads as', () => {
    const typo = { garden: 'none', typo: 1 }
    expect(schemaFormVariant(root, def('Source'), typo)).toBe(2)
    expect(schemaFormVariant(root, def('Source'), { shop: 'mill', typo: 1 })).toBe(1)
    const ingredients = [...(doc.ingredients as unknown[])]
    ingredients[2] = { ...(ingredients[2] as object), source: typo }
    expect(schemaFormPlace(root, { ...doc, ingredients }, '/ingredients/2/source/typo')).toEqual({
      pointer: '/ingredients/2/source/typo',
      label: 'typo',
      field: false,
    })
  })

  test('of the branches left, the one holding the most required keys wins', () => {
    const union = {
      anyOf: [
        { type: 'object', properties: { a: {} }, required: ['a'] },
        { type: 'object', properties: { a: {}, b: {} }, required: ['a', 'b'] },
      ],
    }
    expect(schemaFormVariant({}, union, { a: 1, b: 2 })).toBe(1)
    expect(schemaFormVariant({}, union, { a: 1 })).toBe(0)
  })

  test('a $ref that does not decode names no schema', () => {
    const root = { $defs: { a: { type: 'string' } } }
    expect(() => schemaFormResolve(root, { $ref: '#/$defs/%' })).toThrow(
      'The $ref "#/$defs/%" names no schema',
    )
    expect(() => schemaFormKind(root, { $ref: '#/$defs/%' })).toThrow(/names no schema/)
    expect(schemaFormDefinition({ $ref: '#/$defs/%' })).toBeUndefined()
  })

  test('an enum that is not a list is no enum', () => {
    expect(schemaFormKind({}, { type: 'string', enum: 'x' })).toBe('string')
    expect(schemaFormKind({}, { enum: 'x' })).toBe('json')
    expect(schemaFormEmpty({}, { type: 'string', enum: 'x' })).toBe('')
  })

  test('an empty anyOf is no union', () => {
    expect(schemaFormKind({}, { type: 'string', anyOf: [] })).toBe('string')
    expect(schemaFormKind({}, { anyOf: [] })).toBe('json')
    expect(schemaFormBranches({}, { anyOf: [] })).toEqual([])
    expect(schemaFormVariant({}, { anyOf: [] }, 'x')).toBeUndefined()
  })

  test('a true branch is any value', () => {
    const union = { anyOf: [{ type: 'string' }, true] }
    expect(schemaFormKind({}, union)).toBe('union')
    expect(schemaFormBranches({}, union)).toEqual([{ type: 'string' }, {}])
    expect(schemaFormVariant({}, union, 'x')).toBe(0)
    expect(schemaFormVariant({}, union, 4)).toBe(1)
    expect(schemaFormShapeLabel({}, schemaFormBranches({}, union)[1]!)).toBe('Any JSON')
  })

  test('a key that names a member of every object is not read from the prototype', () => {
    // `properties` names neither key: each is read as any other key it does not name.
    const object = {
      type: 'object',
      properties: { name: { type: 'string' } },
      additionalProperties: { type: 'number' },
      required: ['constructor', '__proto__'],
    }
    const empty = schemaFormEmpty({}, object) as Record<string, unknown>
    expect(Object.hasOwn(empty, 'constructor')).toBe(true)
    expect(Object.hasOwn(empty, '__proto__')).toBe(true)
    expect(empty.constructor).toBe(0)
    expect(Object.getOwnPropertyDescriptor(empty, '__proto__')!.value).toBe(0)
    expect(Object.getPrototypeOf(empty)).toBe(Object.prototype)

    const closed = { type: 'object', properties: { name: { type: 'string' } } }
    const value = JSON.parse('{"constructor": {"a": 1}, "__proto__": {"a": 1}}')
    for (const key of ['constructor', '__proto__']) {
      expect(schemaFormPlace(closed, value, `/${key}/a`)).toEqual({
        pointer: `/${key}`,
        label: key,
        field: false,
      })
      expect(schemaObjectDraws({}, closed, value, key)).toBe(true)
    }
  })
})
