/** Live-preview decoration tests for the tasks plugin. */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

import { describe, expect, test } from 'vitest'
import { EditorView } from '@codemirror/view'
import { CheckboxWidget } from '../../src/plugins/tasks.ts'
import { inlineDecorations, makeState, widgetAt } from '../helpers.ts'

describe('tasks', () => {
  test('task markers become checkbox widgets, indentation preserved', () => {
    const state = makeState('- [ ] task\n  - [x] nested\n\nx', { selection: 27 })
    const decos = inlineDecorations(state)
    const checkboxes = decos.filter((deco) => deco.widget instanceof CheckboxWidget)
    expect(checkboxes).toHaveLength(2)
    // `- [ ]` replaced; leading indentation on the nested item untouched.
    expect(checkboxes[0]).toEqual(expect.objectContaining({ from: 0, to: 5 }))
    expect(checkboxes[1]).toEqual(expect.objectContaining({ from: 13, to: 18 }))
    const nested = widgetAt(checkboxes, 1, CheckboxWidget, 'nested task marker')
    expect(nested.checked).toBe(true)
    expect(nested.statePos).toBe(16)
  })

  test('checked task text is struck through', () => {
    const state = makeState('- [x] done\n\nx', { selection: 12 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({ kind: 'mark', class: 'cm-task-checked' }),
    )
  })
})

describe('a task whose list marker sits on the line before', () => {
  const doc = 'intro\n\n-\n  [ ] foo\n\nend'

  test('the checkbox replaces only the task marker, not the line break before it', () => {
    const decos = inlineDecorations(makeState(doc, { selection: 0 }))
    const checkboxes = decos.filter((deco) => deco.widget instanceof CheckboxWidget)
    expect(checkboxes).toEqual([expect.objectContaining({ from: 11, to: 14 })])
  })

  test('the view mounts in live mode', () => {
    expect(() =>
      new EditorView({ state: makeState(doc, { selection: 0 }) }).destroy(),
    ).not.toThrow()
  })
})
