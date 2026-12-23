/** Live-preview decoration tests for the code-fences plugin. */

import { describe, expect, test } from 'vitest'
import { CodeLangWidget } from '../../src/plugins/code-fences.ts'
import { buildInlineDecorations } from '../../src/decorations.ts'
import { collect, inlineDecorations, makeState, widgetAt } from '../helpers.ts'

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

describe('a node in two visible ranges', () => {
  test('is decorated once', () => {
    // CodeMirror splits the visible ranges around long hidden text and inside
    // very long lines, so one fence or bold span can lie in two of them.
    const doc =
      'a **bold [docs](https://example.com/a/long/path) more**\n\n```js\none\ntwo\n```\n\nx'
    const state = makeState(doc, { selection: doc.length })
    const url = doc.indexOf('](')
    const code = doc.indexOf('one')
    const split = collect(
      buildInlineDecorations(state, [
        { from: 0, to: url },
        { from: doc.indexOf(' more'), to: code },
        { from: code + 4, to: doc.length },
      ]),
    )
    expect(split.filter((deco) => deco.class === 'cm-strong')).toHaveLength(1)
    expect(split.filter((deco) => deco.widget instanceof CodeLangWidget)).toHaveLength(1)
    // A handler that skips a node's children skips them in the second range too.
    const image = '![some alt text](https://example.com/a.png)'
    const shown = makeState(image, { selection: 0 })
    expect(
      collect(
        buildInlineDecorations(shown, [
          { from: 0, to: 6 },
          { from: 8, to: image.length },
        ]),
      ),
    ).toEqual(inlineDecorations(shown))
    // The hidden URL is in no range, so only its mark is missing.
    expect(split).toEqual(inlineDecorations(state).filter((deco) => deco.class !== 'cm-url'))
  })
})
