/**
 * Tests for the resolver.
 *
 * These bind real sockets on the declared ports of a throwaway registry rather
 * than mocking the probe. The bug being prevented — a resolver that says a
 * port is free and then the server dies on EADDRINUSE — only exists at the
 * boundary between "we asked the OS" and "we told the caller", so a mocked
 * probe would test the wrong half.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'

import { spawnRunner } from '@osdlc/command-seam'

import { parseRegistry } from '../src/registry.ts'
import { isFree, leaseDir, resolveDevPort, resolveDevPorts } from '../src/resolve.ts'

// A band well outside every real one, so a stray listener from the repo's own
// services cannot make these pass or fail by accident.
const SAMPLE = `
bands:
  testing:
    range: [29400, 29410]
    owner: packages/ts/dev-ports

ports:
  alpha:
    port: 29400
    band: testing
    project: packages/ts/dev-ports
  beta:
    port: 29402
    band: testing
    project: packages/ts/dev-ports
`

const registry = parseRegistry(SAMPLE)
const open: Server[] = []

function occupy(port: number, host = '127.0.0.1'): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(port, host, () => {
      open.push(s)
      resolve()
    })
  })
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => new Promise((r) => s.close(r))))
})

describe('isFree', () => {
  test('true for an unused port, false once something listens', async () => {
    expect(await isFree(29409)).toBe(true)
    await occupy(29409)
    expect(await isFree(29409)).toBe(false)
  })

  // A dev server bound to `localhost` sits on ::1, and one run with --host on
  // a wildcard. A probe of 127.0.0.1 alone binds beside either on macOS.
  test.each(['::1', '0.0.0.0', '::'])('false while something listens on %s', async (host) => {
    try {
      await occupy(29408, host)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT') return // no IPv6 here
      throw err
    }
    expect(await isFree(29408)).toBe(false)
  })
})

describe('resolveDevPort', () => {
  test('returns the declared port when it is free', async () => {
    const r = await resolveDevPort('alpha', { registry })
    try {
      expect(r.port).toBe(29400)
      expect(r.fellForward).toBe(false)
    } finally {
      r.release()
    }
  })

  test('falls forward when the declared port is taken', async () => {
    // The second worktree case, which a static table alone cannot answer.
    await occupy(29400)
    const r = await resolveDevPort('alpha', { registry })
    try {
      expect(r.port).not.toBe(29400)
      expect(r.declared).toBe(29400)
      expect(r.fellForward).toBe(true)
      expect(r.port).toBeGreaterThanOrEqual(29400)
      expect(r.port).toBeLessThanOrEqual(29410)
    } finally {
      r.release()
    }
  })

  test('fall-forward never lands on another project’s declared port', async () => {
    await occupy(29400)
    const r = await resolveDevPort('alpha', { registry })
    try {
      expect(r.port).not.toBe(29402) // beta's
    } finally {
      r.release()
    }
  })

  test('two concurrent resolutions of the same name get different ports', async () => {
    // The race the old check-then-act resolver lost: both callers saw silence
    // and both returned the same block.
    const [a, b] = await Promise.all([
      resolveDevPort('alpha', { registry }),
      resolveDevPort('alpha', { registry }),
    ])
    try {
      expect(a.port).not.toBe(b.port)
    } finally {
      a.release()
      b.release()
    }
  })

  test('a released port is offered again', async () => {
    const first = await resolveDevPort('alpha', { registry })
    expect(first.port).toBe(29400)
    first.release()

    const second = await resolveDevPort('alpha', { registry })
    try {
      expect(second.port).toBe(29400)
    } finally {
      second.release()
    }
  })

  test('release is idempotent', async () => {
    const r = await resolveDevPort('alpha', { registry })
    r.release()
    expect(() => r.release()).not.toThrow()
  })

  test('DEV_PORT_<NAME> pins the port only for a caller that opts in', async () => {
    // The command opts in. A library caller that needs a probed port does not,
    // and a pin left in a shell must not skip that probe.
    process.env['DEV_PORT_ALPHA'] = '29555'
    try {
      const plain = await resolveDevPort('alpha', { registry })
      plain.release()
      expect(plain.port).toBe(29400)
      const r = await resolveDevPort('alpha', { registry, honourOverrides: true })
      r.release()
      expect(r.port).toBe(29555)
      expect(r.fellForward).toBe(false)
      const block = await resolveDevPorts(['alpha', 'beta'], { registry, honourOverrides: true })
      try {
        expect(block['alpha']!.port).toBe(29555)
        expect(block['beta']!.port).toBe(29402)
      } finally {
        for (const b of Object.values(block)) b.release()
      }
    } finally {
      delete process.env['DEV_PORT_ALPHA']
    }
  })

  test('declaredOnly skips the lease entirely', async () => {
    await occupy(29400)
    const r = await resolveDevPort('alpha', { registry, declaredOnly: true })
    expect(r.port).toBe(29400)
    expect(r.fellForward).toBe(false)
  })

  test('an exhausted band is an error, not a silent wrap into someone else', async () => {
    const tiny = parseRegistry(`
bands:
  testing:
    range: [29411, 29411]
    owner: packages/ts/dev-ports

ports:
  solo:
    port: 29411
    band: testing
    project: packages/ts/dev-ports
`)
    await occupy(29411)
    await expect(resolveDevPort('solo', { registry: tiny })).rejects.toThrow(/no free port/)
  })
})

/** The pid of a process that has already exited. */
function deadPid(): number {
  const r = spawnRunner(process.execPath).run(['-e', 'process.stdout.write(String(process.pid))'], {
    cwd: process.cwd(),
    timeoutMs: 10_000,
  })
  return Number(r.stdout)
}

