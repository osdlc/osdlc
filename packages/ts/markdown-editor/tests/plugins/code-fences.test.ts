/** Live-preview decoration tests for the code-fences plugin. */

import { describe, expect, test } from 'vitest'
import { CodeLangWidget } from '../../src/plugins/code-fences.ts'
import { inlineDecorations, makeState, widgetAt } from '../helpers.ts'

describe('code fences', () => {
  test('background lines and a language label', () => {
    const state = makeState('```js\nconst a = 1\n```\n\nx', { selection: 23 })
    const decos = inlineDecorations(state)
    expect(decos).toContainEqual(
      expect.objectContaining({
        from: 0,
        kind: 'line',
        class: 'cm-codeblock-line cm-codeblock-first',
      }),
    )
    expect(decos).toContainEqual(
      expect.objectContaining({ from: 6, kind: 'line', class: 'cm-codeblock-line' }),
    )
    expect(decos).toContainEqual(
      expect.objectContaining({
        from: 18,
        kind: 'line',
        class: 'cm-codeblock-line cm-codeblock-last',
      }),
    )
    const labels = decos.filter((deco) => deco.widget instanceof CodeLangWidget)
    expect(labels).toEqual([expect.objectContaining({ from: 5, to: 5 })])
    expect(widgetAt(labels, 0, CodeLangWidget, 'code-fence language label').lang).toBe('js')
  })
})
