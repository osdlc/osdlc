import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.doUnmock('@xterm/addon-fit')
  vi.resetModules()
})

it('a failed xterm load is not cached: the next call tries again', async () => {
  vi.resetModules()
  vi.doMock('@xterm/addon-fit', () => {
    throw new Error('import failed')
  })
  const { loadXtermDeps } = await import('../src/core/view.ts')
  await expect(loadXtermDeps()).rejects.toThrow()

  vi.doUnmock('@xterm/addon-fit')
  const deps = await loadXtermDeps()
  expect(typeof deps.FitAddon).toBe('function')
})
