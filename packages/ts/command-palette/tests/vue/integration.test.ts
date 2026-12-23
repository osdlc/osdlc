// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import { defineComponent, effectScope, nextTick, ref } from 'vue'

import type { ChordPlatform } from '../../src/index.ts'
import { createPaletteContributions, usePaletteShortcuts } from '../../src/vue/index.ts'
import { mount, press } from './mount.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

describe('usePaletteShortcuts', () => {
  function setup(platform: ChordPlatform = 'any') {
    const open = ref(false)
    const scope = ref<'all' | 'commands' | null>(null)
    const enabled = ref(true)
    const { unmount } = mount(
      defineComponent(() => {
        usePaletteShortcuts({
          open,
          scope,
          enabled,
          platform,
          shortcuts: [
            { chord: 'mod+k', scope: 'all', toggle: true },
            { chord: '/', scope: 'commands' },
          ],
        })
        return () => null
      }),
    )
    cleanups.push(unmount)
    return { open, scope, enabled, unmount }
  }

  test('a shortcut opens the palette on its scope and is taken from the browser', () => {
    const { open, scope } = setup()
    expect(press(document.body, 'k', { ctrlKey: true }).defaultPrevented).toBe(true)
    expect([open.value, scope.value]).toEqual([true, 'all'])
    press(document.body, 'k', { ctrlKey: true })
    expect([open.value, scope.value]).toEqual([false, 'all'])
  })

  test('other keys pass through', () => {
    const { open } = setup()
    expect(press(document.body, 'j', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(open.value).toBe(false)
  })

  test('the platform decides which key is mod', () => {
    const { open } = setup('mac')
    press(document.body, 'k', { ctrlKey: true })
    expect(open.value).toBe(false)
    press(document.body, 'k', { metaKey: true })
    expect(open.value).toBe(true)
  })

  test('/ typed into an input inside a shadow root is text', () => {
    const { open } = setup()
    const host = document.createElement('div')
    document.body.append(host)
    cleanups.push(() => host.remove())
    const input = document.createElement('input')
    host.attachShadow({ mode: 'open' }).append(input)
    press(input, '/')
    expect(open.value).toBe(false)
  })

  test('it listens only while enabled and mounted', () => {
    const { open, enabled, unmount } = setup()
    enabled.value = false
    press(document.body, 'k', { metaKey: true })
    expect(open.value).toBe(false)
    enabled.value = true
    unmount()
    press(document.body, 'k', { metaKey: true })
    expect(open.value).toBe(false)
  })
})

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
