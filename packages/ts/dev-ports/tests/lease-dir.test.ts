/**
 * Every process must see the same lease directory, or the O_EXCL lease does
 * nothing: two processes each create their lease in a different directory and
 * both win the port. A test runner and a process with `DEV_PORTS_ROOT` set are the
 * ones `@osdlc/tiered-dirs` would otherwise move.
 */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, test } from 'vitest'

import { leaseDir } from '../src/resolve.ts'

const resolveTs = join(import.meta.dirname, '..', 'src', 'resolve.ts')

/** The environment with no lease-dir setting of any kind. */
function bare(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([k, v]) => v !== undefined && !k.startsWith('DEV_PORTS_') && !k.startsWith('VITEST'),
    ),
  ) as Record<string, string>
}

/** `leaseDir()` as a plain (non-test) process with `env` sees it. */
function childLeaseDir(env: Record<string, string>): string {
  return execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(resolveTs)}); process.stdout.write(m.leaseDir())`,
    ],
    { env: { ...bare(), ...env }, encoding: 'utf8' },
  )
}

/** `leaseDir()` in this test-runner process, without the suite's override. */
function runnerLeaseDir(): string {
  const saved = process.env.DEV_PORTS_LEASE_DIR
  delete process.env.DEV_PORTS_LEASE_DIR
  try {
    return leaseDir()
  } finally {
    if (saved !== undefined) process.env.DEV_PORTS_LEASE_DIR = saved
  }
}

test('a test runner, a plain process and a child with its own root share one lease dir', () => {
  const plain = childLeaseDir({})
  expect(runnerLeaseDir()).toBe(plain)
  expect(childLeaseDir({ DEV_PORTS_ROOT: join(import.meta.dirname, 'scratch-root') })).toBe(plain)
  expect(childLeaseDir({ XDG_RUNTIME_DIR: '/run/user/1', XDG_DATA_HOME: '/data' })).toBe(plain)
  expect(childLeaseDir({ DEV_PORTS_RUNTIME_DIR: join(import.meta.dirname, 'scratch-run') })).toBe(
    plain,
  )
}, 30_000)

test('DEV_PORTS_LEASE_DIR replaces the lease dir', () => {
  const dir = join(import.meta.dirname, 'own-leases')
  expect(childLeaseDir({ DEV_PORTS_LEASE_DIR: dir })).toBe(dir)
}, 30_000)
