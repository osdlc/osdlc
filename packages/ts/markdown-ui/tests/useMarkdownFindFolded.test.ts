/**
 * `foldedCount` as `MdSurface` passes it: a getter over two replaced fold
 * sets. Reading mode only; the editor half is never touched here.
 */

import { describe, expect, test } from 'vitest'

const { effectScope, nextTick, ref } = await import('vue')
const { useMarkdownFind } = await import('../app/composables/useMarkdownFind')

describe('foldedCount getter', () => {
  test('follows replaced fold sets, as the surface passes it', async () => {
    const container = document.createElement('article')
    const root = document.createElement('div')
    root.className = 'markdown-render'
    root.innerHTML = '<p>alpha</p>'
    container.appendChild(root)
    document.body.appendChild(container)

    const headings = ref<ReadonlySet<string>>(new Set(['a']))
    const lists = ref<ReadonlySet<number>>(new Set())
    const scope = effectScope()
    const find = scope.run(() =>
      useMarkdownFind({
        mode: () => 'read',
        container: () => container,
        readingRoot: () => root,
        editorView: () => null,
        // Reading mode only: no editor, so no adapter either.
        editorFind: () => null,
        foldedCount: () => headings.value.size + lists.value.size,
      }),
    )!

    find.openFind()
    await nextTick()
    expect(find.foldedCount.value).toBe(1)
    lists.value = new Set([4, 9])
    await nextTick()
    expect(find.foldedCount.value).toBe(3)

    scope.stop()
    container.remove()
  })
})
