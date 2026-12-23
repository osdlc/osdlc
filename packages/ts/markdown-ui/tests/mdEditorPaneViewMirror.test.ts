/**
 * `MdEditorPane` mirrors its `EditorView` up to `MdSurface` through
 * `update:view`, and the surface hands that ref to `MdSurfaceApi.view` and to
 * find's `editorView`. Leaving a destroyed view in it after a switch to read
 * mode is a real defect, and the obvious guard — a `flush: 'sync'` watch — does
 * NOT cover unmount: the engine nulls `view` from `onScopeDispose`, by which
 * point the scope's watchers are already stopped.
 *
 * The Vue semantics are pinned on a pane-shaped replica, and the real
 * component is pinned at source level.
 */

import { describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createApp,
  defineComponent,
  effectScope,
  h,
  nextTick,
  onBeforeUnmount,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { useMarkdownEditor } from '@osdlc/markdown-editor/vue'

const PANE = resolve(dirname(fileURLToPath(import.meta.url)), '../app/components/MdEditorPane.vue')

/** A child shaped like `MdEditorPane`: real engine editor, mirror emitted up. */
function paneShaped(withUnmountEmit: boolean) {
  return defineComponent({
    emits: ['update:view'],
    setup(_props, { emit }) {
      const host = ref<HTMLElement | null>(null)
      const doc = ref('# hello\n\nbody\n')
      const mode = ref<'live' | 'source'>('source')
      const { view } = useMarkdownEditor(host, { doc, mode, options: { provider: {} } as never })
      watch(view, (value) => emit('update:view', value ? 'VIEW' : null), { flush: 'sync' })
      if (withUnmountEmit) onBeforeUnmount(() => emit('update:view', null))
      return () => h('div', { ref: host })
    },
  })
}

/** Mount the replica, then unmount it the way a switch to read mode does. */
async function mirrorAfterUnmount(withUnmountEmit: boolean): Promise<string | null> {
  const show = ref(true)
  const mirror = shallowRef<string | null>(null)
  const Pane = paneShaped(withUnmountEmit)
  const Root = defineComponent({
    setup() {
      return () =>
        show.value
          ? h(Pane, { 'onUpdate:view': (value: string | null) => (mirror.value = value) })
          : h('p', 'read mode')
    },
  })

  const el = document.createElement('div')
  document.body.appendChild(el)
  const app = createApp(Root)
  app.mount(el)
  await nextTick()
  expect(mirror.value).toBe('VIEW')

  show.value = false
  await nextTick()
  const after = mirror.value
  app.unmount()
  el.remove()
  return after
}

describe('MdEditorPane view mirror', () => {
  test('a stopped scope runs onScopeDispose but its sync watcher no longer fires', () => {
    const seen: unknown[] = []
    const source = shallowRef<string | null>('VIEW')
    const scope = effectScope()
    scope.run(() => {
      watch(source, (value) => seen.push(value), { flush: 'sync' })
      onScopeDispose(() => {
        source.value = null
      })
    })
    scope.stop()

    // This is why the sync watch alone cannot carry the unmount: the dispose
    // ran and nulled the source, and the watcher saw nothing.
    expect(source.value).toBe(null)
    expect(seen).toEqual([])
  })

  test('without an unmount emit the mirror keeps the destroyed view', async () => {
    // The negative control: it is what makes the test below non-vacuous.
    expect(await mirrorAfterUnmount(false)).toBe('VIEW')
  })

  test('with an unmount emit the mirror goes null', async () => {
    expect(await mirrorAfterUnmount(true)).toBe(null)
  })

  test('MdEditorPane.vue carries that unmount emit', () => {
    const source = readFileSync(PANE, 'utf8')
    expect(source).toContain("onBeforeUnmount(() => emit('update:view', null))")
    expect(source).toMatch(/import \{[^}]*\bonBeforeUnmount\b[^}]*\} from 'vue'/)
  })
})
