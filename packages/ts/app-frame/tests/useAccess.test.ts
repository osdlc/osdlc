/**
 * The viewer's access: synchronous on the desktop, loaded once from the
 * provider elsewhere, denied until then; and the reasons a gate gives.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { effectScope } from 'vue'
import { provideAccess, resetAccess, useAccess, useGate } from '../app/composables/useAccess'
import { ALL_PERMISSIONS, type AccessState, type Permission } from '../app/utils/access'

const LOCAL_FULL: AccessState = {
  context: 'webLocal',
  grant: 'full',
  permissions: ['write', 'launchApps', 'hostPaths', 'manageSharing'],
}
const REMOTE_READ: AccessState = { context: 'webRemote', grant: 'read', permissions: [] }
const REMOTE_FULL: AccessState = { context: 'webRemote', grant: 'full', permissions: ['write'] }
const REMOTE_ADMIN: AccessState = {
  context: 'webRemote',
  grant: 'admin',
  permissions: ['write', 'launchApps', 'hostPaths', 'terminal'],
}

const win = window as unknown as Record<string, unknown>
afterEach(() => {
  delete win.__TAURI_INTERNALS__
  resetAccess()
})

describe('useAccess', () => {
  test('desktop: synchronous desktop, full, every permission, with no provider', () => {
    win.__TAURI_INTERNALS__ = {}
    const access = useAccess()
    expect(access.ready.value).toBe(true)
    expect(access.context.value).toBe('desktop')
    expect(access.grant.value).toBe('full')
    expect(access.readOnly.value).toBe(false)
    for (const p of ALL_PERMISSIONS) expect(access.can(p), p).toBe(true)
    expect(access.can('terminal')).toBe(true)
  })

  test('web: denies everything until the provider answers', async () => {
    let answer!: (s: AccessState) => void
    provideAccess({ load: () => new Promise((resolve) => (answer = resolve)) })
    const access = useAccess()

    expect(access.ready.value).toBe(false)
    expect(access.readOnly.value).toBe(true)
    for (const p of ALL_PERMISSIONS) expect(access.can(p), p).toBe(false)

    answer(LOCAL_FULL)
    await vi.waitFor(() => expect(access.ready.value).toBe(true))
    expect(access.can('manageSharing')).toBe(true)
  })

  test("web: a replaced provider's late answer is dropped", async () => {
    let answerOld!: (s: AccessState) => void
    provideAccess({ load: () => new Promise((resolve) => (answerOld = resolve)) })
    const access = useAccess()
    access.can('write') // starts the old provider's load

    provideAccess({ load: async () => REMOTE_READ })
    await vi.waitFor(() => expect(access.ready.value).toBe(true))
    answerOld(LOCAL_FULL)
    await Promise.resolve()

    expect(access.context.value).toBe('webRemote')
    expect(access.can('write')).toBe(false)
  })

  test.each<[string, AccessState, boolean, Permission[]]>([
    ['webLocal + full', LOCAL_FULL, false, ['write', 'launchApps', 'hostPaths', 'manageSharing']],
    ['webRemote + read', REMOTE_READ, true, []],
    ['webRemote + full', REMOTE_FULL, false, ['write']],
    ['webRemote + admin', REMOTE_ADMIN, false, ['write', 'launchApps', 'hostPaths', 'terminal']],
  ])('web: %s', async (_name, state, readOnly, granted) => {
    provideAccess({ load: async () => state })
    const access = useAccess()
    await vi.waitFor(() => expect(access.ready.value).toBe(true))

    expect(access.context.value).toBe(state.context)
    expect(access.grant.value).toBe(state.grant)
    expect(access.readOnly.value).toBe(readOnly)
    for (const p of ALL_PERMISSIONS) expect(access.can(p), p).toBe(granted.includes(p))
  })

  test('loads once however many callers ask', async () => {
    const load = vi.fn(async () => LOCAL_FULL)
    provideAccess({ load })
    const a = useAccess()
    const b = useAccess()
    a.can('write')
    b.can('write')
    await vi.waitFor(() => expect(a.ready.value).toBe(true))
    useAccess().can('write')
    expect(load).toHaveBeenCalledTimes(1)
  })

  test('a failed load leaves everything denied', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    provideAccess({ load: async () => Promise.reject(new Error('offline')) })
    const access = useAccess()
    access.can('write')
    await vi.waitFor(() => expect(warn).toHaveBeenCalled())
    expect(access.ready.value).toBe(false)
    expect(access.can('write')).toBe(false)
    warn.mockRestore()
  })

  test.each([{ error: 'unauthorized' }, { permissions: 'terminal' }, null])(
    'an answer with no permission list, such as %j, leaves everything denied',
    async (body) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      provideAccess({ load: async () => body as unknown as AccessState })
      const access = useAccess()
      expect(access.can('terminal')).toBe(false)
      await vi.waitFor(() => expect(warn).toHaveBeenCalled())
      for (const p of ALL_PERMISSIONS) expect(access.can(p), p).toBe(false)
      expect(access.ready.value).toBe(false)
      warn.mockRestore()
    },
  )
})

describe('useGate', () => {
  test.each<[Permission, string]>([
    ['write', 'View-only link: ask for full access'],
    ['launchApps', 'Only on the computer running this app'],
    ['hostPaths', 'Only on the computer running this app'],
    ['manageSharing', 'Desktop app only'],
    ['nativeUi', 'Desktop app only'],
    ['osNotifications', 'Desktop app only'],
  ])('%s is denied with its reason', (permission, reason) => {
    provideAccess({ load: async () => REMOTE_READ })
    const gate = effectScope().run(() => useGate(permission))!
    expect(gate.allowed.value).toBe(false)
    expect(gate.reason.value).toBe(reason)
  })

  test('an allowed permission has no reason', async () => {
    provideAccess({ load: async () => REMOTE_FULL })
    const gate = useGate('write')
    await vi.waitFor(() => expect(gate.allowed.value).toBe(true))
    expect(gate.allowed.value).toBe(true)
    expect(gate.reason.value).toBeUndefined()
  })
})
