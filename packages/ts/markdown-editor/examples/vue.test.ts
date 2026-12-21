/**
 * The Vue entry used through its name: `useMarkdownEditor` mounts an editor
 * into a host element and keeps a document ref in sync. happy-dom is registered
 * first, because Vue captures `document` when it loads.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') GlobalRegistrator.register()

const { expect, test } = await import('vitest')
const vue = await import('vue')
const { useMarkdownEditor } = await import('@osdlc/markdown-editor/vue')
import type { EditorMode, OutlineEntry } from '@osdlc/markdown-editor'

test('useMarkdownEditor mounts the document, follows external writes and lists the outline', async () => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const doc = vue.ref('# Title\n\ntext')
  const mode = vue.ref<EditorMode>('live')
  const scope = vue.effectScope()
  const editor = scope.run(() =>
    useMarkdownEditor(vue.ref(host), {
      doc,
      mode,
      options: {
        provider: {
          searchNotes: async () => [],
          searchTags: async () => [],
          resolveLink: (target) => ({ kind: 'missing', display: target }),
          assetUrl: () => null,
        },
      },
    }),
  )
  if (!editor) throw new Error('a fresh effect scope runs its setup')

  expect(editor.view.value?.state.doc.toString()).toBe('# Title\n\ntext')
  doc.value = '## Next\n\nmore'
  await vue.nextTick()
  expect(editor.view.value?.state.doc.toString()).toBe('## Next\n\nmore')
  const outline: OutlineEntry[] = editor.getOutline()
  expect(outline[0]?.text).toBe('Next')
  scope.stop()
})
