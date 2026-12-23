import { describe, expect, test } from 'vitest'
import { openFolderWithDeps, revealPathWithDeps } from '../app/composables/useRevealPath'

describe('revealPathWithDeps', () => {
  test('reveals the path through the host', async () => {
    const revealed: string[] = []
    const ok = await revealPathWithDeps('/tmp/store', {
      isTauri: true,
      reveal: async (path) => {
        revealed.push(path)
      },
    })
    expect(ok).toBe(true)
    expect(revealed).toEqual(['/tmp/store'])
  })

  test('false with no Tauri host or an empty path, and the host is not called', async () => {
    let calls = 0
    const reveal = async () => {
      calls += 1
    }
    expect(await revealPathWithDeps('/tmp/store', { isTauri: false, reveal })).toBe(false)
    expect(await revealPathWithDeps('', { isTauri: true, reveal })).toBe(false)
    expect(calls).toBe(0)
  })

  test('false when the host refuses', async () => {
    const ok = await revealPathWithDeps('/tmp/store', {
      isTauri: true,
      reveal: async () => {
        throw new Error('denied')
      },
    })
    expect(ok).toBe(false)
  })
})

describe('openFolderWithDeps', () => {
  test('opens the folder through the host', async () => {
    const opened: string[] = []
    const ok = await openFolderWithDeps('/tmp/logs', {
      isTauri: true,
      open: async (path) => {
        opened.push(path)
      },
    })
    expect(ok).toBe(true)
    expect(opened).toEqual(['/tmp/logs'])
  })

  test('false with no Tauri host or an empty path, and the host is not called', async () => {
    let calls = 0
    const open = async () => {
      calls += 1
    }
    expect(await openFolderWithDeps('/tmp/logs', { isTauri: false, open })).toBe(false)
    expect(await openFolderWithDeps('', { isTauri: true, open })).toBe(false)
    expect(calls).toBe(0)
  })

  test('false when the host refuses', async () => {
    const ok = await openFolderWithDeps('/tmp/logs', {
      isTauri: true,
      open: async () => {
        throw new Error('denied')
      },
    })
    expect(ok).toBe(false)
  })
})
