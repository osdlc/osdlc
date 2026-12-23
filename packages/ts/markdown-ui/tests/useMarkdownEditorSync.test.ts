/**
 * No DOM needed: the composable is two watchers over two refs. The model is
 * a writable computed over a backing ref so the tests can count exactly the
 * writes the composable makes — external writes go straight to the backing
 * ref and are never counted.
 */
import { describe, expect, test } from 'vitest'
import { computed, nextTick, type Ref, ref } from 'vue'
import { useMarkdownEditorSync } from '../app/composables/useMarkdownEditorSync'

/** Flush the watcher queue, then let the `applying` guard release. */
async function settle(): Promise<void> {
  await nextTick()
  await nextTick()
}

function countedModel(initial: string): {
  model: Ref<string>
  backing: Ref<string>
  writes: () => number
} {
  const backing = ref(initial)
  let writes = 0
  const model = computed({
    get: () => backing.value,
    set: (value: string) => {
      writes += 1
      backing.value = value
    },
  })
  return { model, backing, writes: () => writes }
}

describe('useMarkdownEditorSync', () => {
  test('starts from the model value', () => {
    const { model } = countedModel('hello')
    const { text } = useMarkdownEditorSync(model)
    expect(text.value).toBe('hello')
  })

  test('external model write reaches text without echoing back', async () => {
    const { model, backing, writes } = countedModel('a')
    const { text } = useMarkdownEditorSync(model)

    backing.value = 'saved elsewhere'
    await settle()

    expect(text.value).toBe('saved elsewhere')
    expect(writes()).toBe(0)

    // The guard released: a later user edit still emits.
    text.value = 'user edit'
    await settle()
    expect(writes()).toBe(1)
    expect(model.value).toBe('user edit')
  })

  test('user edit of text writes model exactly once', async () => {
    const { model, writes } = countedModel('a')
    const { text } = useMarkdownEditorSync(model)

    text.value = 'edited'
    await settle()

    expect(model.value).toBe('edited')
    expect(writes()).toBe(1)

    // No ping-pong: further flushes add nothing.
    await settle()
    expect(writes()).toBe(1)
    expect(text.value).toBe('edited')
  })

  test('equal values move nothing', async () => {
    const { model, backing, writes } = countedModel('same')
    const { text } = useMarkdownEditorSync(model)

    backing.value = 'same'
    text.value = 'same'
    await settle()

    expect(writes()).toBe(0)
    expect(text.value).toBe('same')
    expect(model.value).toBe('same')
  })
})
