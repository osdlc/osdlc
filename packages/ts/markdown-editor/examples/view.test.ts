/**
 * The editor in a view, against happy-dom: link edits, anchors with their
 * rects, scrolling a line to the top and the vim mode listener. happy-dom is
 * registered first and CodeMirror is imported after it, because
 * `@codemirror/view` reads `document` when it loads.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') GlobalRegistrator.register()

const { expect, test } = await import('vitest')
const { EditorView } = await import('@codemirror/view')
const { EditorState } = await import('@codemirror/state')
const {
  markdownEditorExtensions,
  readAnchors,
  removeLinkAt,
  scrollLineToTop,
  setLinkAt,
  vimModeListener,
} = await import('@osdlc/markdown-editor')
import type { EditorAnchors } from '@osdlc/markdown-editor'

const provider = {
  searchNotes: async () => [],
  searchTags: async () => [],
  resolveLink: (target: string) => ({ kind: 'missing' as const, display: target }),
  assetUrl: () => null,
}

function mount(doc: string, vim = false): InstanceType<typeof EditorView> {
  const state = EditorState.create({
    doc,
    extensions: markdownEditorExtensions({ provider, vim }),
  })
  return new EditorView({ state, parent: document.body })
}

test('setLinkAt writes a wikilink over a range and removeLinkAt gives the text back', () => {
  const view = mount('read the notes today')
  setLinkAt(view, { from: 9, to: 14 }, { kind: 'wikilink', target: 'Notes' })
  expect(view.state.doc.toString()).toBe('read the [[Notes|notes]] today')
  removeLinkAt(view, { from: 12, to: 12 })
  expect(view.state.doc.toString()).toBe('read the notes today')
  view.destroy()
})

test('readAnchors adds a rect slot for each anchor to the state-only context', () => {
  const view = mount('a [[B]] c')
  view.dispatch({ selection: { anchor: 5 } })
  const anchors: EditorAnchors = readAnchors(view)
  expect(anchors.link?.kind).toBe('wikilink')
  expect(Object.keys(anchors.rects).sort()).toEqual([
    'block',
    'cursor',
    'link',
    'selection',
    'table',
  ])
  view.destroy()
})

test('scrollLineToTop accepts a line number and clamps it to the document', () => {
  const view = mount('one\ntwo\nthree')
  expect(() => scrollLineToTop(view, 99)).not.toThrow()
  expect(() => scrollLineToTop(view, 0)).not.toThrow()
  view.destroy()
})

test('vimModeListener returns an unsubscribe, and a no-op without vim', () => {
  const plain = mount('abc')
  const stop = vimModeListener(plain, () => {})
  expect(typeof stop).toBe('function')
  stop()
  plain.destroy()

  const modal = mount('abc', true)
  const modes: string[] = []
  const unsubscribe = vimModeListener(modal, (mode) => modes.push(mode))
  expect(typeof unsubscribe).toBe('function')
  unsubscribe()
  modal.destroy()
})
