/**
 * Which error a caller gets, which mode the temp file is created with, and the
 * order of a write's steps. No test can make a real file system fail a sync, a
 * close or a removal at the right moment, so the steps `failing` names are made
 * to fail: a sync and a close after the real call ran, a rename and a removal
 * in its place.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { atomicWrite, atomicWriteAsync } from '../src/index.ts'

type Step = 'fsync' | 'close' | 'fsync-dir' | 'close-dir' | 'rename' | 'rm'

const state = vi.hoisted(() => ({
  failing: new Set<string>(),
  /** The mode of each temp file's `open`. */
  modes: [] as unknown[],
  /** The steps the write took, in order. */
  steps: [] as string[],
  /** What each descriptor the synchronous write has open is. */
  fds: new Map<number, 'file' | 'dir'>(),
  /** Closes of a descriptor that is not open: by then it can be another file's. */
  strayCloses: 0,
  /** Handles the asynchronous write has open. */
  handles: 0,
  fail(step: string): void {
    if (state.failing.has(step)) throw Object.assign(new Error(step), { step })
  },
}))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  return {
    ...real,
    openSync: (path: string, flags: string, mode?: number) => {
      const fd = real.openSync(path, flags, mode)
      state.fds.set(fd, flags === 'r' ? 'dir' : 'file')
      if (flags !== 'r') state.modes.push(mode)
      return fd
    },
    writeSync: (fd: number, bytes: Uint8Array, offset: number) => {
      state.steps.push('write')
      return real.writeSync(fd, bytes, offset)
    },
    fchmodSync: (fd: number, mode: number) => {
      state.steps.push('chmod')
      real.fchmodSync(fd, mode)
    },
    fsyncSync: (fd: number) => {
      real.fsyncSync(fd)
      const step = state.fds.get(fd) === 'dir' ? 'fsync-dir' : 'fsync'
      state.steps.push(step)
      state.fail(step)
    },
    closeSync: (fd: number) => {
      const kind = state.fds.get(fd)
      if (kind === undefined) {
        state.strayCloses++
        return
      }
      state.fds.delete(fd)
      real.closeSync(fd)
      const step = kind === 'dir' ? 'close-dir' : 'close'
      state.steps.push(step)
      state.fail(step)
    },
    renameSync: (from: string, to: string) => {
      state.steps.push('rename')
      state.fail('rename')
      real.renameSync(from, to)
    },
    rmSync: (path: string, opts: object) => {
      state.fail('rm')
      real.rmSync(path, opts)
    },
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    open: async (path: string, flags: string, mode?: number) => {
      const fh = await real.open(path, flags, mode)
      const dir = flags === 'r'
      state.handles++
      if (!dir) state.modes.push(mode)
      const writeFile = fh.writeFile.bind(fh)
      const chmod = fh.chmod.bind(fh)
      const sync = fh.sync.bind(fh)
      const close = fh.close.bind(fh)
      let closed = false
      fh.writeFile = async (data) => {
        await writeFile(data)
        state.steps.push('write')
      }
      fh.chmod = async (to) => {
        await chmod(to)
        state.steps.push('chmod')
      }
      fh.sync = async () => {
        await sync()
        const step = dir ? 'fsync-dir' : 'fsync'
        state.steps.push(step)
        state.fail(step)
      }
      // As in Node, a second close of a closed handle does nothing.
      fh.close = async () => {
        if (closed) return
        closed = true
        await close()
        state.handles--
        const step = dir ? 'close-dir' : 'close'
        state.steps.push(step)
        state.fail(step)
      }
      return fh
    },
    rename: async (from: string, to: string) => {
      state.steps.push('rename')
      state.fail('rename')
      await real.rename(from, to)
    },
    rm: async (path: string, opts: object) => {
      state.fail('rm')
      await real.rm(path, opts)
    },
  }
})

let target: string
let root: string
beforeEach(() => {
  state.modes = []
  state.steps = []
  state.fds.clear()
  state.strayCloses = 0
  state.handles = 0
  root = fs.mkdtempSync(join(tmpdir(), 'etag-write-cleanup-'))
  target = join(root, 'x.md')
  fs.writeFileSync(target, 'old')
})
afterEach(() => {
  state.failing.clear()
  fs.rmSync(root, { recursive: true, force: true })
})

/** Everything opened was closed, once. */
function expectAllClosed(): void {
  expect([...state.fds]).toEqual([])
  expect(state.strayCloses).toBe(0)
  expect(state.handles).toBe(0)
}

describe.each([
  ['atomicWrite', async (mode?: number) => atomicWrite(target, 'new', { mode })],
  ['atomicWriteAsync', (mode?: number) => atomicWriteAsync(target, 'new', { mode })],
] as const)('%s', (_name, write) => {
  test.each<[thrown: Step, failing: Step[]]>([
    ['fsync', ['fsync']],
    ['fsync', ['fsync', 'close']],
    ['fsync', ['fsync', 'close', 'rm']],
    ['close', ['close']],
    ['close', ['close', 'rm']],
    ['rename', ['rename']],
    ['rename', ['rename', 'rm']],
  ])('throws the %s error when these fail: %j', async (thrown, failing) => {
    state.failing = new Set(failing)
    await expect(write()).rejects.toMatchObject({ step: thrown })
    expect(fs.readFileSync(target, 'utf8')).toBe('old')
    expectAllClosed()
    // The temp file stays only when its removal fails.
    expect(fs.readdirSync(root)).toHaveLength(failing.includes('rm') ? 2 : 1)
  })

  // The mode after the content, since a write clears setuid; both before the
  // fsync, and that before the rename.
  // Windows cannot open a directory, so the last two steps are not taken there.
  test.skipIf(process.platform === 'win32')(
    'takes its steps in the order that keeps the mode and the content',
    async () => {
      await write(0o600)
      const steps = ['write', 'chmod', 'fsync', 'close', 'rename', 'fsync-dir', 'close-dir']
      expect(state.steps).toEqual(steps)
    },
  )

  test.each<Step>(['fsync-dir', 'close-dir'])('succeeds when %s fails', async (step) => {
    state.failing = new Set([step])
    await write()
    expect(fs.readFileSync(target, 'utf8')).toBe('new')
    expectAllClosed()
  })

  test('creates the temp file without setuid, setgid and sticky', async () => {
    // A system may refuse one of the bits. That fails the write, after the open.
    await write(0o7750).catch(() => {})
    await write(0o600)
    expect(state.modes).toEqual([0o750, 0o600])
  })
})
