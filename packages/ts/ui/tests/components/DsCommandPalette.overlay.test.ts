/** How the palette leaves its modal: Escape beside a close watcher, and a press on a toast. */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { h } from 'vue'

import { mountWithModal, pressOutside } from '../setup/mountWithModal'
import DsCommandPalette from '../../app/components/DsCommandPalette.vue'

const matchMedia = window.matchMedia
let mounted: ReturnType<typeof mountWithModal> | undefined
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
  window.matchMedia = matchMedia
})

function mount() {
  const updates: boolean[] = []
  mounted = mountWithModal(() =>
    h(DsCommandPalette, {
      modelValue: true,
      groups: [{ items: [{ key: 'a', label: 'A' }] }],
      scopes: [{ key: 'all', label: 'All' }],
      'onUpdate:modelValue': (v: boolean) => updates.push(v),
    }),
  )
  const field = mounted.host.querySelector('.ds-command-palette__input')!
  const chip = mounted.host.querySelector('[data-scope]')!
  const escape = (from: Element = field) => {
    from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    const modal = mounted!.modal('Command palette')
    modal.content.onEscapeKeyDown!()
    modal.dismiss()
  }
  return { updates, chip, escape, modal: () => mounted!.modal('Command palette') }
}

/** A `CloseWatcher` stand-in on a touch screen; `made` holds each one, newest last. */
function stubCloseWatcher() {
  const made: { onclose: (() => void) | null; destroyed: boolean }[] = []
  vi.stubGlobal(
    'CloseWatcher',
    class {
      onclose: (() => void) | null = null
      oncancel = null
      destroyed = false
      constructor() {
        made.push(this)
      }
      destroy() {
        this.destroyed = true
      }
    },
  )
  window.matchMedia = (() => ({ matches: true })) as never
  return made
}

describe('DsCommandPalette in its modal', () => {
  test('an Escape is left to an active close watcher, which closes the palette once', () => {
    const made = stubCloseWatcher()
    const { updates, escape } = mount()
    escape()
    expect(updates).toEqual([])
    made.at(-1)!.onclose!()
    expect(updates).toEqual([false])
  })

  test('so is an Escape on a scope chip', () => {
    stubCloseWatcher()
    const { updates, chip, escape } = mount()
    escape(chip)
    expect(updates).toEqual([])
  })

  test('with no close watcher an Escape closes it', () => {
    const { updates, escape } = mount()
    escape()
    expect(updates[0]).toBe(false)
  })

  test('an Escape on a scope chip closes it once', () => {
    const { updates, chip, escape } = mount()
    escape(chip)
    expect(updates).toEqual([false])
  })

  test('a press on a toast leaves it open', () => {
    const { modal } = mount()
    const card = document.createElement('div')
    card.setAttribute('data-ds-toast', '')
    document.body.append(card)
    const event = pressOutside(card)
    modal().content.onPointerDownOutside!(event)
    expect(event.defaultPrevented).toBe(true)
    card.remove()
  })
})
