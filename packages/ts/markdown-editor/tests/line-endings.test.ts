/**
 * Line-ending framing: the separator is detected from the document
 * body, never normalized. Covers `lineSeparatorFor` detection, `saveDocument`
 * emitting the document in its configured separator, and the Vue wrapper
 * keeping CRLF documents byte-faithful in both sync directions — including
 * the lineSeparator compartment reconfigure when an external write swaps a
 * document's separator.
 */

import assert from 'node:assert/strict'
import { describe, expect, test } from 'vitest'
import { editorCore, editorVue, helpers, vue } from './setup-dom.ts'
import type { EditorMode } from '../src/types.ts'

const { lineSeparatorFor, setLineSeparator } = editorCore
const { useMarkdownEditor } = editorVue
const { makeState, stubProvider } = helpers

/** Loaded after DOM registration, same discipline as setup-dom's own imports. */
const commands = await import('../src/commands.ts')
const { EditorView } = await import('@codemirror/view')

describe('lineSeparatorFor', () => {
  test('pure-LF doc → LF', () => {
    expect(lineSeparatorFor('a\nb\nc')).toBe('\n')
  })

  test('pure-CRLF doc → CRLF', () => {
    expect(lineSeparatorFor('a\r\nb\r\nc')).toBe('\r\n')
  })

  test('mixed doc: first break decides (CRLF first)', () => {
    expect(lineSeparatorFor('a\r\nb\nc')).toBe('\r\n')
  })

  test('mixed doc: first break decides (LF first)', () => {
    expect(lineSeparatorFor('a\nb\r\nc')).toBe('\n')
  })

  test('single-line doc (no break) → LF', () => {
    expect(lineSeparatorFor('no breaks here')).toBe('\n')
  })

  test('empty string → LF', () => {
    expect(lineSeparatorFor('')).toBe('\n')
  })

  test('leading CRLF → CRLF', () => {
    expect(lineSeparatorFor('\r\nx')).toBe('\r\n')
  })

  test('leading bare LF → LF', () => {
    expect(lineSeparatorFor('\nx')).toBe('\n')
  })
})

describe('saveDocument', () => {
  test('emits the exact CRLF string for a CRLF doc', () => {
    const doc = 'alpha\r\nbeta\r\ngamma'
    const saved: string[] = []
    const state = makeState(doc, {
      overrides: { lineSeparator: '\r\n', onSave: (text) => saved.push(text) },
    })
    const handled = commands.saveDocument({ state, dispatch: () => {} })
    expect(handled).toBe(true)
    expect(saved).toEqual([doc])
  })
})

// ---------------------------------------------------------------------------
// Vue wrapper: CRLF fidelity through both sync directions.
// ---------------------------------------------------------------------------

function mount(initial: string, initialMode: EditorMode = 'live') {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const doc = vue.ref(initial)
  const mode = vue.ref<EditorMode>(initialMode)
  const scope = vue.effectScope()
  const editor = scope.run(() =>
    useMarkdownEditor(vue.ref(host), {
      doc,
      mode,
      options: { provider: stubProvider() },
    }),
  )
  // `run` returns undefined only on a stopped scope; this one was just made.
  assert.ok(editor, 'a fresh effect scope must run its setup')
  return { host, doc, mode, scope, editor }
}

/** The mounted view, narrowed — same rationale as vue.test.ts's viewOf. */
function viewOf<T>(editor: { view: { value: T | null } }): T {
  const view = editor.view.value
  assert.ok(view, 'mounting must create an EditorView')
  return view
}

describe('useMarkdownEditor line endings', () => {
  test('a keystroke in a CRLF doc writes a CRLF string back to the ref', () => {
    const { editor, doc, scope } = mount('alpha\r\nbeta\r\ngamma')
    const view = viewOf(editor)
    expect(view.state.lineBreak).toBe('\r\n')
    // CodeMirror counts each line break as length 1, so 'beta' spans 6-10.
    view.dispatch({ changes: { from: 8, insert: 'X' }, userEvent: 'input.type' })
    expect(doc.value).toBe('alpha\r\nbeXta\r\ngamma')
    scope.stop()
  })

  // The watcher pre-splits the insert: change specs resolve against the START
  // state's separator, so a plain string would be mis-split on a swap.
  test('an external CRLF write onto an LF editor reconfigures the separator in the same dispatch', async () => {
    const { editor, doc, scope } = mount('one\ntwo')
    const view = viewOf(editor)
    expect(view.state.lineBreak).toBe('\n')
    const crlf = 'one\r\ntwo\r\nthree'
    doc.value = crlf
    await vue.nextTick()
    expect(view.state.lineBreak).toBe('\r\n')
    expect(view.state.sliceDoc()).toBe(crlf)
    // Three real lines, no '\r' residue inside any of them.
    expect(view.state.doc.lines).toBe(3)
    expect(doc.value).toBe(crlf)
    scope.stop()
  })

  test('an external LF write onto a CRLF editor swaps the line model, not just the string', async () => {
    const { editor, doc, scope } = mount('one\r\ntwo')
    const view = viewOf(editor)
    expect(view.state.lineBreak).toBe('\r\n')
    const lf = 'one\ntwo\nthree'
    doc.value = lf
    await vue.nextTick()
    expect(view.state.lineBreak).toBe('\n')
    expect(view.state.sliceDoc()).toBe(lf)
    // Without the pre-split the LF text would be ONE line with embedded '\n'.
    expect(view.state.doc.lines).toBe(3)
    expect(doc.value).toBe(lf)
    scope.stop()
  })
})

describe('setLineSeparator', () => {
  test('flips join behavior only; doc lines and selection untouched', () => {
    const { editor, scope } = mount('one\ntwo')
    const view = viewOf(editor)
    view.dispatch({ selection: { anchor: 5 } })
    expect(view.state.lineBreak).toBe('\n')

    setLineSeparator(view, '\r\n')
    expect(view.state.lineBreak).toBe('\r\n')
    expect(view.state.sliceDoc()).toBe('one\r\ntwo')
    expect(view.state.doc.lines).toBe(2)
    expect(view.state.selection.main.head).toBe(5)

    // No-op when unchanged.
    setLineSeparator(view, '\r\n')
    expect(view.state.lineBreak).toBe('\r\n')
    scope.stop()
  })
})

describe('pasting text with the other line ending', () => {
  function pasteInto(body: string, at: number, text: string) {
    const view = new EditorView({
      state: makeState(body, {
        selection: at,
        overrides: { lineSeparator: lineSeparatorFor(body) },
      }),
      parent: document.body,
    })
    const dt = new DataTransfer()
    dt.setData('text/plain', text)
    view.contentDOM.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    )
    const result = { lines: view.state.doc.lines, text: view.state.sliceDoc() }
    view.destroy()
    return result
  }

  test('LF text pasted into a CRLF note splits into real CRLF lines', () => {
    expect(pasteInto('first\r\nsecond\r\n', 12, '\nalpha\nbeta')).toEqual({
      lines: 5,
      text: 'first\r\nsecond\r\nalpha\r\nbeta\r\n',
    })
  })

  test('CRLF text pasted into an LF note splits into real LF lines', () => {
    expect(pasteInto('first\nsecond\n', 12, '\r\nalpha\r\nbeta')).toEqual({
      lines: 5,
      text: 'first\nsecond\nalpha\nbeta\n',
    })
  })
})
