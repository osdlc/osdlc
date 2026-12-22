import { describe, expect, test } from 'vitest'
import { nextTick, reactive } from 'vue'
import { mountComponent } from '../setup/mountComponent'
import DsDataGridViewSwitch from '../../app/components/DsDataGridViewSwitch.vue'
import type { DsGridFileView } from '../../app/utils/dataGrid'

function mount(start: DsGridFileView, extra: Record<string, unknown> = {}) {
  const picks: DsGridFileView[] = []
  const props = reactive({
    modelValue: start,
    ...extra,
    'onUpdate:modelValue': (v: DsGridFileView) => {
      picks.push(v)
      props.modelValue = v
    },
  })
  const m = mountComponent(DsDataGridViewSwitch, props)
  const opts = () => [...m.host.querySelectorAll<HTMLElement>('[role="radio"]')]
  return { m, picks, opts }
}

describe('DsDataGridViewSwitch', () => {
  test('a radiogroup of Table and Source, one tab stop on the picked view', () => {
    const { m, opts } = mount('table')
    expect(m.host.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('View')
    expect(opts().map((o) => o.textContent?.trim())).toEqual(['Table', 'Source'])
    expect(opts().map((o) => o.dataset.mode)).toEqual(['table', 'source'])
    expect(opts().map((o) => o.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect(opts().map((o) => o.tabIndex)).toEqual([0, -1])
    m.unmount()
  })

  test('a click picks; ←/→ flip', async () => {
    const { m, picks, opts } = mount('table')
    opts()[1]!.click()
    await nextTick()
    expect(picks).toEqual(['source'])
    m.host
      .querySelector('[role="radiogroup"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await nextTick()
    expect(picks).toEqual(['source', 'table'])
    expect(opts().map((o) => o.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    m.unmount()
  })

  const key = (m: ReturnType<typeof mount>['m'], k: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
    m.host.querySelector('[role="radiogroup"]')!.dispatchEvent(event)
    return event
  }

  test('↑/↓ move the pick too; Home and End pick the first and last view', async () => {
    const { m, picks } = mount('table')
    key(m, 'ArrowDown')
    await nextTick()
    key(m, 'ArrowUp')
    await nextTick()
    key(m, 'End')
    await nextTick()
    key(m, 'Home')
    await nextTick()
    expect(picks).toEqual(['source', 'table', 'source', 'table'])
    m.unmount()
  })

  test('keys with Ctrl, Alt or Meta pass through', async () => {
    const { m, picks } = mount('table')
    for (const init of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }])
      expect(key(m, 'ArrowRight', init).defaultPrevented).toBe(false)
    await nextTick()
    expect(picks).toEqual([])
    m.unmount()
  })

  test('controls names the element each view shows', () => {
    const { m, opts } = mount('table', { controls: { table: 'grid-1', source: 'src-1' } })
    expect(opts().map((o) => o.getAttribute('aria-controls'))).toEqual(['grid-1', 'src-1'])
    m.unmount()
  })

  test('the picked view takes focus after a key', async () => {
    const { m, opts } = mount('table')
    opts()[0]!.focus()
    key(m, 'ArrowRight')
    await nextTick()
    await Promise.resolve()
    expect(document.activeElement).toBe(opts()[1])
    m.unmount()
  })
})
