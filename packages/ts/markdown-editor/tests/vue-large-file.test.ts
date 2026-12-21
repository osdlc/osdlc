/**
 * Large-file guard through the public API, with a real EditorView
 * under happy-dom: an over-threshold doc mounts in effective source mode,
 * setMode(view, 'live') leaves the effective mode source, a mode ref set to
 * source while forced keeps source once the doc shrinks, and both decoration
 * layers stay empty.
 */

import assert from 'node:assert/strict'
import { describe, expect, test } from 'vitest'
import { editorCore, editorDecorations, editorVue, helpers, vue } from './setup-dom.ts'

const { useMarkdownEditor } = editorVue
const { getMode, modeForced, setMode } = editorCore
const { buildBlockDecorations, buildInlineDecorations } = editorDecorations
const { stubProvider } = helpers
// Same module instance `editorCore` loaded, so this is safe after the DOM setup.
const { modeFacet } = await import('../src/state.ts')

/** Small threshold so the fixture doc stays tiny. */
const THRESHOLD = 100

function mount(initial: string) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const scope = vue.effectScope()
  const mode = vue.ref<'live' | 'source'>('live')
  const editor = scope.run(() =>
    useMarkdownEditor(vue.ref(host), {
      doc: vue.ref(initial),
      mode,
      options: { provider: stubProvider(), sourceModeThreshold: THRESHOLD },
    }),
  )
  assert.ok(editor, 'a fresh effect scope must run its setup')
  const view = editor.view.value
  assert.ok(view, 'mounting must create an EditorView')
  return { scope, view, mode }
}

/** Poll until `check` holds, or throw naming `what` after a bounded wait. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${what}`)
}

/** Markdown-rich padding that crosses the threshold. */
const bigDoc = `# Title\n\n**bold** [[Alpha]] #tag\n\n${'a'.repeat(THRESHOLD)}`

describe('large-file guard through the view', () => {
  test('an over-threshold doc starts in effective source mode', () => {
    const { scope, view } = mount(bigDoc)
    expect(modeForced(view.state)).toBe('large-file')
    expect(getMode(view.state)).toBe('source')
    scope.stop()
  })

  test('setMode(view, "live") leaves the effective mode source while forced', () => {
    const { scope, view } = mount(bigDoc)
    setMode(view, 'live')
    expect(getMode(view.state)).toBe('source')
    expect(modeForced(view.state)).toBe('large-file')
    scope.stop()
  })

  test('a mode ref set to source while forced reaches the facet, so shrinking keeps source', async () => {
    const { scope, view, mode } = mount(bigDoc)
    mode.value = 'source'
    await until(() => view.state.facet(modeFacet) === 'source', 'the mode facet to read source')
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'small' } })
    expect(modeForced(view.state)).toBeNull()
    expect(getMode(view.state)).toBe('source')
    scope.stop()
  })

  test('both decoration layers produce nothing while forced', () => {
    const { scope, view } = mount(bigDoc)
    const inline = buildInlineDecorations(view.state, [{ from: 0, to: view.state.doc.length }])
    expect(inline.size).toBe(0)
    expect(buildBlockDecorations(view.state).size).toBe(0)
    scope.stop()
  })

  test('an under-threshold doc is not forced and decorates normally', () => {
    const { scope, view } = mount('**bold**\n\nx')
    expect(modeForced(view.state)).toBeNull()
    expect(getMode(view.state)).toBe('live')
    const inline = buildInlineDecorations(view.state, [{ from: 0, to: view.state.doc.length }])
    expect(inline.size).toBeGreaterThan(0)
    scope.stop()
  })
})
