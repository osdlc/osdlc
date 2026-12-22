/**
 * `DsDialogBlur`'s own behaviour: what it asks before closing, what it tells the host, and what it
 * renders for a viewer. The `UModal` stub renders `#content` and nothing else, so the modal's own
 * Escape, focus trap and scroll lock are checked in the dashboard's overlay script, not here. The
 * back gesture reaches the dialog through a fake CloseWatcher.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, type Ref } from 'vue'

import { mountComponent, type MountedComponent } from '../setup/mountComponent'
import DsDialogBlur from '../../app/components/DsDialogBlur.vue'
import { useDsConfirm } from '../../app/composables/useDsConfirm'

class FakeWatcher {
  static made: FakeWatcher[] = []
  onclose: (() => void) | null = null
  oncancel: ((e: Event) => void) | null = null
  destroyed = false
  constructor() {
    FakeWatcher.made.push(this)
  }
  destroy() {
    this.destroyed = true
  }
}
const back = () => {
  const watcher = FakeWatcher.made.filter((w) => !w.destroyed).at(-1)!
  const cancel = new Event('cancel', { cancelable: true })
  watcher.oncancel!(cancel)
  if (!cancel.defaultPrevented) watcher.onclose!()
}

let mounted: MountedComponent | undefined
beforeEach(() => {
  FakeWatcher.made = []
  vi.stubGlobal('CloseWatcher', FakeWatcher)
  window.matchMedia = (() => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as never
})
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  useDsConfirm().handleCancel()
  vi.unstubAllGlobals()
})

interface Host {
  model: Ref<unknown>
  changes: Ref<unknown>
  updates: unknown[]
  closes: string[]
}

function mountHost(props: Record<string, unknown> = {}, slots: string[] = []): Host {
  const host: Host = {
    model: ref<unknown>(true),
    changes: ref<unknown>(undefined),
    updates: [],
    closes: [],
  }
  mounted = mountComponent(
    defineComponent({
      setup: () => () =>
        h(
          DsDialogBlur,
          {
            modelValue: host.model.value,
            changes: host.changes.value,
            ...props,
            'onUpdate:modelValue': (v: unknown) => host.updates.push(v),
            onClose: (r: string) => host.closes.push(r),
          },
          {
            default: () => h('p', 'body'),
            ...Object.fromEntries(slots.map((name) => [name, () => h('button', name)])),
          },
        ),
    }),
  )
  return host
}

const settle = async () => {
  await nextTick()
  await nextTick()
}

describe('DsDialogBlur', () => {
  test('a back press tells the host once: the model goes false and close says `back`', async () => {
    const host = mountHost()
    await settle()
    back()
    await settle()
    expect(host.updates).toEqual([false])
    expect(host.closes).toEqual(['back'])
  })

  test('an item model goes null on close, not false', async () => {
    const host = mountHost()
    host.model.value = { id: 1 }
    await settle()
    back()
    await settle()
    expect(host.updates).toEqual([null])
  })

  test('the host closing it reports `programmatic`, once', async () => {
    const host = mountHost()
    await settle()
    host.model.value = false
    await settle()
    expect(host.closes).toEqual(['programmatic'])
  })

  test("a dialog the host leaves open after a back press is still the host's to close", async () => {
    const host = mountHost()
    await settle()
    back()
    await settle()
    // The host ignored `update:modelValue`; closing it later is a separate close.
    host.model.value = false
    await settle()
    expect(host.closes).toEqual(['back', 'programmatic'])
  })

  test('not dismissible: no watcher, so back does nothing', async () => {
    mountHost({ dismissible: false })
    await settle()
    expect(FakeWatcher.made.filter((w) => !w.destroyed)).toHaveLength(0)
  })

  test('with unedited changes, back closes with no question', async () => {
    const host = mountHost()
    host.changes.value = { name: 'a' }
    await settle()
    back()
    await settle()
    expect(useDsConfirm().state.value.open).toBe(false)
    expect(host.updates).toEqual([false])
  })

  test('with edited changes, back asks; declining keeps it open, accepting closes it', async () => {
    const host = mountHost()
    host.changes.value = { name: 'a' }
    await settle()
    host.changes.value = { name: 'ab' }
    await settle()

    back()
    await settle()
    expect(useDsConfirm().state.value.open).toBe(true)
    expect(useDsConfirm().state.value.opts.title).toBe('Discard your changes?')
    expect(host.updates).toEqual([])
    useDsConfirm().handleCancel()
    await settle()
    expect(host.updates).toEqual([])

    // The refused watcher is armed again.
    back()
    await settle()
    expect(useDsConfirm().state.value.open).toBe(true)
    useDsConfirm().handleConfirm()
    await settle()
    expect(host.updates).toEqual([false])
    expect(host.closes).toEqual(['back'])
  })

  test('undoing every edit clears the question, and an emptied field equals a missing one', async () => {
    const host = mountHost()
    host.changes.value = { name: null }
    await settle()
    host.changes.value = { name: 'x' }
    await settle()
    host.changes.value = { name: '' }
    await settle()
    back()
    await settle()
    expect(useDsConfirm().state.value.open).toBe(false)
    expect(host.updates).toEqual([false])
  })

  test('the panel carries its marker and the header and footer render around the content', async () => {
    mountHost({}, ['header', 'footer'])
    await settle()
    const panel = document.body.querySelector('[data-ds-dialog-panel]')!
    expect([...panel.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'header',
      'footer',
    ])
  })

  test('`outside` renders only for a bare dialog, beside the panel', async () => {
    mountHost({ bare: true }, ['outside'])
    await settle()
    const panel = document.body.querySelector('[data-ds-dialog-panel]')!
    expect(panel.textContent).toBe('body')
    const outside = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent === 'outside',
    )!
    expect(outside.closest('[data-ds-dialog-panel]')).toBeNull()
  })

  test('a press that starts or ends in the viewer is not a tap outside; one on the frame closes', async () => {
    const host = mountHost({ bare: true })
    await settle()
    const panel = document.body.querySelector('[data-ds-dialog-panel]') as HTMLElement
    const frame = panel.parentElement!
    const press = (down: Element, up: Element, click: Element) => {
      down.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      up.dispatchEvent(new Event('pointerup', { bubbles: true }))
      click.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    press(panel, frame, frame)
    press(frame, panel, frame)
    await settle()
    expect(host.updates).toEqual([])

    press(frame, frame, frame)
    await settle()
    expect(host.updates).toEqual([false])
    expect(host.closes).toEqual(['scrim'])
  })

  test('an item model set to null does not blank the panel while it leaves', async () => {
    const item = ref<{ name: string } | null>({ name: 'Ada' })
    mounted = mountComponent(
      defineComponent({
        setup: () => () =>
          h(
            DsDialogBlur,
            { modelValue: item.value },
            // Reads the item as a call site does: `item.name` throws once the model is null.
            { default: () => h('p', item.value!.name) },
          ),
      }),
    )
    await settle()
    expect(document.body.querySelector('[data-ds-dialog-panel]')!.textContent).toBe('Ada')

    item.value = null
    await settle()

    expect(document.body.querySelector('[data-ds-dialog-panel]')!.textContent).toBe('Ada')
  })

  test('an item id of 0 is an item shown, so back closes it', async () => {
    const host = mountHost()
    host.model.value = 0
    await settle()
    back()
    await settle()
    expect(host.updates).toEqual([null])
  })

  test('null, undefined and false are closed: back does nothing', async () => {
    for (const closed of [null, undefined, false]) {
      const host = mountHost()
      host.model.value = closed
      await settle()
      const before = FakeWatcher.made.filter((w) => !w.destroyed).length
      expect(before).toBe(0)
      expect(host.updates).toEqual([])
      mounted?.unmount()
      mounted = undefined
    }
  })

  test('an Escape that closed nothing is not reported by a later programmatic close', async () => {
    const host = mountHost()
    await settle()
    const press = (type: 'keydown' | 'keyup') =>
      document.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', bubbles: true }))
    press('keydown')
    press('keyup')
    host.model.value = false
    await settle()
    expect(host.closes).toEqual(['programmatic'])
  })

  test('an Escape for a newer layer is not recorded', async () => {
    const host = mountHost()
    await settle()
    document.body
      .querySelector('[data-ds-dialog-panel]')!
      .parentElement!.setAttribute('role', 'dialog')
    const newer = document.createElement('div')
    newer.setAttribute('role', 'dialog')
    document.body.append(newer)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    host.model.value = false
    await settle()

    expect(host.closes).toEqual(['programmatic'])
    newer.remove()
  })
})

describe('DsDialogBlur body focus', () => {
  class FakeResizeObserver {
    static made: FakeResizeObserver[] = []
    constructor(readonly callback: () => void) {
      FakeResizeObserver.made.push(this)
    }
    observe() {}
    disconnect() {}
  }
  const resized = async () => {
    for (const observer of FakeResizeObserver.made) observer.callback()
    await nextTick()
  }

  let scrollHeight = 0
  const own = (name: string) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
  const saved = { scrollHeight: own('scrollHeight'), clientHeight: own('clientHeight') }
  beforeEach(() => {
    FakeResizeObserver.made = []
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 400,
    })
  })
  afterEach(() => {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
    }
  })

  test('a body that overflows takes focus, and leaves the tab order once its content fits', async () => {
    scrollHeight = 600
    mountHost()
    await settle()
    const body = document.body.querySelector('[data-ds-dialog-panel] .overflow-y-auto')!

    await resized()
    expect(body.getAttribute('tabindex')).toBe('0')

    scrollHeight = 300
    await resized()
    expect(body.hasAttribute('tabindex')).toBe(false)
  })
})
