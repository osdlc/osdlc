import { describe, expect, test } from 'vitest'

import { deleteCharBackward, insertNewlineAndIndent } from '@codemirror/commands'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView, type KeyBinding, keymap } from '@codemirror/view'

import {
  codeContentSyncAnnotation,
  codeEmitsContentChange,
  codeReadOnlyExtension,
  codeSaveKeymap,
} from '../src/editing.ts'

const stateWith = (extensions: Extension) =>
  EditorState.create({ doc: 'first\nsecond\n', extensions })

/**
 * The `{state, dispatch}` shape every CodeMirror command actually takes. The
 * signature says `EditorView`, but a command that refuses on a read-only state
 * returns before it touches anything else — which is the claim under test.
 */
function commandTarget(state: EditorState) {
  let dispatched = 0
  return {
    target: { state, dispatch: () => (dispatched += 1) } as unknown as EditorView,
    dispatches: () => dispatched,
  }
}

describe('codeReadOnlyExtension', () => {
  test('read-only sets both halves: the state facet and the editable one', () => {
    const state = stateWith(codeReadOnlyExtension(true))
    expect(state.readOnly).toBe(true)
    expect(state.facet(EditorView.editable)).toBe(false)
  })

  test('write mode sets neither: the editor is editable and not read-only', () => {
    const state = stateWith(codeReadOnlyExtension(false))
    expect(state.readOnly).toBe(false)
    expect(state.facet(EditorView.editable)).toBe(true)
  })

  test('every editing command refuses on a read-only state', () => {
    const readOnly = commandTarget(stateWith(codeReadOnlyExtension(true)))
    expect(insertNewlineAndIndent(readOnly.target)).toBe(false)
    expect(deleteCharBackward(readOnly.target)).toBe(false)
    expect(readOnly.dispatches()).toBe(0)

    // The same commands on the same document, with the extension off.
    const writable = commandTarget(stateWith(codeReadOnlyExtension(false)))
    expect(insertNewlineAndIndent(writable.target)).toBe(true)
    expect(writable.dispatches()).toBe(1)
  })
})

describe('codeSaveKeymap', () => {
  /** The one binding the keymap contributes, read back off a state. */
  function saveBinding(onSave: (value: string) => void): KeyBinding {
    const state = stateWith(codeSaveKeymap(onSave))
    const bindings = state.facet(keymap).flat()
    const save = bindings.find((binding) => binding.key === 'Mod-s')
    if (!save) throw new Error('no Mod-s binding was contributed')
    return save
  }

  test('binds Mod-s, and stops the browser taking it', () => {
    const binding = saveBinding(() => {})
    expect(binding.key).toBe('Mod-s')
    expect(binding.preventDefault).toBe(true)
  })

  test('running it hands over the document as it stands, and consumes the key', () => {
    const saved: string[] = []
    const binding = saveBinding((value) => saved.push(value))
    const state = stateWith(codeSaveKeymap((value) => saved.push(value)))

    expect(binding.run?.({ state } as unknown as EditorView)).toBe(true)
    expect(saved).toEqual(['first\nsecond\n'])
  })
})

describe('codeEmitsContentChange', () => {
  test('a user edit reports true', () => {
    const state = stateWith([])
    const tr = state.update({ changes: { from: 0, insert: 'x' } })
    expect(codeEmitsContentChange(tr)).toBe(true)
  })

  test('the content prop-sync swap reports false, even though the doc changed', () => {
    const state = stateWith([])
    const tr = state.update({
      changes: { from: 0, to: state.doc.length, insert: 'third\n' },
      annotations: codeContentSyncAnnotation.of('third\n'),
    })
    expect(tr.docChanged).toBe(true)
    expect(codeEmitsContentChange(tr)).toBe(false)
  })

  test('a swap to an empty document reports false too', () => {
    const state = stateWith([])
    const tr = state.update({
      changes: { from: 0, to: state.doc.length },
      annotations: codeContentSyncAnnotation.of(''),
    })
    expect(codeEmitsContentChange(tr)).toBe(false)
  })

  test('a transaction that only moves the selection reports false', () => {
    const state = stateWith([])
    const tr = state.update({ selection: { anchor: 1 } })
    expect(codeEmitsContentChange(tr)).toBe(false)
  })
})
