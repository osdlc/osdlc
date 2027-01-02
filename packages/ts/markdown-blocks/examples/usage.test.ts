import { expect, test } from 'vitest'

import { classifyLines, LINE_KINDS, lines } from '@osdlc/markdown-blocks'
import type { LineKind } from '@osdlc/markdown-blocks'

test('the README quick start', () => {
  const note = '> # Title\n> text\nmore\n\n```\n# not a heading\n```\n'

  const info = classifyLines(note)
  expect(info.map((line) => line.kind)).toEqual([
    'atx-heading',
    'paragraph',
    'paragraph',
    'blank',
    'code-fence',
    'fenced-code',
    'code-fence',
  ])
  expect(info[2]!.lazy).toBe(true)
  expect(info[2]!.containers).toEqual([{ kind: 'block-quote', line: 0 }])

  const kept = [...lines(note, { skip: ['code-fence', 'fenced-code'] })]
  expect(kept.map((line) => [line.index, line.text])).toEqual([
    [0, '> # Title'],
    [1, '> text'],
    [2, 'more'],
    [3, ''],
  ])
})

test('the containers example from the guide', () => {
  const [first] = classifyLines('> 1. a')
  expect(first!.containers).toEqual([
    { kind: 'block-quote', line: 0 },
    { kind: 'list-item', line: 0, marker: '.', start: 1, contentColumn: 5 },
  ])
  expect(first!.contentStart).toBe(5)
})

test('every kind but code, HTML and frontmatter', () => {
  const skip: LineKind[] = ['frontmatter', 'code-fence', 'fenced-code', 'html']
  expect(LINE_KINDS).toHaveLength(15)
  const note = '---\ntitle: A\n---\n<div>\nx\n</div>\n\n| a | b |\n| - | - |\nbody\n'
  const kept = [...lines(note, { skip })].map((line) => line.info.kind)
  expect(kept).toEqual(['blank', 'table-header', 'table-delimiter', 'table-row'])
})
