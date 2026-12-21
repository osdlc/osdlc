/** Live-preview decoration tests for the tags plugin. */

import { describe, expect, test } from 'vitest'
import { inlineDecorations, makeState } from '../helpers.ts'

describe('tags', () => {
  test('tags get the hashtag mark', () => {
    const state = makeState('#project/alpha rocks\n\nx', { selection: 22 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 0, to: 14, kind: 'mark', class: 'cm-hashtag' }),
    )
  })

  test('a Unicode tag is marked whole, not cut at the first accent', () => {
    // Live preview parses tags with the `@osdlc/markdown-tags` rule (see
    // tagParser in src/markdown-extension.ts), as the reading view does, or the
    // same note shows #sant in one mode and #santé in the other.
    const state = makeState('#santé rocks\n\nx', { selection: 14 })
    expect(inlineDecorations(state)).toContainEqual(
      expect.objectContaining({ from: 0, to: 6, kind: 'mark', class: 'cm-hashtag' }),
    )
  })

  test('a non-Latin tag is marked', () => {
    const state = makeState('#日本語 rocks\n\nx', { selection: 13 })
    expect(inlineDecorations(state)).toContainEqual(
      expect.objectContaining({ from: 0, to: 4, kind: 'mark', class: 'cm-hashtag' }),
    )
  })

  test('a purely numeric tag is still not a tag', () => {
    const state = makeState('#2024 rocks\n\nx', { selection: 13 })
    expect(inlineDecorations(state)).not.toContainEqual(
      expect.objectContaining({ kind: 'mark', class: 'cm-hashtag' }),
    )
  })
})
