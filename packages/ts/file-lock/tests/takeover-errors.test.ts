/**
 * A stale lock or a dead reaper's marker that cannot be removed: in a sticky
 * directory such as `/tmp`, only its owner may delete it. Trying again cannot
 * help, so the claim throws the error rather than answering `holder: null`,
 * which means "try again shortly". The delete is made to fail, because a test
 * cannot create another user's file.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { claimLock, withLock } from '../src/index.ts'

import { age, always, markerFor, POSIX } from './helpers.ts'

const failing = vi.hoisted(() => ({
  open: new Map<string, string>(),
  remove: new Map<string, string>(),
}))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const failIf = (codes: Map<string, string>, path: unknown): void => {
    const code = codes.get(String(path))
    if (code !== undefined) throw Object.assign(new Error(`${code}: injected`), { code })
  }
  const openSync = ((...args: Parameters<typeof real.openSync>) => {
    failIf(failing.open, args[0])
    return real.openSync(...args)
  }) as typeof real.openSync
  const unlinkSync = ((path: string) => {
    if (failing.remove.get(String(path)) === 'ENOENT') {
      // Another process deletes the file first, so this delete finds nothing.
      failing.remove.delete(String(path))
      real.unlinkSync(path)
    }
    failIf(failing.remove, path)
    real.unlinkSync(path)
  }) as typeof real.unlinkSync
  const rmSyncFailing = ((path: string, options: Parameters<typeof real.rmSync>[1]) => {
    failIf(failing.remove, path)
    real.rmSync(path, options)
  }) as typeof real.rmSync
  const fs = { ...real, openSync, unlinkSync, rmSync: rmSyncFailing }
  return { ...fs, default: fs }
})

const RAW = JSON.stringify({ token: 'dead' })

let dir: string
let lock: string
let marker: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'file-lock-takeover-errors-'))
  lock = join(dir, 'x.lock')
  marker = markerFor(lock, RAW)
  writeFileSync(lock, RAW)
  age(lock)
})
afterEach(() => {
  failing.open.clear()
  failing.remove.clear()
  rmSync(dir, { recursive: true, force: true })
})

test.skipIf(!POSIX)(
  'a stale lock that may not be deleted: the claim throws, and leaves only the lock',
  () => {
    failing.remove.set(lock, 'EPERM')
    expect(() => claimLock(lock, {}, always)).toThrow('EPERM')
    expect(readdirSync(dir)).toEqual(['x.lock'])
    expect(readFileSync(lock, 'utf-8')).toBe(RAW)
  },
)

test.skipIf(!POSIX)('withLock throws it at once instead of waiting out the timeout', () => {
  failing.remove.set(lock, 'EPERM')
  const started = Date.now()
  expect(() => withLock(lock, () => 'ran', { staleMs: 1000, timeoutMs: 30_000 })).toThrow('EPERM')
  expect(Date.now() - started).toBeLessThan(5_000)
})

test.skipIf(!POSIX)("a dead reaper's marker that may not be deleted: the claim throws", () => {
  writeFileSync(marker, '')
  age(marker)
  failing.remove.set(marker, 'EPERM')
  expect(() => claimLock(lock, {}, always)).toThrow('EPERM')
  expect(existsSync(lock)).toBe(true)
})

test('a marker that cannot be created: the claim throws', () => {
  failing.open.set(marker, 'ENOSPC')
  expect(() => claimLock(lock, {}, always)).toThrow('ENOSPC')
  expect(readdirSync(dir)).toEqual(['x.lock'])
})

test('a stale lock that vanishes just before it is deleted is no error: the claim wins', () => {
  failing.remove.set(lock, 'ENOENT')
  expect(claimLock(lock, {}, always).ok).toBe(true)
  expect(readdirSync(dir)).toEqual(['x.lock'])
})

test('a dead marker that vanishes just before it is deleted is no error: the claim wins', () => {
  writeFileSync(marker, '')
  age(marker)
  failing.remove.set(marker, 'ENOENT')
  expect(claimLock(lock, {}, always).ok).toBe(true)
  expect(readdirSync(dir)).toEqual(['x.lock'])
})

describe.each(['EPERM', 'EBUSY'])(
  'on Windows, %s means a file in use: try again shortly',
  (code) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    })
    afterEach(() => {
      Object.defineProperty(process, 'platform', platform)
    })

    test('deleting the stale lock', () => {
      failing.remove.set(lock, code)
      expect(claimLock(lock, {}, always)).toEqual({ ok: false, holder: null })
    })

    test('creating the marker', () => {
      failing.open.set(marker, code)
      expect(claimLock(lock, {}, always)).toEqual({ ok: false, holder: null })
    })

    test("deleting a dead reaper's marker", () => {
      writeFileSync(marker, '')
      age(marker)
      failing.remove.set(marker, code)
      expect(claimLock(lock, {}, always)).toEqual({ ok: false, holder: null })
    })
  },
)
