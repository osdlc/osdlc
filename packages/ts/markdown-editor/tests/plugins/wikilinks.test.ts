/** Live-preview decoration tests for the wikilinks plugin. */

import { describe, expect, test } from 'vitest'
import { inlineDecorations, makeState } from '../helpers.ts'

describe('wikilinks', () => {
  test('brackets hide; resolved and missing get distinct classes', () => {
    const state = makeState('[[Alpha]] [[Nope]]\n\nx', { selection: 20 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({
        from: 0,
        to: 9,
        kind: 'mark',
        class: 'cm-wikilink cm-wikilink-resolved',
      }),
    )
    expect(decos).toContainEqual(expect.objectContaining({ from: 0, to: 2, kind: 'hide' }))
    expect(decos).toContainEqual(expect.objectContaining({ from: 7, to: 9, kind: 'hide' }))
    expect(decos).toContainEqual(
      expect.objectContaining({
        from: 10,
        to: 18,
        kind: 'mark',
        class: 'cm-wikilink cm-wikilink-missing',
      }),
    )
  })

  test('aliased link shows only the alias', () => {
    const state = makeState('[[Beta|B]]\n\nx', { selection: 12 })
    const decos = inlineDecorations(state)
    // `[[Beta|` hidden, alias `B` visible, `]]` hidden.
    expect(decos).toContainEqual(expect.objectContaining({ from: 0, to: 7, kind: 'hide' }))
    expect(decos).toContainEqual(expect.objectContaining({ from: 8, to: 10, kind: 'hide' }))
    const hidden = decos.filter((deco) => deco.kind === 'hide')
    expect(hidden.some((deco) => deco.from <= 7 && deco.to > 7)).toBe(false)
  })

  test('fragments are stripped before the resolver sees the target', () => {
    const state = makeState('[[Alpha#Section]] [[Alpha#^blk]]\n\nx', { selection: 34 })
    const resolved = inlineDecorations(state).filter(
      (deco) => deco.class === 'cm-wikilink cm-wikilink-resolved',
    )
    expect(resolved).toHaveLength(2)
  })
})
