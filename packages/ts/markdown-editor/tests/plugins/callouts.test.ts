/** Live-preview decoration tests for the callouts plugin. */

import { describe, expect, test } from 'vitest'
import { inlineDecorations, makeState } from '../helpers.ts'

describe('callouts', () => {
  test('lines get accent classes, quote markers hide, title widget on line one', () => {
    const state = makeState('> [!warning] Be careful\n> body\n\nx', { selection: 32 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({
        from: 0,
        kind: 'line',
        class: 'cm-callout-line cm-callout-warning cm-callout-title-line',
      }),
    )
    expect(decos).toContainEqual(
      expect.objectContaining({
        from: 24,
        kind: 'line',
        class: 'cm-callout-line cm-callout-warning',
      }),
    )
    // `> ` markers hidden on both lines.
    expect(decos).toContainEqual(expect.objectContaining({ from: 0, to: 2, kind: 'hide' }))
    expect(decos).toContainEqual(expect.objectContaining({ from: 24, to: 26, kind: 'hide' }))
    // `[!warning] ` replaced by the title widget; custom title text marked.
    expect(decos).toContainEqual(expect.objectContaining({ from: 2, to: 13, kind: 'widget' }))
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 12, to: 23, kind: 'mark', class: 'cm-callout-title' }),
    )
  })

  test('a header with trailing whitespace still renders as a callout', () => {
    const state = makeState('> [!note] \n> body\n\nafter', { selection: 20 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({
        from: 0,
        kind: 'line',
        class: 'cm-callout-line cm-callout-note cm-callout-title-line',
      }),
    )
    expect(decos).toContainEqual(expect.objectContaining({ from: 2, to: 9, kind: 'widget' }))
  })

  test('a type named like an object property takes the note accent', () => {
    const state = makeState('> [!constructor]\n\nx', { selection: 18 })
    expect(inlineDecorations(state)).toContainEqual(
      expect.objectContaining({
        from: 0,
        kind: 'line',
        class: 'cm-callout-line cm-callout-note cm-callout-title-line',
      }),
    )
  })

  test('source mode draws no callout or fence chrome', () => {
    const state = makeState('> [!note]\n> x\n\n```js\ncode\n```', { mode: 'source' })
    expect(inlineDecorations(state).filter((deco) => deco.kind === 'line')).toEqual([])
  })

  test('a plain blockquote is not a callout', () => {
    const state = makeState('> just quoting\n\nx', { selection: 16 })
    const decos = inlineDecorations(state)
    expect(decos.filter((deco) => deco.class?.includes('cm-callout'))).toHaveLength(0)
    // The > marker stays visible.
    expect(decos.filter((deco) => deco.kind === 'hide')).toHaveLength(0)
  })
})
