/** Outline extraction from the syntax tree. */

import { describe, expect, test } from 'vitest'
import { extractOutline } from '../src/index.ts'
import { makeState } from './helpers.ts'

describe('extractOutline', () => {
  test('collects ATX headings with depth, text, and line', () => {
    const state = makeState('# One\n\ntext\n\n## Two\n\n### Three deep\n')
    expect(extractOutline(state)).toEqual([
      { depth: 1, text: 'One', line: 1 },
      { depth: 2, text: 'Two', line: 5 },
      { depth: 3, text: 'Three deep', line: 7 },
    ])
  })

  test('trims closing hash sequences', () => {
    const state = makeState('## Closed ##\n')
    expect(extractOutline(state)).toEqual([{ depth: 2, text: 'Closed', line: 1 }])
  })

  test('an empty heading with a closing sequence has empty text', () => {
    expect(extractOutline(makeState('# a\n\n### ###'))).toEqual([
      { depth: 1, text: 'a', line: 1 },
      { depth: 3, text: '', line: 3 },
    ])
    expect(extractOutline(makeState('# #'))).toEqual([{ depth: 1, text: '', line: 1 }])
  })

  test('a # that is not a closing sequence stays in the text', () => {
    expect(extractOutline(makeState('# C#'))).toEqual([{ depth: 1, text: 'C#', line: 1 }])
  })

  test('empty document yields an empty outline', () => {
    expect(extractOutline(makeState(''))).toEqual([])
  })
})
