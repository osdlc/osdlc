import { describe, expect, it, vi } from 'vitest'
import { createSettingsStore } from '../src/core/settings.ts'
import { createTerminalController, LAYOUT_STORAGE_PREFIX } from '../src/module/controller.ts'
import type { TerminalTransport } from '../src/core/transport.ts'

function storageWith(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: vi.fn((k: string, v: string) => void data.set(k, v)),
  }
}

describe('storage keys', () => {
  it('are named osdlc.terminal.*', () => {
    expect(LAYOUT_STORAGE_PREFIX).toBe('osdlc.terminal.layout.v1:')
  })

  it('settings are written under the new key', () => {
    const storage = storageWith()
    createSettingsStore(storage).set({ fontSize: 15 })
    expect([...storage.data.keys()]).toEqual(['osdlc.terminal.settings.v1'])
  })

  it('settings are read from the earlier key when the new one is empty', () => {
    const storage = storageWith({ 'sdlc.terminal.settings.v1': JSON.stringify({ fontSize: 17 }) })
    expect(createSettingsStore(storage).get().fontSize).toBe(17)
  })

  it('the new settings key wins over the earlier one', () => {
    const storage = storageWith({
      'sdlc.terminal.settings.v1': JSON.stringify({ fontSize: 17 }),
      'osdlc.terminal.settings.v1': JSON.stringify({ fontSize: 12 }),
    })
    expect(createSettingsStore(storage).get().fontSize).toBe(12)
  })

  it('a layout is read from the earlier key when the new one is empty', async () => {
    const layout = JSON.stringify({
      tabs: [{ id: 't1', root: { kind: 'leaf', id: 'l1', sessionId: 's1' }, activeLeaf: 'l1' }],
      activeTab: 't1',
    })
    const transport: TerminalTransport = {
      profiles: async () => [],
      spawn: async () => {
        throw new Error('not used')
      },
      list: async () => [
        {
          id: 's1',
          pid: 1,
          cwd: '/',
          title: 'sh',
          cols: 80,
          rows: 24,
          exit: null,
          lastCommand: null,
          lastExit: null,
          foregroundPid: null,
          attachments: 0,
        },
      ],
      kill: async () => {},
      attach: async () => {
        throw new Error('not used')
      },
    }
    const controller = createTerminalController({
      transport,
      settings: createSettingsStore(),
      storage: storageWith({ 'sdlc.terminal.layout.v1:w': layout }),
      windowKey: 'w',
      reveal: vi.fn(),
      attachTimeoutMs: 20,
    })
    await controller.restore()
    expect(controller.layout().tabs.map((t) => t.id)).toEqual(['t1'])
  })
})
