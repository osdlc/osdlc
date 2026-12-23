import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { configProblems, type CorpusSiteConfig } from '../src/config.ts'
import { matrixData, relatedTables, searchData, typeData } from '../src/data.ts'
import { displayField, displayPath, fieldSections, toTree } from '../src/display.ts'
import { emptyState, facetCounts, filterOptions, filterRecords } from '../src/filter.ts'
import { formatDate } from '../src/format.ts'
import { corpusSite } from '../src/integration.ts'
import { plainText } from '../src/markdown.ts'
import { recordBySlug } from '../src/routes.ts'
import { fieldShape, shapeOf } from '../src/schema.ts'
import { prepareSearch, search } from '../src/search.ts'
import { loadSite, parseWholeLink, type Site } from '../src/site.ts'
import { parseState } from '../src/url-state.ts'
import { oneLine, treeText } from '../src/value-text.ts'
import { tasks } from './fixtures.ts'
import { CORPUS } from './helpers.ts'

// A parts list that references a corpus of standards, and uses and extends types of a base one.
const root = mkdtempSync(join(tmpdir(), 'corpus-site-edges-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const file = (path: string, lines: string[]): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), `${lines.join('\n')}\n`)
}
const LONG_URL = `https://example.com/${'a'.repeat(200)}`

file('base/base.corpus-schema.md', ['---', 'corpus-schema: 0', 'level: 2', '---', '', '# Base'])
file('base/_schema/rules/rules.schema.md', [
  '---',
  'type: object',
  'x-abstract: true',
  'properties:',
  '  weight: { $ref: "#/$defs/weight" }',
  '  size: { $ref: "#/$defs/size" }',
  '  box: { $ref: "#/$defs/box" }',
  '$defs:',
  '  box: { type: object, properties: { lid: { enum: [on, off] } } }',
  '  weight: { enum: [light, heavy] }',
  '  size: { $ref: "#/$defs/count" }',
  '  count: { type: integer }',
  '---',
])
file('std/std.corpus-schema.md', ['---', 'corpus-schema: 0', 'level: 2', '---', '', '# Standards'])
file('std/_schema/norms/norms.schema.md', [
  '---',
  'type: object',
  'properties:',
  '  code: { type: string }',
  '---',
])
file('std/norms/Norm One.md', ['---', 'code: N1', '---'])
file('shop/shop.corpus-schema.md', [
  '---',
  'corpus-schema: 0',
  'level: 2',
  'extends: { base: ../base }',
  'references: { std: ../std }',
  'uses: [base/rules]',
  '---',
  '',
  '# C#',
  '',
  'Parts for C#.',
])
file('shop/rules/Keep it short.md', ['---', 'weight: heavy', '---'])
file('shop/_schema/laws/laws.schema.md', [
  '---',
  'type: object',
  'x-extends: base/rules',
  'properties:',
  '  since: { $ref: "#/$defs/day" }',
  '$defs:',
  '  day: { type: string, format: date }',
  '---',
])
file('shop/laws/Gravity.md', ['---', 'weight: light', 'since: 1687-07-05', '---'])
file('shop/_schema/kits/kits.schema.md', ['---', 'type: object', '---'])
file('shop/kits/Starter.md', ['---', '---'])
file('shop/_schema/makers/makers.schema.md', [
  '---',
  'type: object',
  'properties:',
  '  title: { type: string }',
  '  city: { type: string }',
  '  site: { type: string }',
  '  name: { type: string }',
  '  keys: { type: object }',
  '---',
])
file('shop/makers/Smith A.md', [
  '---',
  'title: Smith',
  'city: Oslo',
  'name: Acme',
  'keys: { properties: { grade: { title: Quality } } }',
  '---',
  'Makes bolts.',
])
file('shop/makers/Smith B.md', ['---', 'title: Smith', '---'])
file('shop/_schema/parts/parts.schema.md', [
  '---',
  'type: object',
  'properties:',
  '  kind: { enum: [constructor, method] }',
  '  maker: { type: string, x-ref: makers }',
  '  kit: { type: string, x-ref: kits }',
  '  norm: { type: string, x-ref: std/norms }',
  '  size: { type: integer }',
  '  page: { type: string, format: uri }',
  '  contact: { type: string, format: uri }',
  '  seen: { type: string }',
  '  tags: { type: array, items: { enum: [a, b] } }',
  '  steps:',
  '    type: array',
  '    items:',
  '      type: object',
  '      properties:',
  '        tool: { type: string }',
  '        state: { oneOf: [{ const: open, title: Wide open }, { const: shut }] }',
  '        see: { type: string }',
  '  spec:',
  '    type: object',
  '    properties:',
  '      grade: { type: string }',
  '      secret: { type: string }',
  '      when: { type: string, format: date }',
  '      load: { type: [number, string, array] }',
  '  prices: { type: array, items: { $ref: "#/$defs/price" } }',
  '  notes: { type: array, items: { $ref: "#/$defs/text" } }',
  '$defs:',
  '  price: { type: number }',
  '  text: { type: string }',
  '---',
])
file('shop/parts/Bolt.md', [
  '---',
  'kind: constructor',
  'maker: "[Smith](../makers/Smith%20A.md)"',
  'kit: "[Starter](../kits/Starter.md)"',
  'norm: "[Norm One](../_references/std/norms/Norm%20One.md)"',
  'size: 10',
  `page: ${LONG_URL}`,
  'contact: mailto:bolts@example.com',
  'seen: 2026-01-02/2026-02-03',
  'tags: [a, a]',
  'steps:',
  '  - tool: saw',
  '    state: open',
  '    see: "[Norm One](../_references/std/norms/Norm%20One.md)"',
  '  - tool: file',
  '    state: shut',
  '    see: "[Smith \\\\[A\\\\]](../makers/Smith%20A.md)"',
  'spec: { grade: "{size}", secret: hush }',
  'prices: [0.5, 0.15, -9, -10, 1200]',
  'notes: ["[Smith](../makers/Smith%20A.md)"]',
  '---',
])
file('shop/parts/Nut.md', [
  '---',
  'kind: method',
  'maker: "[Smith](../makers/Smith%20B.md)"',
  'kit: "[Starter](../kits/Starter.md)"',
  'size: 9',
  '---',
])
file('shop/parts/Washer.md', ['---', 'size: 100', '---'])

const shop = (config: CorpusSiteConfig = {}): Site => loadSite(join(root, 'shop'), { config })
const parts = (parts: NonNullable<CorpusSiteConfig['types']>[string]): Site =>
  shop({ types: { parts } })
const site = shop()
const part = (of: Site, slug: string) => recordBySlug(of, 'parts', slug)!
const partsData = (of: Site) => typeData(of, of.type('parts')!)
const tree = (of: Site, slug: string, path: string) => toTree(displayPath(of, part(of, slug), path))
/** A site with one more part, `Extra`, which holds `lines`. */
const withPart = (lines: string[], config: CorpusSiteConfig = {}): Site => {
  file('shop/parts/Extra.md', ['---', ...lines, '---'])
  try {
    return shop(config)
  } finally {
    rmSync(join(root, 'shop/parts/Extra.md'))
  }
}
const problems = (config: CorpusSiteConfig): string[] => configProblems(config, site.model)

test('the corpora load', () => {
  expect(Object.keys(site.model.corpora)).toEqual(['base', 'std'])
  // The copy of `std` under `_references/` is not written, which is the only thing amiss.
  expect(site.model.errors.filter((error) => !error.includes('_references/'))).toEqual([])
})

describe('the schemas', () => {
  test('a $ref of an inherited field is followed in the schema that declares the field', () => {
    const kinds = (type: string) => site.type(type)!.fields.map((f) => [f.name, f.kind])
    expect(kinds('rules')).toEqual([
      ['weight', 'enum'],
      ['size', 'number'],
      ['box', 'json'],
    ])
    expect(kinds('laws')).toEqual([
      ['weight', 'enum'],
      ['size', 'number'],
      ['box', 'json'],
      ['since', 'date'],
    ])
  })

  test('a $ref to a $ref is followed to the end, and a circle of them ends', () => {
    const defs = {
      a: { $ref: '#/$defs/b', title: 'A' },
      b: { enum: ['x'] },
      c: { $ref: '#/$defs/c' },
    }
    expect(shapeOf({ $ref: '#/$defs/a' }, null, { $defs: defs }).kind).toBe('enum')
    expect(shapeOf({ $ref: '#/$defs/c' }, null, { $defs: defs }).kind).toBe('json')
    // Keywords beside a `$ref` win over the ones it leads to.
    expect(
      shapeOf({ $ref: '#/$defs/b', enum: ['y'] }, null, { $defs: defs }).options[0]!.value,
    ).toBe('y')
  })

  test('the config check follows an inherited field and the items of a list too', () => {
    expect(
      problems({
        types: {
          laws: { columns: ['weight'], sort: 'size', fields: { weight: { values: {} } } },
          parts: { fields: { notes: { show: ['title'] } } },
          makers: { related: [{ label: 'R', from: 'parts', via: 'maker', columns: ['size'] }] },
        },
      }),
    ).toEqual([])
    const inside = problems({ types: { laws: { columns: ['box.lid'], filters: ['box.lid'] } } })
    expect(inside).toEqual([])
    expect(problems({ types: { rules: { columns: ['box.nope'] } } })).toHaveLength(1)
  })

  test('a path through a list holds a value from each item', () => {
    expect(fieldShape(site.type('parts')!.source, 'steps.tool')).toMatchObject({
      kind: 'text',
      list: true,
    })
    const of = parts({ columns: ['title', 'steps.tool'], filters: ['steps.state'] })
    const data = partsData(of)
    expect(data.records[0]!.values).toEqual({
      'steps.tool': ['saw', 'file'],
      'steps.state': ['open', 'shut'],
    })
    expect(facetCounts(data, emptyState())['steps.state']).toEqual({ open: 1, shut: 1 })
  })
})

describe('titles and templates', () => {
  test('a # that is part of the root heading stays', () => {
    expect(site.title).toBe('C#')
    expect(site.intro?.trim()).toBe('Parts for C#.')
    const closed = loadSite(join(root, 'shop'), { rootBody: '# Parts #\r\n\r\nText' })
    expect([closed.title, closed.intro?.trim()]).toEqual(['Parts', 'Text'])
    expect(loadSite(join(root, 'shop'), { rootBody: '#  \nText' }).title).toBe('shop')
  })

  test('a place may hold spaces, and a value that reads as a place is left as it is', () => {
    const of = parts({ title: '{ kind } {name}', summary: '{spec.grade} is {size}' })
    expect(part(of, 'bolt').title).toBe('constructor Bolt')
    expect(part(of, 'bolt').summary).toBe('{size} is 10')
  })

  test('a place inside an object or a list gives the label of an enum value, and a date in words', () => {
    expect(part(parts({ summary: '{steps.state}' }), 'bolt').summary).toBe('Wide open, shut')
    const of = withPart(['spec: { when: 2026-01-02 }'], {
      types: { parts: { summary: '{spec.when}' } },
    })
    expect(part(of, 'extra').summary).toBe('Jan 2, 2026')
    // Text that is a link gives the link's text, named by the config or not.
    expect(part(parts({ summary: '{notes}' }), 'bolt').summary).toBe('Smith')
    expect(part(parts({ summary: '{steps.see}', columns: ['steps.see'] }), 'bolt').summary).toBe(
      'Norm One, Smith [A]',
    )
  })
})

describe('the config', () => {
  test('a hidden field is off the columns, and a hidden key off the object that holds it', () => {
    const of = parts({
      columns: ['title', 'size', 'kind'],
      fields: { size: { hidden: true }, 'spec.secret': { hidden: true } },
    })
    expect(partsData(of).columns).toEqual(['kind'])
    const spec = fieldSections(of, part(of, 'bolt'))[0]!.rows.find((r) => r.field.name === 'spec')!
    expect(treeText(toTree(spec.value))).toBe('Grade: {size}')
  })

  test('a hidden key is off the text of the object too, so search does not find it', () => {
    const fields = { 'spec.secret': { hidden: true } }
    const of = parts({ columns: ['spec'], summary: '{spec}', fields })
    expect(part(of, 'bolt').summary).toBe('Grade: {size}')
    expect(JSON.stringify(searchData(of))).not.toContain('hush')
    // An item with nothing left to show gets no bullet.
    const all = { 'steps.tool': { hidden: true }, 'steps.state': { hidden: true } }
    const other = withPart(['steps: [{ tool: saw }, { tool: file, see: Look }]'], {
      types: { parts: { fields: all } },
    })
    expect(displayPath(other, part(other, 'extra'), 'steps')).toMatchObject({
      kind: 'list',
      items: [{ kind: 'object', entries: [{ label: 'See' }] }],
    })
  })

  test('a field drawn with something beside its value is no filter, unless it is a text box', () => {
    const mark = { when: { size: 10 }, label: 'Top' }
    const filters = ['kind', 'maker', 'size']
    const fields = { kind: { mark }, maker: { show: ['city'] } }
    const of = parts({ filters, fields })
    expect(of.type('parts')!.filters).toEqual(['size'])
    expect(
      problems({
        types: { parts: { filters, fields, defaultFilters: { maker: 'makers/smith-a' } } },
      }),
    ).toHaveLength(1)
    const text = parts({ filters, fields: { maker: { show: ['city'], control: 'search' } } })
    const data = partsData(text)
    const filter = { kind: 'text' as const, value: 'oslo' }
    const found = filterRecords(data, { ...emptyState(), filters: { maker: filter } })
    expect(found.map((r) => r.id)).toEqual(['Bolt'])
  })

  test('order places the default filters, and a list of filters keeps its own order', () => {
    const fields = { size: { order: -1 } }
    expect(parts({}).type('parts')!.filters).toEqual([
      'kind',
      'maker',
      'kit',
      'norm',
      'size',
      'tags',
    ])
    const of = parts({ fields })
    expect(of.type('parts')!.filters).toEqual(['size', 'kind', 'maker', 'kit', 'norm', 'tags'])
    expect(partsData(of).fields[0]!.name).toBe('size')
    expect(parts({ fields, filters: ['kind', 'size'] }).type('parts')!.filters).toEqual([
      'kind',
      'size',
    ])
  })

  test('a derived field takes field settings, except those for a value a record holds', () => {
    const derived = { made: { label: 'Made', count: { from: 'parts', via: 'maker' } } }
    const columns = ['title', 'made']
    const makers = {
      columns,
      derived,
      fields: { made: { note: 'Counted.', format: 'text' as const } },
    }
    const of = shop({ types: { makers } })
    expect(of.field(of.type('makers')!, 'made')).toMatchObject({ label: 'Made', note: 'Counted.' })
    const unit = { label: 'Parts', format: { kind: 'number' as const, unit: 'parts' } }
    const named = shop({
      types: { makers: { derived, summary: '{made}', fields: { made: unit } } },
    })
    const smith = recordBySlug(named, 'makers', 'smith-a')!
    expect(named.field(smith.type, 'made')!.label).toBe('Parts')
    expect(smith.summary).toBe('1 parts')
    expect(toTree(displayPath(named, smith, 'made'))).toBe('1 parts')
    const mark = { when: { city: 'Oslo' }, label: 'North' }
    expect(
      problems({ types: { makers: { columns, derived, fields: { made: { mark } } } } }),
    ).toEqual(['types.makers.fields.made.mark: is not for a derived field, which is a number'])
  })

  test('a default filter must be a filter the type has, by default or by its list', () => {
    expect(problems({ types: { parts: { defaultFilters: { kind: 'method' } } } })).toEqual([])
    expect(problems({ types: { parts: { defaultFilters: { seen: 'x' } } } })).toEqual([
      'types.parts.defaultFilters: "seen" is not one of the type\'s filters. Filters: kind, maker, kit, norm, size, tags',
    ])
    const fields = { kind: { control: 'hidden' as const } }
    expect(
      problems({ types: { parts: { defaultFilters: { kind: 'method' }, fields } } }),
    ).toHaveLength(1)
    const shown = {
      filters: ['notes', 'kind'],
      fields: { notes: { show: ['city'], control: 'select' as const } },
    }
    expect(parts(shown).type('parts')!.filters).toEqual(['kind'])
    // An object has no control, so listing it does not make it a filter.
    const spec = { filters: ['spec', 'kind'], defaultFilters: { spec: 'x' } }
    expect(problems({ types: { parts: spec } })).toEqual([
      'types.parts.defaultFilters: "spec" is not one of the type\'s filters. Filters: kind',
    ])
  })

  test('filters that is no list is a problem of the config, not a crash', () => {
    expect(parts({ filters: null as never }).type('parts')!.filters).toHaveLength(6)
    expect(problems({ types: { parts: { filters: 'ab' as never } } })[0]).toContain(
      'types.parts.filters: type "parts" has no field "a"',
    )
  })

  test('a synonym is a word: an empty one would match every record', () => {
    expect(problems({ searchSynonyms: [['bolt', ' ']] })).toEqual([
      'searchSynonyms: must be a list of lists of words, none of them empty',
    ])
  })
})

describe('the data files', () => {
  test('the default sort works for a field that is no column and no filter', () => {
    const of = parts({ columns: ['title'], filters: ['kind'], sort: '-size' })
    const data = partsData(of)
    const start = parseState('', data.fields, of.type('parts')!.sort)
    expect(filterRecords(data, start).map((r) => r.id)).toEqual(['Washer', 'Bolt', 'Nut'])
    expect(data.columns).toEqual([])
    // The search box does not find a record by a value no reader sees.
    expect(filterRecords(data, { ...start, query: '100' })).toEqual([])
    const nested = partsData(parts({ columns: ['title'], filters: [], sort: 'spec.grade' }))
    expect(nested.fields.map((f) => f.name)).toEqual(['spec.grade'])
    // A mark, which a field no one sees does not need, would make its numbers sort as text.
    const mark = { when: { kind: 'method' }, label: 'M' }
    const marked = parts({
      columns: ['title'],
      filters: [],
      sort: 'size',
      fields: { size: { mark } },
    })
    const inOrder = parseState('', partsData(marked).fields, marked.type('parts')!.sort)
    expect(filterRecords(partsData(marked), inOrder).map((r) => r.id)).toEqual([
      'Nut',
      'Bolt',
      'Washer',
    ])
  })

  test('a URL past the text limit is whole, so its link works', () => {
    expect(partsData(parts({ columns: ['page'] })).records[0]!.values['page']).toBe(LONG_URL)
  })

  test('a matrix orders the values of a number field by number', () => {
    const view = {
      kind: 'matrix' as const,
      label: 'M',
      rows: 'kit',
      columns: 'prices',
      cell: 'size',
    }
    const of = parts({ views: [{ ...view, slug: 'm' }] })
    const matrix = matrixData(of, of.views()[0]!)
    expect(matrix.columns.map((c) => c.title)).toEqual(['-10', '-9', '0.15', '0.5', '1200'])
  })

  test('dates on a matrix and numbers above groups of rows come in their own order', () => {
    const view = {
      kind: 'matrix' as const,
      label: 'M',
      rows: 'since',
      columns: 'weight',
      cell: 'id',
    }
    file('shop/laws/Ohm.md', ['---', 'weight: light', 'since: 1827-01-02', '---'])
    file('shop/laws/Moore.md', ['---', 'weight: light', 'since: 1965-04-19', '---'])
    const laws = shop({ types: { laws: { views: [{ ...view, slug: 'm' }] } } })
    rmSync(join(root, 'shop/laws/Ohm.md'))
    rmSync(join(root, 'shop/laws/Moore.md'))
    expect(matrixData(laws, laws.views()[0]!).rows.map((row) => row.title)).toEqual([
      'Jul 5, 1687',
      'Jan 2, 1827',
      'Apr 19, 1965',
    ])
    // The config does not name `spec.when`, and gives `seen`, a plain string, the format of a date.
    const more = ['kit: "[Starter](../kits/Starter.md)"', 'spec: { when: 2025-12-01 }']
    const groups = (groupBy: string, lines: string[] = more, locale = 'en') => {
      const related = [{ label: 'R', from: 'parts', via: 'kit', columns: ['kind'], groupBy }]
      const of = withPart(lines, {
        locale,
        types: { kits: { related }, parts: { fields: { seen: { format: 'date' } } } },
      })
      const [table] = relatedTables(of, recordBySlug(of, 'kits', 'starter')!)
      return table!.groups.map((g) => g.label)
    }
    file('shop/parts/Pin.md', [
      '---',
      more[0]!,
      'spec: { when: 2026-04-01 }',
      'seen: 2026-04-01',
      '---',
    ])
    try {
      expect(groups('size', [more[0]!])).toEqual(['9', '10', 'Other'])
      // Parts of a number compare by size, also in a place the config does not name.
      const loads = (a: string, b: string, c: string) => {
        file('shop/parts/Bar.md', ['---', more[0]!, `spec: { load: ${a} }`, '---'])
        file('shop/parts/Cog.md', ['---', more[0]!, `spec: { load: ${c} }`, '---'])
        return groups('spec.load', [more[0]!, `spec: { load: ${b} }`])
      }
      expect(loads('0.5', '0.25', '1')).toEqual(['0.25', '0.5', '1', 'Other'])
      expect(loads('-5', '-10', '3')).toEqual(['-10', '-5', '3', 'Other'])
      // A text that starts with a number, and a list, stand beside the number.
      expect(loads('3', '2-3', '2')).toEqual(['2', '2-3', '3', 'Other'])
      expect(loads('10', '[1, 2]', '2')).toEqual(['1, 2', '2', '10', 'Other'])
      expect(loads('n/a', '10', '9 kN')).toEqual(['9 kN', '10', 'n/a', 'Other'])
      // A number counts as what the record holds: 12000 is written "12,000".
      file('shop/parts/Bar.md', ['---', more[0]!, 'size: 12000', '---'])
      file('shop/parts/Cog.md', ['---', more[0]!, 'size: 13', '---'])
      expect(groups('size', [more[0]!, 'size: 1200'])).toEqual([
        '9',
        '10',
        '13',
        '1200',
        '12,000',
        'Other',
      ])
      // German writes a million with dots, which is no version.
      file('shop/parts/Bar.md', ['---', more[0]!, 'size: 1200000', '---'])
      expect(groups('size', [more[0]!, 'size: 80000'], 'de')).toEqual([
        '9',
        '10',
        '13',
        '80.000',
        '1.200.000',
        'Other',
      ])
      // YAML reads the version 1.9 as a number.
      expect(loads('1.9', '1.10.0', '1.2.3')).toEqual(['1.2.3', '1.9', '1.10.0', 'Other'])
      expect(loads('Step 10', 'Step 2', 'Step 1')).toEqual(['Step 1', 'Step 2', 'Step 10', 'Other'])
      rmSync(join(root, 'shop/parts/Cog.md'))
      rmSync(join(root, 'shop/parts/Bar.md'))
      expect(groups('spec.when')).toEqual(['Dec 1, 2025', 'Apr 1, 2026', 'Other'])
      expect(groups('seen', [more[0]!, 'seen: 2025-12-01'])).toEqual([
        'Dec 1, 2025',
        '2026-01-02/2026-02-03',
        'Apr 1, 2026',
        'Other',
      ])
      // A year alone sorts among the dates.
      file('shop/parts/Bar.md', ['---', more[0]!, 'seen: 2025-12-01', '---'])
      expect(groups('seen', [more[0]!, 'seen: 2026'])).toEqual([
        'Dec 1, 2025',
        '2026',
        '2026-01-02/2026-02-03',
        'Apr 1, 2026',
        'Other',
      ])
    } finally {
      for (const name of ['Bar', 'Cog'])
        rmSync(join(root, `shop/parts/${name}.md`), { force: true })
      rmSync(join(root, 'shop/parts/Pin.md'))
    }
  })

  test('a list of values that the table draws as links is whole too', () => {
    const long = 'x'.repeat(200)
    const values = (lines: string[], fields = {}) => {
      const columns = ['page', 'seen', 'contact']
      const of = withPart(lines, { types: { parts: { columns, fields } } })
      return partsData(of).records.find((r) => r.id === 'Extra')!.values
    }
    const mail = `mailto:${long}@example.com`
    const web = `http://example.com/${long}`
    expect(values([`contact: ${mail}`, `seen: ${web}`])).toMatchObject({ contact: mail, seen: web })
    const cut = values([`seen: ${long}`], { seen: { format: 'link' } })['seen'] as string
    expect(cut).toHaveLength(160)
  })

  test('distinct counts two records with one title as two', () => {
    const count = { from: 'parts', via: 'kit', distinct: 'maker' }
    const of = shop({ types: { kits: { derived: { makers: { label: 'Makers', count } } } } })
    expect(of.derivedValue(recordBySlug(of, 'kits', 'starter')!, 'makers')).toBe(2)
  })

  test('distinct counts what a link names once, and a reference that names nothing by its text', () => {
    const makers = (distinct: string, more: string[] = []) => {
      const count = { from: 'parts', via: 'kit', distinct }
      const types = { kits: { derived: { n: { label: 'N', count } } } }
      const of = withPart(['kit: "[Starter](../kits/Starter.md)"', ...more], { types })
      return of.derivedValue(recordBySlug(of, 'kits', 'starter')!, 'n')
    }
    // Two labels for one record, and the same number twice.
    expect(makers('notes', ['notes: ["[Another name](../makers/Smith%20A.md)"]'])).toBe(1)
    expect(makers('size', ['size: 9'])).toBe(2)
    expect(makers('maker', ['maker: "[Gone](../makers/Gone.md)"'])).toBe(3)
    expect(makers('maker.title')).toBe(1)
  })

  test('a matrix holds a record once in a cell, and groups rows by the name of their record', () => {
    const view = {
      kind: 'matrix' as const,
      label: 'M',
      rows: 'maker',
      columns: 'tags',
      cell: 'size',
    }
    const by = (groupRowsBy: string) => {
      const of = parts({ views: [{ ...view, slug: 'm', groupRowsBy }] })
      return matrixData(of, of.views()[0]!)
    }
    expect(by('id').rows[0]!.cells[0]).toHaveLength(1)
    expect(by('id').groups.map((g) => g.label)).toEqual(['Smith A', 'Smith B'])
    // The type has a `name` field, which one of the two makers fills.
    expect(by('name').groups.map((g) => g.label)).toEqual(['Acme'])
    expect(by('name').rows.map((row) => row.group)).toEqual(['acme', null])
    const rows = { ...view, rows: 'kit' }
    const titled = shop({
      types: {
        kits: { title: 'Kit {name}' },
        parts: { views: [{ ...rows, slug: 'k', groupRowsBy: 'title' }] },
      },
    })
    expect(matrixData(titled, titled.views()[0]!).groups[0]!.label).toBe('Kit Starter')
  })
})

describe('values as a page shows them', () => {
  const value = (of: Site, name: string) =>
    displayField(of, part(of, 'bolt'), of.field(of.type('parts')!, name)!)

  test('a mailto URL is a link on a record page, as in a table', () => {
    expect(value(site, 'contact')).toMatchObject({ kind: 'link', href: 'mailto:bolts@example.com' })
  })

  test('text that only starts with a date is written as it came', () => {
    const of = parts({ fields: { seen: { format: 'date' } } })
    expect(value(of, 'seen')).toMatchObject({ text: '2026-01-02/2026-02-03' })
    const at = (text: string) => formatDate(text, { kind: 'datetime' }, 'en-GB')
    expect(at('2026-01-02T03:04:05.678Z')).toBe('2 Jan 2026, 03:04')
    expect(at('2026-01-02 03:04:05 +01:00')).toBe('2 Jan 2026, 03:04')
    expect(at('2026-01-02')).toBe('2 Jan 2026')
    expect(at('2026-01-02\n')).toBe('2 Jan 2026')
  })

  test('a link is read as the validator reads it: escapes, <...>, parentheses and a title', () => {
    expect(parseWholeLink('[Draft \\[old\\]](a%20b.md)')).toEqual({
      text: 'Draft [old]',
      href: 'a%20b.md',
    })
    expect(parseWholeLink('[x](<../a (b).md>)')).toEqual({ text: 'x', href: '../a (b).md' })
    expect(parseWholeLink('[x](../a_(b).md "T")')).toEqual({ text: 'x', href: '../a_(b).md' })
    expect(parseWholeLink('[x](../b.md (T))')).toEqual({ text: 'x', href: '../b.md' })
    expect(parseWholeLink('[x](with space.md)')).toEqual({ text: 'x', href: 'with space.md' })
    expect(parseWholeLink('[x](a.md) and [y](b.md)')).toBeNull()
    expect(parseWholeLink("[x](a\\(b.md 'T')")).toEqual({ text: 'x', href: 'a(b.md' })
    expect(parseWholeLink('[[A|]]')).toEqual({ text: 'A', href: 'A' })
    for (const none of ['[x]()', '[x](<>)', '[x]( )', '[x](a > b)', '[x](a < b)'])
      expect(parseWholeLink(none), none).toBeNull()
    expect(oneLine('[Draft \\[old\\]](a.md)')).toBe('Draft [old]')
  })

  test('a link in an object leaves the site when its record does', () => {
    const of = shop({ corpora: { std: { href: 'https://std.example.com' } } })
    const link = {
      text: 'Norm One',
      url: 'https://std.example.com/norms/norm-one/',
      external: true,
    }
    expect(tree(of, 'bolt', 'norm')).toEqual(link)
    expect(tree(of, 'bolt', 'steps.see')).toEqual([
      link,
      { text: 'Smith [A]', url: '/makers/smith-a/' },
    ])
  })

  test('a link in an object to a record of a hidden type is text, not missing', () => {
    const of = shop({ types: { makers: { hidden: true } } })
    const { items } = displayPath(of, part(of, 'bolt'), 'steps.see') as { items: unknown[] }
    expect(items[1]).toEqual({ kind: 'text', text: 'Smith [A]', code: false })
  })

  test('show reaches a record of a referenced corpus from a link in an object', () => {
    const of = parts({ fields: { 'steps.see': { show: ['title'] } } })
    expect(of.namedAt(part(of, 'bolt'), 'steps.see').map((r) => r.title)).toEqual([
      'Norm One',
      'Smith',
    ])
  })

  test('show leaves out an empty place with its text, and brackets that hold nothing', () => {
    // Smith A has a city and a name, Smith B neither.
    for (const [template, both, none] of [
      ['{title} ({city}) made it', 'Smith ( Oslo ) made it', 'Smith made it'],
      ['{title} [{city}]', 'Smith [ Oslo ]', 'Smith'],
      ['{title} ({city}, {name})', 'Smith ( Oslo , Acme )', 'Smith'],
      ['{title} (from {city})', 'Smith (from Oslo )', 'Smith'],
      ['{title} ([{city}])', 'Smith ([ Oslo ])', 'Smith'],
      ['f() {title}', 'f() Smith', 'f() Smith'],
      // Smith A has no site.
      ['{title} ({city}) ({site})', 'Smith ( Oslo )', 'Smith'],
      ['{title} ({site}, {city})', 'Smith ( Oslo )', 'Smith'],
      ['{title} ({city}, {site})', 'Smith ( Oslo )', 'Smith'],
      ['{title} [{city}]: {site}', 'Smith [ Oslo ]', 'Smith'],
      ['{site}: {title}', 'Smith', 'Smith'],
      ['{title}, see f() {site}', 'Smith', 'Smith'],
      ['{site} | {title}', 'Smith', 'Smith'],
      ['{site} - {title}', 'Smith', 'Smith'],
      // What stands right before a value or around it is part of it.
      ['{site} #{title}', '# Smith', '# Smith'],
      ['{site} -{title}', '- Smith', '- Smith'],
      ['{site} "{title}"', '" Smith "', '" Smith "'],
    ] as const) {
      const of = parts({ fields: { maker: { show: template } } })
      expect(treeText(tree(of, 'bolt', 'maker')), template).toBe(both)
      expect(treeText(tree(of, 'nut', 'maker')), template).toBe(none)
    }
  })

  test('show with nothing to show keeps the link', () => {
    for (const show of ['{city}', 'by {city}.']) {
      const of = parts({ fields: { maker: { show } } })
      expect(tree(of, 'nut', 'maker')).toEqual({ text: 'Smith', url: '/makers/smith-b/' })
    }
  })

  test('a mark is drawn on a field inside an object', () => {
    const mark = { when: { size: 10 }, label: 'Top' }
    const of = parts({ fields: { 'spec.grade': { mark } } })
    expect(treeText(tree(of, 'bolt', 'spec.grade'))).toBe('{size} Top')
    expect(treeText(toTree(value(of, 'spec')))).toBe('Grade: {size} Top · Secret: hush')
    // Also where another record's schema names the keys.
    const keysFrom = { ref: 'maker', schemaAt: 'keys' }
    const keyed = parts({ fields: { spec: { keysFrom }, 'spec.grade': { mark } } })
    expect(treeText(toTree(value(keyed, 'spec')))).toBe('Quality: {size} Top · Secret: hush')
  })
})

describe('searching and filtering', () => {
  test('plain text keeps an underscore in a word and what follows a "less than"', () => {
    expect(plainText('Set `BOLT_HOME` if a < b.\n\nMore.\n\n> Quoted.')).toBe(
      'Set BOLT_HOME if a < b. More. Quoted.',
    )
    expect(
      plainText('_so_ <b class="x">it</b> __is__<br/><!-- a > b --> <https://example.com/a>'),
    ).toBe('so it is https://example.com/a')
  })

  test('long runs of one character take no time to read', () => {
    const start = performance.now()
    plainText(`a${'_'.repeat(100_000)}b ${'<a '.repeat(20_000)}`)
    parseWholeLink(`[x](${' '.repeat(100_000)}x y`)
    parseWholeLink(`[x](${'('.repeat(20_000)}`)
    expect(performance.now() - start).toBeLessThan(2000)
  })

  test('a type the index does not have finds nothing', () => {
    const index = prepareSearch(searchData(site))
    expect(search(index, 'smith').total).toBeGreaterThan(0)
    expect(search(index, 'smith', { type: 'Nope' })).toEqual({ total: 0, hits: [] })
  })

  test('a word no field holds asks for no snippet', () => {
    const index = prepareSearch(searchData(shop({ types: { makers: { summary: 'Of {city}' } } })))
    expect(search(index, 'smith oslo zebra').hits[0]).toMatchObject({ title: 'Smith', snippet: '' })
    expect(search(index, 'smith makes bolts').hits[0]!.snippet).toBe('Makes bolts.')
  })

  test('a value named like a property of every object is counted', () => {
    const counts = facetCounts(partsData(site), emptyState())['kind']!
    expect(counts['constructor']).toBe(1)
    expect(counts['toString']).toBeUndefined()
  })

  test('a number filter drops a bound that is no number', () => {
    const { fields } = tasks()
    expect(parseState('points=abc', fields)).toEqual(emptyState())
    expect(parseState('points=abc..9', fields).filters['points']).toEqual({
      kind: 'range',
      min: null,
      max: '9',
    })
  })

  test('numbers in a select come in number order', () => {
    const data = partsData(parts({ filters: ['size'], fields: { size: { control: 'select' } } }))
    const size = data.fields.find((f) => f.name === 'size')!
    expect(filterOptions(size, data).map((o) => o.value)).toEqual(['9', '10', '100'])
    const prices = parts({ filters: ['prices'], fields: { prices: { control: 'select' } } })
    const [field] = partsData(prices).fields.filter((f) => f.name === 'prices')
    expect(filterOptions(field!, partsData(prices)).map((o) => o.value)).toEqual([
      '-10',
      '-9',
      '0.15',
      '0.5',
      '1200',
    ])
  })
})

test('the dev server loads again for a file of the corpus, not of a folder beside it', async () => {
  let plugin: { configureServer: (server: unknown) => void } | undefined
  const setup = corpusSite({ root: CORPUS }).hooks['astro:config:setup'] as (
    arg: unknown,
  ) => unknown
  await setup({
    config: { root: new URL('../', import.meta.url), base: '/' },
    injectRoute: () => {},
    addWatchFile: () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    updateConfig: (config: { vite: { plugins: (typeof plugin)[] } }) => {
      plugin = config.vite.plugins[0]
    },
  })
  let change: (path: string) => void = () => {}
  const send = vi.fn()
  plugin!.configureServer({
    watcher: { add: () => {}, on: (_: string, fn: typeof change) => (change = fn) },
    hot: { send },
  })
  vi.useFakeTimers()
  try {
    change(`${CORPUS}-site/astro.config.mjs`)
    vi.runAllTimers()
    expect(send).not.toHaveBeenCalled()
    change(join(CORPUS, 'books/Walden.md'))
    vi.runAllTimers()
    expect(send).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})
