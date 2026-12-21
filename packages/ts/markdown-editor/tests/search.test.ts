/**
 * The host-driven find API: counting, stepping, wrapping, clearing, and the
 * `onFind` seam that decides whether the find chords are claimed at all.
 *
 * These need a real `EditorView` — `setNoteSearch` dispatches, and the
 * decorations come from a ViewPlugin over `view.visibleRanges` — so they go
 * through `setup-dom.ts` like the Vue wrapper's tests do.
 */

import assert from 'node:assert/strict'
import { describe, expect, test } from 'vitest'
import { editorCore, editorVue, helpers, vue } from './setup-dom.ts'
import type { MarkdownEditorOptions } from '../src/types.ts'

const { useMarkdownEditor } = editorVue
const { clearNoteSearch, noteSearchStatus, setNoteSearch, stepNoteSearch } = editorCore

/** `setNoteSearch`'s cap is required; most cases here are not about it. */
const UNCAPPED = Number.POSITIVE_INFINITY
const { stubProvider } = helpers

function mount(initial: string, overrides: Partial<MarkdownEditorOptions> = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const scope = vue.effectScope()
  const editor = scope.run(() =>
    useMarkdownEditor(vue.ref(host), {
      doc: vue.ref(initial),
      mode: vue.ref('live' as const),
      options: { provider: stubProvider(), ...overrides },
    }),
  )
  assert.ok(editor, 'a fresh effect scope must run its setup')
  const view = editor.view.value
  assert.ok(view, 'mounting must create an EditorView')
  return { view, scope }
}

describe('note search', () => {
  test('counts case-insensitively and starts on the first match', () => {
    const { view, scope } = mount('Alpha alpha ALPHA beta')
    expect(setNoteSearch(view, 'alpha', UNCAPPED)).toEqual({ total: 3, index: 0, capped: false })
    expect(noteSearchStatus(view)).toEqual({ total: 3, index: 0, capped: false })
    scope.stop()
  })

  test('a literal query is never a regexp', () => {
    // `a.c` matches the three characters, not "any character between a and c".
    const { view, scope } = mount('a.c abc')
    expect(setNoteSearch(view, 'a.c', UNCAPPED).total).toBe(1)
    scope.stop()
  })

  test('stepping wraps in both directions', () => {
    const { view, scope } = mount('one two one two one')
    setNoteSearch(view, 'one', UNCAPPED)
    expect(stepNoteSearch(view, 1).index).toBe(1)
    expect(stepNoteSearch(view, 1).index).toBe(2)
    expect(stepNoteSearch(view, 1).index).toBe(0)
    expect(stepNoteSearch(view, -1).index).toBe(2)
    scope.stop()
  })

  test('a query with no matches reports zero and no active index', () => {
    const { view, scope } = mount('nothing here')
    expect(setNoteSearch(view, 'zzz', UNCAPPED)).toEqual({ total: 0, index: -1, capped: false })
    // Stepping an empty result set is a no-op rather than a wrap onto nothing.
    expect(stepNoteSearch(view, 1)).toEqual({ total: 0, index: -1, capped: false })
    scope.stop()
  })

  test('the limit caps the count and says so', () => {
    const { view, scope } = mount('x x x x x')
    expect(setNoteSearch(view, 'x', 2)).toEqual({ total: 2, index: 0, capped: true })
    scope.stop()
  })

  test('an empty query and clearNoteSearch both reset the state', () => {
    const { view, scope } = mount('alpha alpha')
    setNoteSearch(view, 'alpha', UNCAPPED)
    expect(setNoteSearch(view, '', UNCAPPED)).toEqual({ total: 0, index: -1, capped: false })

    setNoteSearch(view, 'alpha', UNCAPPED)
    clearNoteSearch(view)
    expect(noteSearchStatus(view)).toEqual({ total: 0, index: -1, capped: false })
    scope.stop()
  })

  test('an edit under an open search recounts rather than mapping stale ranges', () => {
    const { view, scope } = mount('alpha alpha')
    expect(setNoteSearch(view, 'alpha', UNCAPPED).total).toBe(2)
    view.dispatch({ changes: { from: 0, to: 5, insert: 'omega' } })
    expect(noteSearchStatus(view).total).toBe(1)
    scope.stop()
  })

  test('an edit adding a match before the active one keeps the same occurrence active', () => {
    const { view, scope } = mount('one alpha two alpha three')
    setNoteSearch(view, 'alpha', UNCAPPED)
    expect(stepNoteSearch(view, 1).index).toBe(1)
    view.dispatch({ changes: { from: 0, insert: 'alpha ' } })
    expect(noteSearchStatus(view)).toEqual({ total: 3, index: 2, capped: false })
    const active = view.dom.querySelector('.cm-note-find-active')
    assert.ok(active, 'an active match must be drawn')
    expect(view.posAtDOM(active)).toBe(20)
    scope.stop()
  })

  test('an edit removing a match before the active one keeps the same occurrence active', () => {
    const { view, scope } = mount('alpha one alpha two alpha')
    setNoteSearch(view, 'alpha', UNCAPPED)
    expect(stepNoteSearch(view, 1).index).toBe(1)
    view.dispatch({ changes: { from: 0, to: 6 } })
    expect(noteSearchStatus(view)).toEqual({ total: 2, index: 0, capped: false })
    scope.stop()
  })

  test('stepping leaves the selection where the caret was', () => {
    const { view, scope } = mount('alpha beta alpha')
    view.dispatch({ selection: { anchor: 0 } })
    setNoteSearch(view, 'alpha', UNCAPPED)
    stepNoteSearch(view, 1)
    expect(view.state.selection.main.head).toBe(0)
    scope.stop()
  })

  test('matches carry the find classes, the active one both', () => {
    const { view, scope } = mount('alpha beta alpha')
    setNoteSearch(view, 'alpha', UNCAPPED)
    const marks = view.dom.querySelectorAll('.cm-note-find-match')
    expect(marks.length).toBe(2)
    expect(view.dom.querySelectorAll('.cm-note-find-active').length).toBe(1)
    scope.stop()
  })
})

