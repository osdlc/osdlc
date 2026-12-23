import { describe, expect, test } from 'vitest'
import { PickerUnavailableError, pickDirectoryWithDeps } from '../app/composables/usePicker'
import type { PickDirectoryOptions, PickerDeps } from '../app/composables/usePicker'

function makeDeps(
  overrides: Partial<PickerDeps> = {},
): PickerDeps & { calls: PickDirectoryOptions[] } {
  const calls: PickDirectoryOptions[] = []
  return {
    calls,
    isTauri: true,
    openDirectoryDialog: async (opts) => {
      calls.push(opts)
      return '/home/someone/notes'
    },
    ...overrides,
  }
}

describe('pickDirectoryWithDeps', () => {
  test('resolves to the chosen absolute path', async () => {
    const deps = makeDeps()
    expect(await pickDirectoryWithDeps({}, deps)).toBe('/home/someone/notes')
  })

  test('passes title and defaultPath through to the host', async () => {
    const deps = makeDeps()
    await pickDirectoryWithDeps({ title: 'Pick a collection', defaultPath: '/tmp' }, deps)
    expect(deps.calls).toEqual([{ title: 'Pick a collection', defaultPath: '/tmp' }])
  })

  // The distinction the whole API rests on: a cancel is an ordinary outcome
  // the caller handles by doing nothing, and must not be confused with the
  // host being unable to pick at all.
  test('a cancelled dialog resolves to null rather than throwing', async () => {
    const deps = makeDeps({ openDirectoryDialog: async () => null })
    expect(await pickDirectoryWithDeps({}, deps)).toBeNull()
  })

  test('a host without a picker throws instead of resolving null', async () => {
    const deps = makeDeps({ isTauri: false })
    await expect(pickDirectoryWithDeps({}, deps)).rejects.toThrow(PickerUnavailableError)
  })

  test('a host without a picker is never asked to open one', async () => {
    const deps = makeDeps({ isTauri: false })
    await pickDirectoryWithDeps({}, deps).catch(() => {})
    expect(deps.calls).toEqual([])
  })
})
