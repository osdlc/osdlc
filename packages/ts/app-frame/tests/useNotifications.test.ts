import { describe, expect, test, vi } from 'vitest'
import { notifyWithDeps, resolveNotifyGate } from '../app/composables/useNotifications'
import type { NotifyDeps } from '../app/composables/useNotifications'

describe('resolveNotifyGate', () => {
  test('defaults to true for an empty values object', () => {
    expect(resolveNotifyGate({}, 'todo')).toBe(true)
  })

  test('an explicit master notify.os:false disables any source', () => {
    expect(resolveNotifyGate({ 'notify.os': false }, 'todo')).toBe(false)
    expect(resolveNotifyGate({ 'notify.os': false }, 'notes')).toBe(false)
  })

  test('a per-source notify.<source>.os:false disables only that source', () => {
    expect(resolveNotifyGate({ 'notify.todo.os': false }, 'todo')).toBe(false)
    expect(resolveNotifyGate({ 'notify.todo.os': false }, 'notes')).toBe(true)
  })

  test('an explicit notify.os:true does not change the default-on behavior', () => {
    expect(resolveNotifyGate({ 'notify.os': true }, 'todo')).toBe(true)
  })
})

function makeDeps(overrides: Partial<NotifyDeps> = {}): NotifyDeps & {
  toastCalls: unknown[]
  osCalls: unknown[]
} {
  const toastCalls: unknown[] = []
  const osCalls: unknown[] = []
  return {
    toastShow: (opts) => {
      toastCalls.push(opts)
    },
    isTauri: false,
    osEnabled: async () => true,
    sendOsNotification: async (opts) => {
      osCalls.push(opts)
    },
    toastCalls,
    osCalls,
    ...overrides,
  }
}

describe('notifyWithDeps', () => {
  test('always calls toastShow with the right status/title/description regardless of platform', async () => {
    const deps = makeDeps({ isTauri: false })
    await notifyWithDeps(
      'todo',
      { level: 'success', title: 'Sync complete', description: 'ok' },
      deps,
    )
    expect(deps.toastCalls).toEqual([
      { status: 'success', title: 'Sync complete', description: 'ok' },
    ])
  })

  test('does not call sendOsNotification when isTauri is false', async () => {
    const deps = makeDeps({ isTauri: false })
    await notifyWithDeps('todo', { level: 'info', title: 'hi' }, deps)
    expect(deps.osCalls).toEqual([])
  })

  test('calls sendOsNotification when isTauri is true and osEnabled resolves true', async () => {
    const deps = makeDeps({ isTauri: true, osEnabled: async () => true })
    await notifyWithDeps(
      'todo',
      { level: 'error', title: 'Sync failed', description: 'oops' },
      deps,
    )
    expect(deps.osCalls).toEqual([{ title: 'Sync failed', body: 'oops' }])
  })

  test('does not call sendOsNotification when isTauri is true but osEnabled resolves false', async () => {
    const deps = makeDeps({ isTauri: true, osEnabled: async () => false })
    await notifyWithDeps('todo', { level: 'warning', title: 'heads up' }, deps)
    expect(deps.osCalls).toEqual([])
  })

  test('maps actions[0]/actions[1] onto the toast action/secondary fields', async () => {
    const deps = makeDeps()
    const run = vi.fn(() => {})
    const runSecondary = vi.fn(() => {})
    await notifyWithDeps(
      'todo',
      {
        level: 'success',
        title: 'Deleted',
        actions: [
          { label: 'Undo', run },
          { label: 'Show details', run: runSecondary },
        ],
      },
      deps,
    )
    expect(deps.toastCalls).toEqual([
      {
        status: 'success',
        title: 'Deleted',
        description: undefined,
        action: { label: 'Undo', onSelect: run },
        secondary: { label: 'Show details', onSelect: runSecondary },
      },
    ])
  })

  test('omits action/secondary entirely when no actions are given', async () => {
    const deps = makeDeps()
    await notifyWithDeps('todo', { level: 'info', title: 'hi' }, deps)
    expect(deps.toastCalls).toEqual([{ status: 'info', title: 'hi', description: undefined }])
  })

  test('supports bun:test vi.fn() for call tracking too', async () => {
    const toastShow = vi.fn(() => {})
    const sendOsNotification = vi.fn(async () => {})
    const deps: NotifyDeps = {
      toastShow,
      isTauri: true,
      osEnabled: async () => true,
      sendOsNotification,
    }
    await notifyWithDeps('notes', { level: 'success', title: 't' }, deps)
    expect(toastShow).toHaveBeenCalledTimes(1)
    expect(sendOsNotification).toHaveBeenCalledTimes(1)
  })
})
