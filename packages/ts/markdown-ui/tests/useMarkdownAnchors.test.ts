/**
 * The layer's anchors shim over the engine wrapper's ref, against a real
 * headless EditorView (jsdom): it mirrors the engine ref, re-reads the
 * view on window scroll/resize (the engine listener sees neither) — one read
 * per animation frame, and only while an overlay-bearing anchor is live —
 * and drops its listeners on scope dispose and when the view goes. Rects are
 * null under jsdom (no layout); the structural context is what's asserted.
 */

import { describe, expect, test } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  markdownEditorExtensions,
  readAnchors,
  type EditorAnchors,
  type LinkResolution,
} from '@osdlc/markdown-editor'
import { effectScope, nextTick, shallowRef } from 'vue'
import { useMarkdownAnchors } from '../app/composables/useMarkdownAnchors'

/** Minimal vault seam; nothing here resolves. */
const provider = {
  searchNotes: async () => [],
  searchTags: async () => [],
  resolveLink: (target: string): LinkResolution => ({ kind: 'missing', display: target }),
  assetUrl: () => null,
}

const DOC = 'plain [[Alpha]] text [[Beta]]'
const IN_ALPHA = DOC.indexOf('Alpha') + 2
const IN_BETA = DOC.indexOf('Beta') + 2

/**
 * A view plus a stand-in for the wrapper's `anchors` ref. The stand-in is
 * only ever set by the test, so a selection dispatched on the view leaves it
 * STALE — which is what a scroll/resize re-read must repair.
 */
function mount(doc: string, cursor = 0) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: markdownEditorExtensions({ provider }),
    }),
    parent: host,
  })
  const viewRef = shallowRef<EditorView | null>(view)
  const engine = shallowRef<EditorAnchors | null>(readAnchors(view))
  const scope = effectScope()
  const anchors = scope.run(() => useMarkdownAnchors(viewRef, engine))
  if (!anchors) throw new Error('a fresh effect scope must run its setup')
  return {
    view,
    viewRef,
    engine,
    anchors,
    scope,
    dispose: () => {
      scope.stop()
      view.destroy()
      host.remove()
    },
  }
}

const fire = (type: 'scroll' | 'resize') => window.dispatchEvent(new Event(type))
/** Resolves after the frame any pending re-read was scheduled into. */
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

describe('useMarkdownAnchors', () => {
  test('starts as the engine ref and mirrors every emission', async () => {
    const { anchors, engine, view, dispose } = mount(DOC)
    expect(anchors.value).toBe(engine.value)
    view.dispatch({ selection: { anchor: IN_ALPHA } })
    engine.value = readAnchors(view)
    await nextTick()
    expect(anchors.value).toBe(engine.value)
    expect(anchors.value?.link).toMatchObject({ kind: 'wikilink', target: 'Alpha' })
    engine.value = null
    await nextTick()
    expect(anchors.value).toBeNull()
    dispose()
  })

  test('window scroll and resize re-read the view past a stale engine ref', async () => {
    const { anchors, view, dispose } = mount(DOC, IN_ALPHA)
    view.dispatch({ selection: { anchor: IN_BETA } })
    expect(anchors.value?.link).toMatchObject({ target: 'Alpha' })
    fire('scroll')
    await nextFrame()
    expect(anchors.value?.link).toMatchObject({ kind: 'wikilink', target: 'Beta' })
    view.dispatch({ selection: { anchor: 0, head: 5 } })
    fire('resize')
    await nextFrame()
    expect(anchors.value?.selection).toEqual({ from: 0, to: 5 })
    dispose()
  })

  test('one re-read per frame however many events land in it', async () => {
    const { anchors, view, dispose } = mount(DOC, IN_ALPHA)
    const raf = window.requestAnimationFrame
    let scheduled = 0
    window.requestAnimationFrame = (cb) => {
      scheduled++
      return raf(cb)
    }
    try {
      // CodeMirror schedules its own measure frame on dispatch; count from after it.
      view.dispatch({ selection: { anchor: IN_BETA } })
      let base = scheduled
      fire('scroll')
      fire('scroll')
      fire('resize')
      expect(scheduled - base).toBe(1)
      expect(anchors.value?.link).toMatchObject({ target: 'Alpha' })
      await nextFrame()
      expect(anchors.value?.link).toMatchObject({ target: 'Beta' })
      base = scheduled
      fire('scroll')
      expect(scheduled - base).toBe(1)
    } finally {
      window.requestAnimationFrame = raf
      dispose()
    }
  })

  test('no selection, link, or table in the current anchors: the re-read is skipped', async () => {
    const { anchors, view, dispose } = mount(DOC)
    const before = anchors.value
    view.dispatch({ selection: { anchor: IN_ALPHA } })
    fire('scroll')
    fire('resize')
    await nextFrame()
    expect(anchors.value).toBe(before)
    dispose()
  })

  test('a null view stops the re-reads', async () => {
    const { anchors, view, viewRef, dispose } = mount(DOC, IN_ALPHA)
    viewRef.value = null
    await nextTick()
    view.dispatch({ selection: { anchor: IN_BETA } })
    fire('scroll')
    await nextFrame()
    expect(anchors.value?.link).toMatchObject({ target: 'Alpha' })
    dispose()
  })

  test('scope disposal removes the listeners and cancels a pending frame', async () => {
    const { anchors, view, scope, dispose } = mount(DOC, IN_ALPHA)
    const before = anchors.value
    view.dispatch({ selection: { anchor: IN_BETA } })
    fire('scroll')
    scope.stop()
    fire('scroll')
    fire('resize')
    await nextFrame()
    expect(anchors.value).toBe(before)
    dispose()
  })
})
