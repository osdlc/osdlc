import { expect, test } from 'vitest'
import { createStaticVNode, h, nextTick, ref } from 'vue'
import { mountHeadless } from '../src/testing/headlessRenderer.ts'

// What the Vue compiler emits for a long run of static markup.
test('static markup mounts as one #static node, in place, and unmounts', async () => {
  const shown = ref(true)
  const { app, root } = mountHeadless({
    render: () =>
      h('section', [h('i'), shown.value ? createStaticVNode('<p>a</p><p>b</p>', 2) : null, h('b')]),
  })
  const section = root.children[0]!
  expect(section.children.map((n) => n.tag)).toEqual(['i', '#static', 'b'])
  expect(section.children[1]!.text).toBe('<p>a</p><p>b</p>')

  shown.value = false
  await nextTick()
  expect(section.children.map((n) => n.tag)).toEqual(['i', '#comment', 'b'])
  app.unmount()
})
