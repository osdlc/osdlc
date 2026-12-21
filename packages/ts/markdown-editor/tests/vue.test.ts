/**
 * Vue wrapper tests against happy-dom with a real EditorView: mount
 * lifecycle, two-way doc sync in both directions (loop-free), mode
 * following, outline, cursor line, and disposal.
 */

import assert from 'node:assert/strict'
import { describe, expect, test } from 'vitest'
import { editorCore, editorVue, helpers, vue } from './setup-dom.ts'
import type { EditorMode } from '../src/types.ts'

const { useMarkdownEditor } = editorVue
const { getMode, setMode } = editorCore
const { stubProvider } = helpers
// Dynamic, after `setup-dom.ts`'s registration has landed — see `vim.test.ts`
// for why a static import of a CodeMirror package here would race it.
const { Vim, getCM } = await import('@replit/codemirror-vim')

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

/**
 * The mounted view, narrowed. Most callers below act on it — dispatching a
 * transaction — where optional chaining would silently skip the action and
 * leave a later expectation to fail for the wrong reason.
 */
function viewOf<T>(editor: { view: { value: T | null } }): T {
  const view = editor.view.value
  assert.ok(view, 'mounting must create an EditorView')
  return view
}

describe('useMarkdownEditor', () => {
  test('mounts into the host with the initial document', () => {
    const { editor, scope, host } = mount('# Hello\n\nworld')
    const view = viewOf(editor)
    expect(view.state.doc.toString()).toBe('# Hello\n\nworld')
    expect(host.contains(view.dom)).toBe(true)
    scope.stop()
  })

  test('external doc writes replace the content', async () => {
    const { editor, doc, scope } = mount('one')
    doc.value = 'two'
    await vue.nextTick()
    expect(editor.view.value?.state.doc.toString()).toBe('two')
    scope.stop()
  })

  test('user edits write back to the ref', () => {
    const { editor, doc, scope } = mount('abc')
    viewOf(editor).dispatch({ changes: { from: 3, insert: 'd' } })
    expect(doc.value).toBe('abcd')
    scope.stop()
  })

  test('no update loop: same-value writes never dispatch', async () => {
    const { editor, doc, scope } = mount('stable')
    const view = viewOf(editor)
    let dispatches = 0
    const original = view.dispatch.bind(view)
    ;(view as { dispatch: typeof view.dispatch }).dispatch = (...args) => {
      dispatches++
      original(...(args as Parameters<typeof view.dispatch>))
    }
    doc.value = 'stable'
    await vue.nextTick()
    expect(dispatches).toBe(0)
    // A real change dispatches exactly once — no echo afterwards.
    doc.value = 'changed'
    await vue.nextTick()
    await vue.nextTick()
    expect(dispatches).toBe(1)
    expect(doc.value).toBe('changed')
    scope.stop()
  })

  test('mode ref switches the editor; setMode preserves doc and cursor', async () => {
    const { editor, mode, scope } = mount('# T\n\n**b**')
    const view = viewOf(editor)
    view.dispatch({ selection: { anchor: 4 } })
    expect(getMode(view.state)).toBe('live')

    mode.value = 'source'
    await vue.nextTick()
    expect(getMode(view.state)).toBe('source')
    expect(view.state.doc.toString()).toBe('# T\n\n**b**')
    expect(view.state.selection.main.head).toBe(4)

    setMode(view, 'live')
    expect(getMode(view.state)).toBe('live')
    scope.stop()
  })

  test('vim option reconfigures a live view: a late-arriving true attaches, a later false detaches', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const doc = vue.ref('abc')
    const mode = vue.ref<EditorMode>('live')
    const vimOn = vue.ref(false)
    const scope = vue.effectScope()
    const editor = scope.run(() =>
      useMarkdownEditor(vue.ref(host), {
        doc,
        mode,
        options: {
          provider: stubProvider(),
          get vim() {
            return vimOn.value
          },
        },
      }),
    )
    assert.ok(editor, 'a fresh effect scope must run its setup')
    const view = viewOf(editor)
    // Mounted before the option ever loaded true — the bug this guards
    // against (a saved `vimMode: true` that settings load in after mount).
    expect(editor.vimMode.value).toBeNull()
    expect(getCM(view)).toBeNull()

    vimOn.value = true
    await vue.nextTick()
    expect(editor.vimMode.value).toBe('normal')
    const cm = getCM(view)
    expect(cm).not.toBeNull()
    // Not just the ref: a real, working vim extension on the live view.
    Vim.handleKey(cm!, 'i', 'test')
    expect(cm!.state.vim!.mode).toBe('insert')
    Vim.handleKey(cm!, '<Esc>', 'test')
    expect(cm!.state.vim!.mode).toBe('normal')

    vimOn.value = false
    await vue.nextTick()
    expect(editor.vimMode.value).toBeNull()
    expect(getCM(view)).toBeNull()

    scope.stop()
  })

  test('getOutline walks the tree, cursorLine tracks the selection', () => {
    const { editor, scope } = mount('# One\n\n## Two\n\ntext')
    expect(editor.getOutline()).toEqual([
      { depth: 1, text: 'One', line: 1 },
      { depth: 2, text: 'Two', line: 3 },
    ])
    expect(editor.cursorLine.value).toBe(1)
    viewOf(editor).dispatch({ selection: { anchor: 15 } })
    expect(editor.cursorLine.value).toBe(5)
    scope.stop()
  })

  test('scope disposal destroys the view', () => {
    const { editor, scope } = mount('bye')
    expect(editor.view.value).not.toBeNull()
    scope.stop()
    expect(editor.view.value).toBeNull()
  })

  test('the returned surface is inert after disposal', () => {
    const { editor, scope } = mount('# H\n\ntext')
    scope.stop()
    expect(editor.getOutline()).toEqual([])
    // No view left to focus; the call must be a no-op, not a crash.
    expect(() => editor.focus()).not.toThrow()
  })

  test('an external write does not wedge the sync: a later user edit still writes back', async () => {
    const { editor, doc, scope } = mount('start')
    doc.value = 'replaced'
    await vue.nextTick()
    const view = viewOf(editor)
    expect(view.state.doc.toString()).toBe('replaced')
    view.dispatch({ changes: { from: 8, insert: '!' } })
    expect(doc.value).toBe('replaced!')
    scope.stop()
  })

  test('commands populate on mount and empty on unmount', () => {
    const { editor, scope } = mount('text')
    expect(editor.commands.value.length).toBeGreaterThan(0)
    expect(editor.commands.value.some((command) => command.id === 'format.bold')).toBe(true)
    scope.stop()
    expect(editor.commands.value).toEqual([])
  })

  test('commandStates follow the selection', () => {
    const { editor, scope } = mount('plain **bold** tail')
    const view = viewOf(editor)
    view.dispatch({ selection: { anchor: 10 } })
    expect(editor.commandStates.value['format.bold']?.active).toBe(true)
    view.dispatch({ selection: { anchor: 0 } })
    expect(editor.commandStates.value['format.bold']?.active).toBe(false)
    scope.stop()
    expect(editor.commandStates.value).toEqual({})
  })

  test('runCommand edits the doc and syncs the ref; false when unmounted', () => {
    const { editor, doc, scope } = mount('word')
    viewOf(editor).dispatch({ selection: { anchor: 0, head: 4 } })
    expect(editor.runCommand('format.bold')).toBe(true)
    expect(doc.value).toBe('**word**')
    scope.stop()
    expect(editor.runCommand('format.bold')).toBe(false)
  })

  test('outline ref follows document edits', () => {
    const { editor, scope } = mount('# One\n\ntext')
    expect(editor.outline.value).toEqual([{ depth: 1, text: 'One', line: 1 }])
    const view = viewOf(editor)
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\n## Two' } })
    expect(editor.outline.value).toEqual([
      { depth: 1, text: 'One', line: 1 },
      { depth: 2, text: 'Two', line: 5 },
    ])
    scope.stop()
    expect(editor.outline.value).toEqual([])
  })

  test('anchors populate on mount with pure context fields', () => {
    const { editor, scope } = mount('a [[Alpha]] b')
    // Seeded at create, before any update fires.
    expect(editor.anchors.value).not.toBeNull()
    viewOf(editor).dispatch({ selection: { anchor: 6 } })
    const anchors = editor.anchors.value
    assert.ok(anchors, 'anchors must be live while mounted')
    expect(anchors.cursor).toEqual({ pos: 6, line: 1 })
    expect(anchors.link?.kind).toBe('wikilink')
    expect(anchors.link?.target).toBe('Alpha')
    scope.stop()
    expect(editor.anchors.value).toBeNull()
  })

  test('modeForced starts null; setOptions and insertAttachments are inert when unmounted', () => {
    const { editor, scope } = mount('small doc')
    expect(editor.modeForced.value).toBeNull()
    expect(() => editor.setOptions({ mermaidTheme: 'dark' })).not.toThrow()
    scope.stop()
    expect(() => editor.setOptions({ mermaidTheme: 'dark' })).not.toThrow()
    expect(() => editor.insertAttachments([])).not.toThrow()
    expect(editor.modeForced.value).toBeNull()
  })
})
