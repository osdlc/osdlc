/**
 * Vim mode, mounted against a real `EditorView`: modal editing
 * (Escape, `i`, and a motion, asserted against the resulting buffer), and
 * a vim-mapped key wins over a same-key plugin chord, because `vim()`
 * installs ahead of the editor's own keymaps.
 *
 * happy-dom, registered before any CodeMirror/vim import — `@codemirror/view`
 * reads `document` at evaluation time, the same reason `setup-dom.ts`
 * registers before Vue. Static imports are hoisted ahead of any synchronous
 * top-level code, so registration only lands first when the rest is
 * `await import()`ed after it.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { EditorView } = await import('@codemirror/view')
const { EditorState } = await import('@codemirror/state')
const { Vim, getCM } = await import('@replit/codemirror-vim')
const { markdownEditorExtensions } = await import('../src/extensions.ts')
const { stubProvider } = await import('./helpers.ts')

/** A real, mounted (detached — no `parent`) editor view, vim on or off. */
function mountView(doc: string, vim: boolean): InstanceType<typeof EditorView> {
  const state = EditorState.create({
    doc,
    extensions: markdownEditorExtensions({ provider: stubProvider(), vim }),
  })
  return new EditorView({ state })
}

/** The DOM key press codemirror-vim's own domEventHandlers keydown expects. */
function keydown(view: InstanceType<typeof EditorView>, key: string): void {
  view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  )
}

describe('vim mode', () => {
  test('Escape, i and a motion drive normal/insert modal editing', () => {
    const view = mountView('abc', true)
    const cm = getCM(view)
    expect(cm).not.toBeNull()
    // Vim's own start state: `.mode` itself is unset until the first REAL
    // transition (the initial `vim-mode-change` signal fires synchronously,
    // before the plugin's own listener — which is what sets `.mode` — is
    // registered; see `vim.ts`). `insertMode`/`visualMode` both false is
    // normal mode, and both are real defaults from the start.
    expect(cm!.state.vim!.insertMode).toBe(false)
    expect(cm!.state.vim!.visualMode).toBe(false)

    // Escape while already normal is a no-op — a caller need not know the
    // current mode to guarantee it lands there.
    Vim.handleKey(cm!, '<Esc>', 'test')
    expect(cm!.state.vim!.insertMode).toBe(false)

    // A bare letter in normal mode is a vim command, not typed text: 'i'
    // enters insert mode at the cursor. Real typing goes through
    // `view.dispatch`, the same technique `vue.test.ts` uses for "the user
    // typed" — codemirror-vim's own insert-mode path is native
    // `contenteditable` input, which happy-dom does not simulate from a bare
    // `keydown`.
    Vim.handleKey(cm!, 'i', 'test')
    expect(cm!.state.vim!.mode).toBe('insert')
    view.dispatch({ changes: { from: 0, insert: 'X' } })
    expect(view.state.doc.toString()).toBe('Xabc')

    Vim.handleKey(cm!, '<Esc>', 'test')
    expect(cm!.state.vim!.mode).toBe('normal')
    // The cursor maps to before the inserted `X`, and Escape at column 0 has
    // no column to step back to.
    expect(view.state.selection.main.head).toBe(0)

    // A motion: 'l' moves right one column in normal mode.
    Vim.handleKey(cm!, 'l', 'test')
    expect(view.state.selection.main.head).toBe(1)

    expect(view.state.doc.toString()).toBe('Xabc')
    view.destroy()
  })

  test('vim installs ahead of the editor keymap — normal-mode Enter is a motion, not markup continuation', () => {
    // Baseline, vim off: `structuralKeymap`'s plain `Enter` binding runs —
    // `insertNewlineContinueMarkup` inserts a line break.
    const plain = mountView('one\ntwo', false)
    plain.dispatch({ selection: { anchor: 3 } }) // end of "one"
    keydown(plain, 'Enter')
    expect(plain.state.doc.toString()).not.toBe('one\ntwo')
    expect(plain.state.doc.toString().startsWith('one\n')).toBe(true)
    plain.destroy()

    // Vim on: the SAME plain Enter binding is still installed (structuralKeymap
    // is unconditional), but vim() sits ahead of it in the extension array, so
    // normal-mode `<CR>` (vim's own `j^` — down a line, to first non-blank)
    // wins the tie instead of `insertNewlineContinueMarkup`. The document is
    // untouched; only the cursor moves.
    const vimView = mountView('one\ntwo', true)
    vimView.dispatch({ selection: { anchor: 3 } }) // end of "one"
    const cm = getCM(vimView)
    expect(cm!.state.vim!.insertMode).toBe(false)
    keydown(vimView, 'Enter')
    expect(vimView.state.doc.toString()).toBe('one\ntwo')
    // `j^`: down a line, to the first non-blank column — line 2 ("two") col 0.
    const head = vimView.state.selection.main.head
    const line = vimView.state.doc.lineAt(head)
    expect(line.number).toBe(2)
    expect(head - line.from).toBe(0)
    vimView.destroy()
  })
})
