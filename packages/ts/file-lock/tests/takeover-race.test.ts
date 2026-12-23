/**
 * Takeover races forced in one process. Two reapers can read the same stale
 * lock; here the first reaper's read runs a second claim to completion before
 * the first continues.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { claimLock, holderGone, releaseLock, untouchedFor, withLock } from '../src/index.ts'

import { age, DEAD_PID } from './helpers.ts'

const hooks = vi.hoisted(() => ({
  afterRead: undefined as ((path: string) => void) | undefined,
  writes: [] as string[],
}))

// Every read of a lock goes through readLock, and every claim or update file
// through createLockFile, so hooking the two sees what the package does on disk.
vi.mock('../src/lock-file.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lock-file.ts')>()
  return {
    ...real,
    readLock: (path: string) => {
      const out = real.readLock(path)
      hooks.afterRead?.(path)
      return out
    },
    createLockFile: (path: string, data: string, mode?: number) => {
      hooks.writes.push(path)
      real.createLockFile(path, data, mode)
    },
  }
})

let dir: string
let lock: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'file-lock-race-'))
  lock = join(dir, 'x.lock')
})
afterEach(() => {
  hooks.afterRead = undefined
  hooks.writes.length = 0
  rmSync(dir, { recursive: true, force: true })
})

/** Run `inner` once, the first time the lock is read. */
function onFirstRead(inner: () => void): void {
  hooks.afterRead = (p) => {
    if (p !== lock) return
    hooks.afterRead = undefined
    inner()
  }
}

test('two reapers of one dead-holder lock cannot both win', () => {
  writeFileSync(lock, JSON.stringify({ pid: DEAD_PID, token: 'dead' }))
  const isStale = holderGone<{ pid?: number }>((c) => [c.pid])

  let inner: boolean | undefined
  onFirstRead(() => {
    inner = claimLock(lock, { pid: process.pid }, { isStale }).ok
  })
  const outer = claimLock(lock, { pid: process.pid }, { isStale }).ok

  expect(inner).toBeDefined()
  expect([outer, inner].filter(Boolean)).toHaveLength(1)
  expect(readdirSync(dir)).toEqual(['x.lock'])
})

test('a reaper overtaken while judging a stale lock leaves the fresh lock alone', () => {
  writeFileSync(lock, JSON.stringify({ token: 'dead' }))
  const isStale = (h: { content: { token?: string } | null }): boolean =>
    h.content?.token === 'dead'

  let fresh: string | undefined
  onFirstRead(() => {
    const r = claimLock(lock, {}, { isStale })
    if (r.ok) fresh = r.token
  })
  const outer = claimLock(lock, {}, { isStale })

  expect(fresh).toBeDefined()
  expect(outer.ok).toBe(false)
  if (!outer.ok) expect(outer.holder?.content?.token).toBe(fresh)
})

test('withLock: a waiter overtaken while taking over a stale lock waits for the new holder', () => {
  writeFileSync(lock, JSON.stringify({ pid: DEAD_PID }))
  age(lock)

  let overtaker: boolean | undefined
  onFirstRead(() => {
    overtaker = claimLock(lock, {}, { isStale: untouchedFor(1000) }).ok
  })
  expect(() => withLock(lock, () => 'ran', { staleMs: 1000, timeoutMs: 0 })).toThrow('timed out')
  expect(overtaker).toBe(true)
})

test('a lock touched after it was judged stale is not removed', () => {
  writeFileSync(lock, JSON.stringify({ token: 'slow' }))
  age(lock)

  // The holder's heartbeat lands between the judgement and the takeover.
  let reads = 0
  hooks.afterRead = (p) => {
    if (p !== lock) return
    reads += 1
    if (reads === 1) {
      const now = new Date()
      utimesSync(lock, now, now)
    }
  }
  const claim = claimLock(lock, {}, { isStale: untouchedFor(1000) })
  hooks.afterRead = undefined

  // Its next read sees a fresh lock, so the holder keeps it.
  expect(claim.ok).toBe(false)
  if (!claim.ok) expect(claim.holder?.content?.token).toBe('slow')
})

test('withLock writes its claim file once however long it waits', () => {
  writeFileSync(lock, JSON.stringify({ pid: process.pid, token: 'live' }))
  hooks.writes.length = 0
  expect(() => withLock(lock, () => 0, { timeoutMs: 60, retryMs: 1 })).toThrow('timed out')
  expect(hooks.writes.filter((p) => p.startsWith(`${lock}.new-`))).toHaveLength(1)
  expect(readdirSync(dir)).toEqual(['x.lock'])
})

test('a lock taken over between the token check and the rename is put back', () => {
  const first = claimLock(lock, {}, { isStale: () => false })
  if (!first.ok) throw new Error('expected a free lock')

  // releaseLock's first read sees our token; before its rename, a taker replaces the lock.
  let taker: string | undefined
  onFirstRead(() => {
    rmSync(lock)
    const r = claimLock(lock, {}, { isStale: () => true })
    if (r.ok) taker = r.token
  })
  expect(releaseLock(lock, first.token)).toBe(false)

  expect(taker).toBeDefined()
  expect(JSON.parse(readFileSync(lock, 'utf-8')).token).toBe(taker)
  expect(readdirSync(dir)).toEqual(['x.lock'])
})

test('a new claim that lands while a taken-over lock is aside is kept, and nothing is left beside it', () => {
  const first = claimLock(lock, {}, { isStale: () => false })
  if (!first.ok) throw new Error('expected a free lock')

  let newest: string | undefined
  hooks.afterRead = (p) => {
    if (p === lock) {
      // A taker replaces the lock before the rename.
      rmSync(lock)
      writeFileSync(lock, JSON.stringify({ token: 'taker' }))
      return
    }
    // The taker's lock is aside and the path is free: another claim lands.
    hooks.afterRead = undefined
    const r = claimLock(lock, {}, { isStale: () => false })
    if (r.ok) newest = r.token
  }
  expect(releaseLock(lock, first.token)).toBe(false)

  expect(newest).toBeDefined()
  expect(JSON.parse(readFileSync(lock, 'utf-8')).token).toBe(newest)
  expect(readdirSync(dir)).toEqual(['x.lock'])
})

test("a taker's lock that cannot be read once renamed aside is put back, and the error thrown", () => {
  const first = claimLock(lock, {}, { isStale: () => false })
  if (!first.ok) throw new Error('expected a free lock')

  // The taker is another user, whose lock this process may not read.
  const theirs = JSON.stringify({ token: 'theirs' })
  hooks.afterRead = (p) => {
    if (p === lock) {
      rmSync(lock)
      writeFileSync(lock, theirs)
    } else {
      throw Object.assign(new Error('EACCES: injected'), { code: 'EACCES' })
    }
  }
  expect(() => releaseLock(lock, first.token)).toThrow('EACCES')
  hooks.afterRead = undefined

  expect(readFileSync(lock, 'utf-8')).toBe(theirs)
  expect(readdirSync(dir)).toEqual(['x.lock'])
})

test('something that cannot be hard-linked back is renamed back', () => {
  const first = claimLock(lock, {}, { isStale: () => false })
  if (!first.ok) throw new Error('expected a free lock')

  // A directory cannot be hard-linked. Nor can another user's lock, on a Linux
  // with fs.protected_hardlinks set, unless this process may write it.
  onFirstRead(() => {
    rmSync(lock)
    mkdirSync(lock)
  })
  expect(releaseLock(lock, first.token)).toBe(false)

  expect(statSync(lock).isDirectory()).toBe(true)
  expect(readdirSync(dir)).toEqual(['x.lock'])
})
