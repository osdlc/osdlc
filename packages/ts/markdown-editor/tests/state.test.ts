/**
 * `requestRedraw` tests against a real EditorView under happy-dom: one
 * dispatch of {@link redrawEffect} recomputes BOTH the inline decoration
 * builder (the ViewPlugin) and the block widget StateField, without touching
 * the document or the selection.
 *
 * Also `docBytesField`: initial UTF-8 byte size, incremental updates,
 * CRLF break weighting, and recompute on reconfigure — all headless.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { EditorState } = await import('@codemirror/state')
const { EditorView } = await import('@codemirror/view')
const { defineEditorPlugin } = await import('../src/plugin.ts')
const { docBytesField, lineSeparatorCompartment, requestRedraw } = await import('../src/state.ts')
const { makeState, makeStateWithPlugins } = await import('./helpers.ts')

describe('requestRedraw', () => {
  test('recomputes both the inline builder and the block field, doc and selection untouched', () => {
    let inlineRuns = 0
    let blockRuns = 0
    const counting = defineEditorPlugin({
      id: 'host.counting',
      inline: {
        HashTag: () => {
          inlineRuns++
        },
      },
      block: {
        Embed: () => {
          blockRuns++
        },
      },
    })

    // stubProvider resolves img.png, so the Embed reaches the block handlers.
    const doc = '#tag\n\n![[img.png]]\n\nx'
    const state = makeStateWithPlugins(doc, [counting], { selection: 20 })
    const view = new EditorView({ state, parent: document.body })

    // Creating the view runs both layers at least once.
    expect(inlineRuns).toBeGreaterThan(0)
    expect(blockRuns).toBeGreaterThan(0)

    const inlineBefore = inlineRuns
    const blockBefore = blockRuns
    const selectionBefore = view.state.selection.main.head

    requestRedraw(view)

    expect(inlineRuns).toBeGreaterThan(inlineBefore)
    expect(blockRuns).toBeGreaterThan(blockBefore)
    expect(view.state.doc.toString()).toBe(doc)
    expect(view.state.selection.main.head).toBe(selectionBefore)
    view.destroy()
  })
})

describe('docBytesField', () => {
  /** Oracle: full recompute over the emitted document. */
  const emittedBytes = (state: import('@codemirror/state').EditorState): number =>
    Buffer.byteLength(state.sliceDoc(), 'utf8')

  test('initial value: ASCII doc', () => {
    const state = makeState('hello\nworld')
    expect(state.field(docBytesField)).toBe(11)
  })

  test('initial value: multibyte doc', () => {
    const doc = 'héllo — ✓ 😀\ncafé'
    const state = makeState(doc)
    expect(state.field(docBytesField)).toBe(Buffer.byteLength(doc, 'utf8'))
  })

  test('incremental updates track inserts and deletes exactly', () => {
    let state = makeState('one\ntwo\nthree')
    // Multibyte insert.
    state = state.update({ changes: { from: 3, insert: ' 😀 déjà' } }).state
    expect(state.field(docBytesField)).toBe(emittedBytes(state))
    // Delete spanning a line break.
    state = state.update({ changes: { from: 2, to: 6 } }).state
    expect(state.field(docBytesField)).toBe(emittedBytes(state))
    // Multiple changes in one transaction.
    state = state.update({
      changes: [
        { from: 0, insert: '# ' },
        { from: state.doc.length, insert: '\n\n✓ done' },
      ],
    }).state
    expect(state.field(docBytesField)).toBe(emittedBytes(state))
  })

  test('CRLF doc counts 2 bytes per line break', () => {
    const state = makeState('a\r\nb\r\nc', { overrides: { lineSeparator: '\r\n' } })
    expect(state.field(docBytesField)).toBe(7)
    // Inserting a new line adds a 2-byte break.
    const grown = state.update({ changes: { from: 1, insert: '\r\nx' } }).state
    expect(grown.field(docBytesField)).toBe(emittedBytes(grown))
  })

  test('recomputes on a line-separator reconfigure without a doc change', () => {
    const state = makeState('a\nb\nc')
    expect(state.field(docBytesField)).toBe(5)
    const crlf = state.update({
      effects: lineSeparatorCompartment.reconfigure(EditorState.lineSeparator.of('\r\n')),
    }).state
    // Same doc, but sliceDoc now joins with CRLF: 2 breaks x 2 bytes.
    expect(crlf.field(docBytesField)).toBe(7)
    expect(crlf.field(docBytesField)).toBe(emittedBytes(crlf))
  })
})
