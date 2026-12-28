/**
 * A lease keeps its fields with a token added, a pre-token lease is judged by
 * its pids, a malformed one is left alone, and only the process that took a
 * lease can release it or add a holder. Reclaiming dead leases end to end is
 * in resolve.test.ts; the takeover race itself is `@osdlc/file-lock`'s and is
 * tested there.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { processIdentity } from '@osdlc/file-lock'
import { afterEach, beforeEach, expect, test } from 'vitest'

import { addLeaseHolder, dropLease, leaseDir, takeLease } from '../src/resolve.ts'

const PORT = 29450
// Above every platform's pid_max, so it can never name a live process.
const DEAD_PID = 2147483646

function clean(): void {
  mkdirSync(leaseDir(), { recursive: true })
  for (const f of readdirSync(leaseDir())) {
    if (f.startsWith(`${PORT}.`)) rmSync(join(leaseDir(), f), { force: true })
  }
}

beforeEach(clean)
afterEach(clean)

const path = (): string => join(leaseDir(), `${PORT}.lease`)
const lease = (): Record<string, unknown> => JSON.parse(readFileSync(path(), 'utf8'))
const ourFiles = (): string[] => readdirSync(leaseDir()).filter((f) => f.startsWith(`${PORT}.`))

function writeLease(fields: Record<string, unknown>): void {
  writeFileSync(
    path(),
    JSON.stringify({ name: 'x', cwd: '/', at: new Date(0).toISOString(), ...fields }),
  )
}

function taken(): string {
  const token = takeLease(PORT, 'a')
  if (token === null) throw new Error('expected a free port')
  return token
}

test('a lease keeps its fields, with a token added', () => {
  const token = taken()
  expect(lease()).toEqual({
    pid: process.pid,
    startedAt: processIdentity(process.pid),
    name: 'a',
    cwd: process.cwd(),
    at: expect.any(String),
    token,
  })
  expect(ourFiles()).toEqual([`${PORT}.lease`])
})

test('a lease written before tokens existed is still judged by its pids', () => {
  writeLease({ pid: process.ppid, holders: [] })
  expect(takeLease(PORT, 'a')).toBeNull()
  writeLease({ pid: DEAD_PID, holders: [DEAD_PID - 1] })
  expect(takeLease(PORT, 'a')).not.toBeNull()
})

test('a live process that only reuses the pid does not hold the lease', () => {
  writeLease({ pid: process.ppid, startedAt: 'start:1000' })
  expect(takeLease(PORT, 'a')).not.toBeNull()
})

test('a malformed lease is left alone', () => {
  writeFileSync(path(), 'not json')
  expect(takeLease(PORT, 'a')).toBeNull()
  expect(readFileSync(path(), 'utf8')).toBe('not json')
})

test('a directory where the lease should be skips this port instead of failing the resolve', () => {
  // For example one left by an older mkdir-based lock.
  mkdirSync(path())
  expect(takeLease(PORT, 'a')).toBeNull()
  expect(ourFiles()).toEqual([`${PORT}.lease`])
  rmSync(path(), { recursive: true })
})

test('addHolder records a pid only with the lease token', () => {
  const token = taken()
  addLeaseHolder(PORT, 'not-ours', 4242)
  expect(lease().holders).toBeUndefined()
  addLeaseHolder(PORT, token, 4242)
  expect(lease()).toMatchObject({ pid: process.pid, holders: [{ pid: 4242 }], token })
})

test('release removes the lease only with its token', () => {
  const token = taken()
  dropLease(PORT, 'not-ours')
  expect(ourFiles()).toEqual([`${PORT}.lease`])
  dropLease(PORT, token)
  expect(ourFiles()).toEqual([])
  dropLease(PORT, token) // safe to call twice
})
