/** Live-preview decoration tests for the headings plugin. */

import { describe, expect, test } from 'vitest'
import { inlineDecorations, makeState } from '../helpers.ts'

describe('headings', () => {
  test('hides the # prefix and styles the line', () => {
    const state = makeState('# Title\n\ntext', { selection: 9 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 0, to: 0, kind: 'line', class: 'cm-heading cm-h1' }),
    )
    expect(decos).toContainEqual(expect.objectContaining({ from: 0, to: 2, kind: 'hide' }))
  })

  test('depth maps to cm-h2..h6', () => {
    const state = makeState('### Deep\n\ntext', { selection: 10 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({ kind: 'line', class: 'cm-heading cm-h3' }),
    )
    expect(decos).toContainEqual(expect.objectContaining({ from: 0, to: 4, kind: 'hide' }))
  })
})
