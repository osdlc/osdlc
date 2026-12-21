/** Live-preview decoration tests for the emphasis plugin. */

import { describe, expect, test } from 'vitest'
import { inlineDecorations, makeState } from '../helpers.ts'

describe('inline emphasis', () => {
  test('bold and italic delimiters hide, styling marks stay', () => {
    const state = makeState('**bold** and *em*\n\nx', { selection: 19 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 0, to: 8, kind: 'mark', class: 'cm-strong' }),
    )
    expect(decos).toContainEqual(expect.objectContaining({ from: 0, to: 2, kind: 'hide' }))
    expect(decos).toContainEqual(expect.objectContaining({ from: 6, to: 8, kind: 'hide' }))
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 13, to: 17, kind: 'mark', class: 'cm-em' }),
    )
    expect(decos).toContainEqual(expect.objectContaining({ from: 13, to: 14, kind: 'hide' }))
    expect(decos).toContainEqual(expect.objectContaining({ from: 16, to: 17, kind: 'hide' }))
  })

  test('strikethrough and ==highlight==', () => {
    const state = makeState('~~gone~~ ==hi==\n\nx', { selection: 17 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 0, to: 8, kind: 'mark', class: 'cm-strikethrough' }),
    )
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 9, to: 15, kind: 'mark', class: 'cm-highlight' }),
    )
    expect(decos).toContainEqual(expect.objectContaining({ from: 9, to: 11, kind: 'hide' }))
    expect(decos).toContainEqual(expect.objectContaining({ from: 13, to: 15, kind: 'hide' }))
  })
})
