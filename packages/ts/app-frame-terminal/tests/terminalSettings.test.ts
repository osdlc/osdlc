/** `<TerminalSettings>` against a real settings store. */
import { createApp, h, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSettingsStore } from '@osdlc/terminal-vue/core'
import { currentRuntime, setTerminalRuntime, type TerminalRuntime } from './fakeTerminalView.ts'

vi.mock('@osdlc/terminal-vue/module', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@osdlc/terminal-vue/module')>()),
  useTerminalRuntime: () => currentRuntime(),
}))
import TerminalSettings from '../app/components/TerminalSettings.vue'

let unmount: (() => void) | undefined
afterEach(() => {
  unmount?.()
  unmount = undefined
  setTerminalRuntime(undefined)
})

function mount() {
  const settings = createSettingsStore()
  setTerminalRuntime({ controller: { settings } } as unknown as TerminalRuntime)
  const el = document.createElement('div')
  document.body.append(el)
  const app = createApp({ render: () => h(TerminalSettings) })
  app.mount(el)
  unmount = () => {
    app.unmount()
    el.remove()
  }
  return { settings, el }
}

/** The number input in the label whose text starts with `label`. */
function numberField(el: HTMLElement, label: string): HTMLInputElement {
  const found = [...el.querySelectorAll('label')].find((l) =>
    l.textContent?.trim().startsWith(label),
  )
  const input = found?.querySelector<HTMLInputElement>('input[type="number"]')
  if (!input) throw new Error(`no number field labelled ${label}`)
  return input
}

describe('TerminalSettings', () => {
  it('keeps the stored value when a number field is cleared', async () => {
    const { settings, el } = mount()
    settings.set({ fontSize: 15, scrollback: 5000 })
    await nextTick()
    for (const label of ['Font size', 'Scrollback']) {
      const input = numberField(el, label)
      input.value = ''
      input.dispatchEvent(new Event('change'))
    }
    await nextTick()
    expect(settings.get()).toMatchObject({ fontSize: 15, scrollback: 5000 })
    // The field shows the value that was kept, not an empty box.
    expect(numberField(el, 'Scrollback').value).toBe('5000')
  })

  it('stores what an exited shell does to its pane', () => {
    const { settings, el } = mount()
    const select = el.querySelector<HTMLSelectElement>('[data-testid="terminal-close-on-exit"]')!
    expect(select.value).toBe('onCleanExit')
    select.value = 'never'
    select.dispatchEvent(new Event('change'))
    expect(settings.get().closeOnExit).toBe('never')
  })

  it('stores a number typed into a field', () => {
    const { settings, el } = mount()
    for (const [label, key, value] of [
      ['Font size', 'fontSize', 20],
      ['Scrollback', 'scrollback', 500],
    ] as const) {
      const input = numberField(el, label)
      input.value = String(value)
      input.dispatchEvent(new Event('change'))
      expect(settings.get()[key]).toBe(value)
    }
  })
})
