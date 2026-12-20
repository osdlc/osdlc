/** Live-preview decoration tests for the inline-code plugin. */

import { describe, expect, test } from 'vitest'
import { inlineDecorations, makeState } from '../helpers.ts'

describe('inline code', () => {
  test('inline code backticks hide', () => {
    const state = makeState('`code` x\n\nx', { selection: 10 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 0, to: 6, kind: 'mark', class: 'cm-inline-code' }),
    )
    expect(decos).toContainEqual(expect.objectContaining({ from: 0, to: 1, kind: 'hide' }))
    expect(decos).toContainEqual(expect.objectContaining({ from: 5, to: 6, kind: 'hide' }))
  })
})
