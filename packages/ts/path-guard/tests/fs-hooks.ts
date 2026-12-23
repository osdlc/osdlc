import { vi } from 'vitest'

type FsPromises = typeof import('node:fs/promises')

// `vi.hoisted` runs before the `vi.mock` factory below, which `vi.mock` hoists
// above the imports. A hoisted binding cannot be exported directly, so `hook`
// re-exports it.
const hooks = vi.hoisted(() => ({
  /** Runs once, between the containment check and the real open. */
  beforeOpen: null as null | (() => Promise<void>),
  /** The handle the last `open` returned, so a test can check that it was closed. */
  lastHandle: null as null | Awaited<ReturnType<FsPromises['open']>>,
  /** Runs around the next `realpath` call only. */
  aroundNextRealpath: null as null | { before: () => Promise<void>; after: () => Promise<void> },
  /** When set, path-based `lstat` reports this inode, as when the path now resolves to another file. */
  lstatIno: null as bigint | null,
  /** When set, the `stat` of an opened handle reports this inode. */
  handleIno: null as bigint | null,
  /** When set, path-based `lstat` reports this device, as when the path now resolves onto another mount. */
  lstatDev: null as bigint | null,
}))

/**
 * One `node:fs/promises` mock for the test files that import this module. Each
 * hook is a pass-through until a test sets it. Import the module under test
 * after this one, so it loads the mock.
 */
export const hook = hooks

export function resetHooks(): void {
  hook.beforeOpen = null
  hook.lastHandle = null
  hook.aroundNextRealpath = null
  hook.lstatIno = null
  hook.handleIno = null
  hook.lstatDev = null
}

/** An `ino` or `dev` as `stat` gives it: a bigint when asked, else a number, which may round it. */
const asked = (value: bigint, options?: { bigint?: boolean }) =>
  options?.bigint === true ? value : Number(value)

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<FsPromises>()
  return {
    ...actual,
    open: async (...args: Parameters<FsPromises['open']>) => {
      const beforeOpen = hooks.beforeOpen
      hooks.beforeOpen = null
      await beforeOpen?.()
      const handle = await actual.open(...args)
      hooks.lastHandle = handle
      const ino = hooks.handleIno
      if (ino !== null) {
        const stat = handle.stat.bind(handle) as (options?: object) => Promise<object>
        const patched = async (options?: { bigint?: boolean }) =>
          Object.assign(await stat(options), { ino: asked(ino, options) })
        handle.stat = patched as typeof handle.stat
      }
      return handle
    },
    realpath: async (...args: Parameters<FsPromises['realpath']>) => {
      const around = hooks.aroundNextRealpath
      hooks.aroundNextRealpath = null
      await around?.before()
      const resolved = await actual.realpath(...args)
      await around?.after()
      return resolved
    },
    lstat: async (path: string, options?: { bigint?: boolean }) => {
      const stats = await actual.lstat(path, options)
      if (hooks.lstatIno === null && hooks.lstatDev === null) return stats
      return {
        ...stats,
        ino: hooks.lstatIno === null ? stats.ino : asked(hooks.lstatIno, options),
        dev: hooks.lstatDev === null ? stats.dev : asked(hooks.lstatDev, options),
      }
    },
  }
})
