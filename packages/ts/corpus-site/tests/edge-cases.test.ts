import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { configProblems, type CorpusSiteConfig } from '../src/config.ts'
import { matrixData, searchData, typeData } from '../src/data.ts'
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
  '$defs:',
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
  '---',
])
file('shop/makers/Smith A.md', ['---', 'title: Smith', 'city: Oslo', '---', 'Makes bolts.'])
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
    ])
    expect(kinds('laws')).toEqual([
      ['weight', 'enum'],
      ['size', 'number'],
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
  })

  test('a place may hold spaces, and a value that reads as a place is left as it is', () => {
    const of = parts({ title: '{ kind } {name}', summary: '{spec.grade} is {size}' })
    expect(part(of, 'bolt').title).toBe('constructor Bolt')
    expect(part(of, 'bolt').summary).toBe('{size} is 10')
  })

  test('a place inside an object or a list gives the label of an enum value', () => {
    expect(part(parts({ summary: '{steps.state}' }), 'bolt').summary).toBe('Wide open, shut')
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
  })

  test('a URL past the text limit is whole, so its link works', () => {
    expect(partsData(parts({ columns: ['page'] })).records[0]!.values['page']).toBe(LONG_URL)
  })

  test('distinct counts two records with one title as two', () => {
    const count = { from: 'parts', via: 'kit', distinct: 'maker' }
    const of = shop({ types: { kits: { derived: { makers: { label: 'Makers', count } } } } })
    expect(of.derivedValue(recordBySlug(of, 'kits', 'starter')!, 'makers')).toBe(2)
  })

  test('a matrix holds a record once in a cell, and groups rows by the title of their record', () => {
    const view = {
      kind: 'matrix' as const,
      label: 'M',
      rows: 'maker',
      columns: 'tags',
      cell: 'size',
    }
    const of = parts({ views: [{ ...view, slug: 'm', groupRowsBy: 'name' }] })
    const matrix = matrixData(of, of.views()[0]!)
    expect(matrix.rows[0]!.cells[0]).toHaveLength(1)
    expect(matrix.groups.map((g) => g.label)).toEqual(['Smith A', 'Smith B'])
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
  })

  test('a link is read as the validator reads it: escapes, <...>, parentheses and a title', () => {
    expect(parseWholeLink('[Draft \\[old\\]](a%20b.md)')).toEqual({
      text: 'Draft [old]',
      href: 'a%20b.md',
    })
    expect(parseWholeLink('[x](<../a (b).md>)')).toEqual({ text: 'x', href: '../a (b).md' })
    expect(parseWholeLink('[x](../a_(b).md "T")')).toEqual({ text: 'x', href: '../a_(b).md' })
    expect(parseWholeLink('[x](with space.md)')).toEqual({ text: 'x', href: 'with space.md' })
    expect(parseWholeLink('[x](a.md) and [y](b.md)')).toBeNull()
    expect(parseWholeLink('[x]()')).toBeNull()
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

  test('show leaves out a bracket around an empty place, and never the record', () => {
    const show = (text: string) => parts({ fields: { maker: { show: text } } })
    expect(treeText(tree(show('{title} ({city}) made it'), 'bolt', 'maker'))).toBe(
      'Smith ( Oslo ) made it',
    )
    expect(treeText(tree(show('{title} ({city}) made it'), 'nut', 'maker'))).toBe('Smith made it')
    expect(tree(show('{city}'), 'nut', 'maker')).toEqual({ text: 'Smith', url: '/makers/smith-b/' })
  })

  test('a mark is drawn on a field inside an object', () => {
    const mark = { when: { size: 10 }, label: 'Top' }
    const of = parts({ fields: { 'spec.grade': { mark } } })
    expect(treeText(tree(of, 'bolt', 'spec.grade'))).toBe('{size} Top')
    expect(treeText(toTree(value(of, 'spec')))).toBe('Grade: {size} Top · Secret: hush')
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
