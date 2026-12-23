/**
 * How the refusal dialog sits on the page: above a dialog that was already open, named once, and
 * left open by a press on a toast.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { h, nextTick, reactive } from 'vue'

import { mountWithModal, pressOutside } from '../setup/mountWithModal'
import DsConflictDialog from '../../app/components/DsConflictDialog.vue'

let mounted: ReturnType<typeof mountWithModal> | undefined
const matchMedia = window.matchMedia
afterEach(() => {
  vi.unstubAllGlobals()
  window.matchMedia = matchMedia
  mounted?.unmount()
  mounted = undefined
})

function mount(props: Record<string, unknown> = {}) {
  const all = reactive({ open: true, title: 'Name taken', reason: 'It exists.', ...props })
  mounted = mountWithModal(() => h(DsConflictDialog, all))
  return { ...mounted, props: all }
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

describe('DsConflictDialog', () => {
  test('its modal is made on opening, so it is above a dialog that is already open', async () => {
    const { host, props } = mount({ open: false })
    expect(host.querySelector('[role=dialog]')).toBeNull()
    props.open = true
    await nextTick()
    expect(host.querySelector('[role=dialog]')).not.toBeNull()
  })

  test('it has the z-index of the dialogs it opens over', () => {
    const { ui } = mount().modal('Name taken')
    expect(ui.overlay).toContain('z-50')
    expect(ui.content).toContain('z-50')
  })

  test('there is one dialog, and it has a name', () => {
    const { host } = mount()
    const dialogs = host.querySelectorAll('[role=dialog], [role=alertdialog]')
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0]!.getAttribute('aria-label')).toBe('Name taken')
  })

  test('details that repeat a line survive a change', async () => {
    const { host, props } = mount({ details: ['a.md', 'b.md', 'a.md'] })
    Object.assign(props, { details: ['c.md', 'a.md', 'a.md', 'b.md'] })
    await nextTick()
    const lines = () => [...host.querySelectorAll('.font-mono p')].map((p) => p.textContent)
    expect(lines()).toEqual(['c.md', 'a.md', 'a.md', 'b.md'])
    Object.assign(props, { details: ['b.md'] })
    await nextTick()
    expect(lines()).toEqual(['b.md'])
  })

  test('back closes it, and an Escape is left to the watcher so it is answered once', () => {
    const made = stubCloseWatcher()
    const updates: boolean[] = []
    const { modal } = mount({ 'onUpdate:open': (v: boolean) => updates.push(v) })
    expect(made).toHaveLength(1)
    modal('Name taken').content.onEscapeKeyDown!()
    modal('Name taken').dismiss()
    expect(updates).toEqual([])
    made[0]!.onclose!()
    expect(updates).toEqual([false])
  })

  test('with no close watcher an Escape closes it', () => {
    const updates: boolean[] = []
    const { modal } = mount({ 'onUpdate:open': (v: boolean) => updates.push(v) })
    modal('Name taken').content.onEscapeKeyDown!()
    modal('Name taken').dismiss()
    expect(updates).toEqual([false])
  })

  test('a press on a toast does not dismiss it', () => {
    const { modal } = mount()
    const card = document.createElement('div')
    card.setAttribute('data-ds-toast', '')
    document.body.append(card)
    const event = pressOutside(card)
    modal('Name taken').content.onPointerDownOutside!(event)
    expect(event.defaultPrevented).toBe(true)
    card.remove()
  })
})
