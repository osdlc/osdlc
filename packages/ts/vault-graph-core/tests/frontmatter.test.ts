import { test } from 'vitest'
import assert from 'node:assert/strict'
import { extractFrontmatterLinks, trimFrontmatter } from '../src/frontmatter.ts'

test('frontmatter: wikilinks carry their field name', () => {
  const links = extractFrontmatterLinks({
    variationOf: '[[plants/lady-fern]]',
    shadedBy: ['[[trees/oak]]', '[[trees/elm]]'],
    nested: { deep: '[[somewhere|Alias]]' },
    plain: 'no link here',
  })
  assert.deepEqual(links, [
    { target: 'plants/lady-fern', field: 'variationOf' },
    { target: 'trees/oak', field: 'shadedBy' },
    { target: 'trees/elm', field: 'shadedBy' },
    { target: 'somewhere', field: 'nested' },
  ])
})

test('frontmatter: trimFrontmatter keeps scalars and scalar arrays, drops noise', () => {
  const fm = trimFrontmatter({
    title: 'dropped (promoted)',
    tags: ['dropped'],
    difficulty: 'beginner',
    height: 900,
    essential: true,
    aliases: ['a', 'b'],
    nested: { obj: 1 },
    mixed: ['ok', { not: 'ok' }],
  })
  assert.deepEqual(fm, {
    difficulty: 'beginner',
    height: 900,
    essential: true,
    aliases: ['a', 'b'],
    mixed: ['ok'],
  })
})

test('frontmatter: a self-referential YAML anchor does not blow the stack', () => {
  const cyclicObject: Record<string, unknown> = { link: '[[target]]' }
  cyclicObject.self = cyclicObject
  const cyclicArray: unknown[] = ['[[in-array]]']
  cyclicArray.push(cyclicArray)

  assert.deepEqual(extractFrontmatterLinks({ related: cyclicObject, list: cyclicArray }), [
    { target: 'target', field: 'related' },
    { target: 'in-array', field: 'list' },
  ])
})

test('frontmatter: a value shared by two keys is visited under each key', () => {
  const shared = ['[[anchored]]']
  assert.deepEqual(extractFrontmatterLinks({ a: shared, b: shared }), [
    { target: 'anchored', field: 'a' },
    { target: 'anchored', field: 'b' },
  ])
})

test('frontmatter: the `\\|` escape a table cell needs is not part of the target', () => {
  assert.deepEqual(extractFrontmatterLinks({ related: '[[Note\\|Alias]]', h: '[[Note#H\\|a]]' }), [
    { target: 'Note', field: 'related' },
    { target: 'Note', field: 'h' },
  ])
})

test('frontmatter: trimFrontmatter does not split a surrogate pair', () => {
  const summary = trimFrontmatter({ summary: 'a'.repeat(499) + '😀' + 'tail' }).summary as string
  assert.equal(summary, 'a'.repeat(499) + '😀')
  assert.doesNotMatch(summary, /[\uD800-\uDBFF]$/)
})

test('frontmatter: trimFrontmatter keeps a `__proto__` key as data', () => {
  // JSON.parse, like the `yaml` package, keeps `__proto__` as an own key.
  const fm = JSON.parse('{"__proto__": ["a", "b"], "type": "x"}') as Record<string, unknown>
  const scalar = JSON.parse('{"__proto__": "v"}') as Record<string, unknown>
  const out = trimFrontmatter(fm)
  assert.deepEqual(Object.keys(out), ['__proto__', 'type'])
  assert.deepEqual(Object.getOwnPropertyDescriptor(out, '__proto__')?.value, ['a', 'b'])
  assert.equal(Object.getPrototypeOf(out), Object.prototype)
  assert.equal(JSON.stringify(trimFrontmatter(scalar)), '{"__proto__":"v"}')
})

test('frontmatter: a wikilink inside a code span is not harvested', () => {
  assert.deepEqual(
    extractFrontmatterLinks({
      description: 'Write links as `[[Target]]` in prose',
      double: '``a ` [[InDouble]]`` then [[Kept]]',
      unclosed: 'a ` [[Open]]',
      paragraphs: '`a\n\n[[NextPara]]`',
    }),
    [
      { target: 'Kept', field: 'double' },
      { target: 'Open', field: 'unclosed' },
      { target: 'NextPara', field: 'paragraphs' },
    ],
  )
})

test('frontmatter: an escaped backtick opens no code span', () => {
  assert.deepEqual(extractFrontmatterLinks({ escaped: 'See \\`[[Live]]\\` here' }), [
    { target: 'Live', field: 'escaped' },
  ])
})

test('frontmatter: a block start inside a value ends an open code span', () => {
  // The body-link parser's lexer: a heading or list item on the next line
  // starts a block a span cannot reach into, so the backtick before it opens
  // no span and the link is live.
  assert.deepEqual(extractFrontmatterLinks({ h: '`a\n# b [[N]]`', li: '`a\n- [[M]]' }), [
    { target: 'N', field: 'h' },
    { target: 'M', field: 'li' },
  ])
})

test('frontmatter: a markdown link is not harvested', () => {
  assert.deepEqual(extractFrontmatterLinks({ source: '[x](Other.md) and [[Kept]]' }), [
    { target: 'Kept', field: 'source' },
  ])
})
