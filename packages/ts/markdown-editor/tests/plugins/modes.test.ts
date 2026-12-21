/** Cross-cutting decoration behavior: active-line suppression and source mode. */

import { describe, expect, test } from 'vitest'
import { blockWidgetField } from '../../src/decorations.ts'
import { collect, inlineDecorations, makeState } from '../helpers.ts'

describe('active-line suppression', () => {
  test('cursor on the line reveals markup but keeps styling', () => {
    const state = makeState('# Title\n\ntext', { selection: 3 })
    const decos = inlineDecorations(state)
    expect(decos.filter((deco) => deco.kind === 'hide')).toHaveLength(0)
    expect(decos).toContainEqual(
      expect.objectContaining({ kind: 'line', class: 'cm-heading cm-h1' }),
    )
  })

  test('a selection spanning lines suppresses each intersected line', () => {
    const state = makeState('**a**\n**b**\n**c**\n\nx', { selection: { anchor: 2, head: 8 } })
    const decos = inlineDecorations(state)
    const hidden = decos.filter((deco) => deco.kind === 'hide')
    // Lines 1 and 2 are active; only line 3's delimiters hide.
    expect(hidden).toEqual([
      expect.objectContaining({ from: 12, to: 14 }),
      expect.objectContaining({ from: 15, to: 17 }),
    ])
  })

  test('image widget is suppressed while its line is edited', () => {
    const state = makeState('![[img.png]]\n\nx', { selection: 2 })
    expect(collect(state.field(blockWidgetField))).toHaveLength(0)
  })
})

describe('source mode', () => {
  test('no replace decorations or widgets, styling marks stay', () => {
    const doc = '# T\n\n**b** [[Alpha]] ![[Beta]] `c`\n\n- [ ] task\n\n---'
    const state = makeState(doc, { mode: 'source', selection: 0 })
    const decos = inlineDecorations(state)
    expect(decos.filter((deco) => deco.kind === 'hide')).toHaveLength(0)
    expect(decos.filter((deco) => deco.kind === 'widget')).toHaveLength(0)
    expect(decos).toContainEqual(expect.objectContaining({ kind: 'mark', class: 'cm-strong' }))
    expect(decos).toContainEqual(
      expect.objectContaining({ kind: 'mark', class: 'cm-wikilink cm-wikilink-resolved' }),
    )
    expect(collect(state.field(blockWidgetField))).toHaveLength(0)
  })
})