describe('the find chord seam', () => {
  /**
   * Both modifier forms, because `Mod-` resolves against the platform
   * `@codemirror/view` saw when it was first imported — which under the test runner
   * depends on whether a DOM had been registered by then. Exactly one of the
   * two is `Mod-f`, so dispatching both makes each assertion below say "the
   * chord fired once" rather than guess which key that was.
   */
  function pressFind(view: { contentDOM: HTMLElement }): void {
    for (const modifier of ['ctrlKey', 'metaKey'] as const) {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'f', [modifier]: true, bubbles: true }),
      )
    }
  }

  test('the find chord reaches the host when it supplied onFind', () => {
    let opened = 0
    const { view, scope } = mount('alpha', { onFind: () => (opened += 1) })
    pressFind(view)
    expect(opened).toBe(1)
    // The stock panel is what this binding exists to keep shut.
    expect(view.dom.querySelector('.cm-panel')).toBe(null)
    scope.stop()
  })

  test('every find chord reaches the host', () => {
    let opened = 0
    const { view, scope } = mount('alpha', { onFind: () => (opened += 1) })
    const presses: KeyboardEventInit[] = [
      { key: 'g' },
      // CodeMirror finds a shifted letter's binding through `keyCode`, as a real event has.
      { key: 'G', shiftKey: true, keyCode: 71 } as KeyboardEventInit,
      { key: 'F3', metaKey: false, ctrlKey: false },
      { key: 'F3', shiftKey: true, metaKey: false, ctrlKey: false },
    ]
    for (const init of presses) {
      for (const modifier of ['ctrlKey', 'metaKey'] as const) {
        view.contentDOM.dispatchEvent(
          new KeyboardEvent('keydown', { [modifier]: true, bubbles: true, ...init }),
        )
      }
    }
    // The bare F3 pair dispatches twice with no modifier, so each counts twice.
    expect(opened).toBe(6)
    scope.stop()
  })

  test("without onFind the same chord opens CodeMirror's own panel", () => {
    const { view, scope } = mount('alpha')
    // The load-bearing half of the agent-pants promise, and the reason this
    // asserts on the PANEL rather than on our command declining: what that
    // consumer must keep is the stock behaviour, which is a panel appearing.
    expect(view.dom.querySelector('.cm-panel')).toBe(null)
    pressFind(view)
    expect(view.dom.querySelector('.cm-panel')).not.toBe(null)
    scope.stop()
  })
})