/** Write a lease for `port` by hand, as a crashed owner would leave it. */
function writeLease(port: number, lease: Record<string, unknown>): string {
  mkdirSync(leaseDir(), { recursive: true })
  const path = join(leaseDir(), `${port}.lease`)
  writeFileSync(path, JSON.stringify({ name: 'alpha', cwd: '/', at: '', ...lease }), { flag: 'wx' })
  return path
}

describe('lease reclaim', () => {
  test('reclaims a lease whose owner and every holder are dead', async () => {
    const path = writeLease(29400, { pid: deadPid(), holders: [deadPid(), deadPid()] })
    const r = await resolveDevPort('alpha', { registry })
    try {
      expect(r.port).toBe(29400)
      expect((JSON.parse(readFileSync(path, 'utf8')) as { pid: number }).pid).toBe(process.pid)
    } finally {
      r.release()
    }
  })

  test('keeps a lease while one holder is alive, even with a dead owner', async () => {
    const path = writeLease(29400, { pid: deadPid(), holders: [deadPid(), process.pid] })
    const r = await resolveDevPort('alpha', { registry })
    try {
      expect(r.port).not.toBe(29400)
    } finally {
      r.release()
      rmSync(path, { force: true })
    }
  })

  test('reclaims an old lease with no holders field and a dead owner', async () => {
    writeLease(29400, { pid: deadPid() })
    const r = await resolveDevPort('alpha', { registry })
    try {
      expect(r.port).toBe(29400)
    } finally {
      r.release()
    }
  })
})

describe('resolveDevPorts', () => {
  test('resolves a block', async () => {
    const got = await resolveDevPorts(['alpha', 'beta'], { registry })
    try {
      expect(got['alpha']!.port).toBe(29400)
      expect(got['beta']!.port).toBe(29402)
    } finally {
      for (const r of Object.values(got)) r.release()
    }
  })

  test('a second block avoids ports the first only LEASED, never bound', async () => {
    // The property a probe cannot provide, and the one a naive demo misses: an
    // app holds its mcp and http ports from the moment it resolves them, but
    // may not bind them for seconds, or at all this run. A resolver that only
    // asked "is anything listening?" would hand both to the second instance,
    // which then dies when the first finally binds.
    const first = await resolveDevPorts(['alpha', 'beta'], { registry })
    try {
      const second = await resolveDevPorts(['alpha', 'beta'], { registry })
      try {
        const firstPorts = Object.values(first).map((r) => r.port)
        const secondPorts = Object.values(second).map((r) => r.port)
        expect(secondPorts.some((p) => firstPorts.includes(p))).toBe(false)
      } finally {
        for (const r of Object.values(second)) r.release()
      }
    } finally {
      for (const r of Object.values(first)) r.release()
    }
  })

  test('releases everything it took when one name fails', async () => {
    // A half-held block would leak a lease from a process that then exits.
    const got = await resolveDevPorts(['alpha'], { registry })
    got['alpha']!.release()

    await expect(resolveDevPorts(['alpha', 'missing'], { registry })).rejects.toThrow()

    // alpha must be free again, not stranded by the failed call.
    const after = await resolveDevPort('alpha', { registry })
    try {
      expect(after.port).toBe(29400)
    } finally {
      after.release()
    }
  })
})
