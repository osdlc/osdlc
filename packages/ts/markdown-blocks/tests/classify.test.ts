/**
 * What the suite cannot hold: object identity, UTF-16 offsets, and deep
 * containers. tests/linear.test.ts times the inputs that were once slow.
 */
import { expect, test } from 'vitest'

import { classifyLines, lines } from '../src/index.ts'

test('lines of one container share its object', () => {
  const info = classifyLines('- a\n  b\n- c\n')
  expect(info[0]!.containers[0]).toBe(info[1]!.containers[0])
  expect(info[2]!.containers[0]).not.toBe(info[0]!.containers[0])
})

test('lines gives UTF-16 offsets into the source', () => {
  const source = '😀 a\r\nb'
  const got = [...lines(source)]
  expect(got.map((l) => [l.start, l.end, source.slice(l.start, l.end)])).toEqual([
    [0, 4, '😀 a'],
    [6, 7, 'b'],
  ])
})

test('a leading byte order mark is not part of the first line', () => {
  const [first] = [...lines('\ufeff# a')]
  expect([first!.start, first!.text, first!.info.kind]).toEqual([1, '# a', 'atx-heading'])
})

test('every level of deeply nested items is a container', () => {
  const source = Array.from({ length: 1500 }, (_, i) => `${' '.repeat(i * 2)}- a`).join('\n')
  expect(classifyLines(source).at(-1)!.containers).toHaveLength(1500)
})
