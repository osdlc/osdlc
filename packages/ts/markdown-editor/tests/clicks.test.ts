/**
 * Click-dispatch tests against a real EditorView under happy-dom: real
 * mousedown events on decorated elements, through the registered handlers.
 * The dispatcher itself never gates on `onOpenLink` — only the built-in
 * open-link handlers do.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { EditorView } = await import('@codemirror/view')
const { defineEditorPlugin } = await import('../src/plugin.ts')
const { makeStateWithPlugins } = await import('./helpers.ts')

type LinkResolution = import('../src/index.ts').LinkResolution
type EditorState = import('@codemirror/state').EditorState

/** Mount a view, dispatch mousedown on the first `selector` match, tear down. */
function click(state: EditorState, selector: string): MouseEvent {
  const view = new EditorView({ state, parent: document.body })
  try {
    const el = view.dom.querySelector(selector)
    if (!el) throw new Error(`no element matches ${selector}`)
    const event = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true })
    el.dispatchEvent(event)
    return event
  } finally {
    view.destroy()
  }
}

describe('click dispatch', () => {
  test('host plugin click handler fires without onOpenLink', () => {
    const fired: number[] = []
    const hostPlugin = defineEditorPlugin({
      id: 'host.clicks',
      clicks: [
        {
          selector: '.cm-line',
          run(_view, pos) {
            fired.push(pos)
            return true
          },
        },
      ],
    })
    // Selection on line 3 keeps line 1 inactive, so the plain click dispatches.
    const state = makeStateWithPlugins('hello\n\nworld', [hostPlugin], { selection: 8 })
    const event = click(state, '.cm-line')
    expect(fired).toEqual([0])
    expect(event.defaultPrevented).toBe(true)
  })

  // Host plugins compile after the built-ins, so this handler runs only when
  // the built-in wikilink handler declines the click.
  function sentinel(fired: number[]) {
    return defineEditorPlugin({
      id: 'host.sentinel',
      clicks: [
        {
          selector: '.cm-wikilink',
          run(_view, pos) {
            fired.push(pos)
            return false
          },
        },
      ],
    })
  }

  test('built-in wikilink click without onOpenLink does nothing', () => {
    const fired: number[] = []
    const state = makeStateWithPlugins('[[Alpha]]\n\nend', [sentinel(fired)], { selection: 13 })
    click(state, '.cm-wikilink')
    // No throw, and the wikilink handler declined: dispatch reached the
    // sentinel behind it instead of consuming the event.
    expect(fired).toHaveLength(1)
  })

  test('built-in wikilink click with onOpenLink opens the link', () => {
    const opened: [LinkResolution, boolean][] = []
    const fired: number[] = []
    const state = makeStateWithPlugins('[[Alpha]]\n\nend', [sentinel(fired)], {
      selection: 13,
      overrides: { onOpenLink: (r, newTab) => opened.push([r, newTab]) },
    })
    const event = click(state, '.cm-wikilink')
    expect(opened).toEqual([[{ kind: 'note', path: 'notes/alpha.md', display: 'Alpha' }, false]])
    expect(event.defaultPrevented).toBe(true)
    // Consumed by the built-in: the sentinel behind it never ran.
    expect(fired).toHaveLength(0)
  })
})
