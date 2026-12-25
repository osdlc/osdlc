// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { defineComponent, effectScope, nextTick, ref } from 'vue'

import { createPaletteContributions } from '../../src/vue/index.ts'
import { mount } from './mount.ts'

describe('createPaletteContributions', () => {
  test('a page contributes while it is mounted, and its changes are followed', async () => {
    const contributions = createPaletteContributions<string>()
    const current = contributions.useContribution('main')
    const source = ref<string | null>('one')
    const { unmount } = mount(
      defineComponent(() => {
        contributions.contribute('main', source)
        return () => null
      }),
    )
    expect(current.value).toBe('one')
    source.value = 'two'
    await nextTick()
    expect(current.value).toBe('two')
    source.value = null
    await nextTick()
    expect(current.value).toBeNull()
    source.value = 'three'
    await nextTick()
    unmount()
    expect(current.value).toBeNull()
  })

  test('the palette can switch keys', () => {
    const contributions = createPaletteContributions<string>()
    const key = ref('a')
    const current = contributions.useContribution(key)
    const release = contributions.contribute('b', 'for b')
    expect(current.value).toBeNull()
    key.value = 'b'
    expect(current.value).toBe('for b')
    release()
    expect(current.value).toBeNull()
  })

  test('releasing by hand and by scope does not touch the contribution below', () => {
    const contributions = createPaletteContributions<string>()
    contributions.contribute('main', 'app')
    const scope = effectScope()
    const release = scope.run(() => contributions.contribute('main', 'page'))!
    release()
    scope.stop()
    expect(contributions.useContribution('main').value).toBe('app')
  })

  test('clear drops a contribution whose component is still mounted', async () => {
    const contributions = createPaletteContributions<string>()
    const source = ref('page')
    contributions.contribute('main', source)
    contributions.clear()
    source.value = 'changed'
    await nextTick()
    expect(contributions.useContribution('main').value).toBeNull()
  })
})
