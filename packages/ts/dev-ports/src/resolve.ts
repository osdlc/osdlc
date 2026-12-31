/**
 * Turning a declared port into one this process may actually bind: the
 * declared port when it is free, otherwise the next free one in `candidatesFor`.
 *
 * A candidate must first win an exclusive lease file (`claimLock` from
 * `@osdlc/file-lock`), then pass a probe that nothing is listening. Why both,
 * in that order, and when a lease is reclaimed: ../README.md, "Leases".
 */
import { mkdirSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  claimLock,
  type Holder,
  holderGone,
  NotALockError,
  processIdentity,
  releaseLock,
  updateLock,
} from '@osdlc/file-lock'
import { envVars, TieredDirs } from '@osdlc/tiered-dirs'

import { candidatesFor, loadRegistry, portFor, type Registry } from './registry.ts'

/**
 * A port to bind, and its lease.
 *
 * @experimental
 */
export type Resolution = {
  /** The registry name asked for. */
  name: string
  /** The port to bind. */
  port: number
  /** What the registry declares — differs from `port` on fall-forward or a `DEV_PORT_<NAME>` pin. */
  declared: number
  /** True when the declared port was taken and this is a substitute. */
  fellForward: boolean
  /** Drop the lease. Safe to call twice. */
  release(): void
  /**
   * Record another pid that uses the port, such as a child server. The lease
   * is not reclaimed while any recorded pid is alive.
   */
  addHolder(pid: number): void
}

/**
 * How to resolve a name.
 *
 * @experimental
 */
export type ResolveOptions = {
  /** Where to start looking for dev-ports.yaml. Defaults to cwd. */
  cwd?: string
  /** A registry already in hand, to resolve a block without re-reading. */
  registry?: Registry
  /** How many candidates to try before giving up. */
  maxAttempts?: number
  /**
   * Skip the lease and return the declared port even if it is busy. For
   * printing a port, not for binding one.
   */
  declaredOnly?: boolean
  /**
   * Return a `DEV_PORT_<NAME>` pin as is, with no lease and no probe. For a
   * launcher whose user set the pin; a caller that must probe leaves it off.
   */
  honourOverrides?: boolean
}

/** Leases from older versions may have no `startedAt` or `holders`, and plain pids as holders. */
type Lease = {
  pid: number
  startedAt?: string
  holders?: Holder[]
  name: string
  cwd: string
  at: string
}

/** A process with its start time, so that a later process with the same pid is not taken for it. */
function identify(pid: number): { pid: number; startedAt?: string } {
  const startedAt = processIdentity(pid)
  return startedAt === null ? { pid } : { pid, startedAt }
}

/** The env var that pins `name`'s port: `DEV_PORT_<NAME>`. */
export function overrideKey(name: string): string {
  return `DEV_PORT_${name.toUpperCase().replace(/-/g, '_')}`
}

/**
 * The port pinned by `DEV_PORT_<NAME>` (see `overrideKey`), if set.
 *
 * @throws When the value is not an integer in 1024-65535.
 */
export function portOverride(name: string): number | undefined {
  const key = overrideKey(name)
  const raw = process.env[key]
  if (!raw) return undefined
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`${key}=${raw} is not a valid port`)
  }
  return port
}

/**
 * Where leases live: one directory per user, so every process sees the same
 * set. A port belongs to the whole machine, so the directory must not move with
 * settings that isolate a test run or one process: two processes that lease in
 * different directories both win the port. So the environment is passed in,
 * which turns off `@osdlc/tiered-dirs`'s own test root, without the variables
 * that would move it. The `XDG_*` ones are among them, since a login session
 * has `XDG_RUNTIME_DIR` and a cron job or a container shell does not.
 * Without `HOME`, the user's home directory is looked up.
 *
 * `DEV_PORTS_LEASE_DIR` replaces the directory outright. It is for a test suite
 * that must not take ports from a real dev server; leave it unset otherwise.
 *
 * @experimental
 */
export function leaseDir(): string {
  const override = process.env['DEV_PORTS_LEASE_DIR']
  if (override) return override
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(DEV_PORTS|XDG)_/.test(key)),
  )
  return TieredDirs.fromEnv('osdlc', envVars('DEV_PORTS'), { env: { HOME: homedir(), ...env } })
    .standalone('dev-ports')
    .runtime().path
}

function leasePath(port: number): string {
  return join(leaseDir(), `${port}.lease`)
}

/** How often this process's identity is read before going on without a start time. */
const MAX_IDENTITY_READS = 3

let own: ReturnType<typeof identify> | undefined
let ownReads = 0

/**
 * This process, read once: off Linux it takes a run of `ps`. A read that failed is tried again, up
 * to {@link MAX_IDENTITY_READS} in all, since a resolve asks for each candidate port.
 */
function ownIdentity(): ReturnType<typeof identify> {
  if (own === undefined || (own.startedAt === undefined && ownReads < MAX_IDENTITY_READS)) {
    own = identify(process.pid)
    ownReads += 1
  }
  return own
}

/** The holders a lease records besides its owner. */
function holdersOf(lease: Partial<Lease>): Holder[] {
  return Array.isArray(lease.holders) ? lease.holders : []
}

/** A lease is stale once its owner and every holder pid are gone. */
const leaseGone = holderGone<Partial<Lease>>((lease) => [lease, ...holdersOf(lease)])

/**
 * Take the lease on `port`, reclaiming one whose owner and every holder have
 * died. Returns the lease's token, or null when a live process holds it, the
 * file is malformed, or something other than a lease file (a directory, a
 * symlink) is at its path: this candidate is not ours, so move on rather than
 * guess. Exported for tests only; the package entry does not re-export it.
 */
export function takeLease(port: number, name: string): string | null {
  mkdirSync(leaseDir(), { recursive: true })
  const record: Lease = {
    ...ownIdentity(),
    name,
    cwd: process.cwd(),
    at: new Date().toISOString(),
  }
  let claim
  try {
    claim = claimLock<Partial<Lease>>(leasePath(port), record, { isStale: leaseGone })
  } catch (err) {
    // A directory or symlink where the lease should be makes this one port
    // unusable, not the whole resolve: skip it like a held lease.
    if (err instanceof NotALockError) return null
    throw err
  }
  return claim.ok ? claim.token : null
}

/**
 * Drop our lease. One already reclaimed by another process holds its token, not ours, and is left
 * alone. Exported for tests only.
 */
export function dropLease(port: number, token: string): void {
  try {
    releaseLock(leasePath(port), token)
  } catch {
    // Best effort: a lease that cannot be removed is reclaimed once its pids are gone.
  }
}

/**
 * Add `pid` to our lease's holders, while the lease still holds `token`. Exported for tests only.
 */
export function addLeaseHolder(port: number, token: string, pid: number): void {
  try {
    updateLock<Partial<Lease>>(leasePath(port), token, (held) => ({
      ...held,
      holders: [...holdersOf(held), identify(pid)],
    }))
  } catch {
    // Best effort: the owner pid still protects the lease.
  }
}

/** True when a probe server can bind `host:port`. */
function bindable(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.once('error', () => resolve(false))
    probe.once('listening', () => probe.close(() => resolve(true)))
    probe.listen(port, host)
  })
}

/** True when something accepts a connection on `host:port`. */
function accepting(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host })
    const done = (open: boolean) => {
      socket.destroy()
      resolve(open)
    }
    // Loopback refuses a closed port at once; silence means a full backlog.
    socket.setTimeout(1000, () => done(true))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/**
 * True when nothing is listening on `port`. The bind probe alone misses a
 * listener on ::1 (`localhost`) or a wildcard: IPv4 and IPv6 sockets are
 * separate, and with SO_REUSEADDR macOS lets a 127.0.0.1 bind succeed beside a
 * wildcard. A connect to each loopback address reaches all of those, and,
 * unlike a wildcard bind, never raises the macOS firewall prompt.
 *
 * @experimental
 */
export async function isFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  if (!(await bindable(port, host))) return false
  const open = await Promise.all(['127.0.0.1', '::1'].map((h) => accepting(port, h)))
  return !open.includes(true)
}

/**
 * Resolve one declared name to a bindable port.
 *
 * Returns the declared port when it is free — the common case, and the reason
 * the numbers in the registry are worth memorising at all. With
 * `honourOverrides`, a `DEV_PORT_<NAME>` pin is returned as is.
 *
 * @experimental
 */
export async function resolveDevPort(name: string, opts: ResolveOptions = {}): Promise<Resolution> {
  const reg = opts.registry ?? loadRegistry(opts.cwd)
  const pinned = opts.honourOverrides ? portOverride(name) : undefined
  if (pinned !== undefined) {
    // No lease: taking one only to drop it would race a peer for a port this
    // caller was never going to use.
    const declared = (Object.hasOwn(reg.ports, name) ? reg.ports[name]?.port : undefined) ?? pinned
    return {
      name,
      port: pinned,
      declared,
      fellForward: false,
      release: () => {},
      addHolder: () => {},
    }
  }
  const declared = portFor(name, reg)

  if (opts.declaredOnly) {
    return {
      name,
      port: declared,
      declared,
      fellForward: false,
      release: () => {},
      addHolder: () => {},
    }
  }

  const candidates = candidatesFor(name, reg).slice(0, opts.maxAttempts ?? 64)
  for (const port of candidates) {
    const token = takeLease(port, name)
    if (token === null) continue
    if (await isFree(port)) {
      return {
        name,
        port,
        declared,
        fellForward: port !== declared,
        release: () => dropLease(port, token),
        addHolder: (pid) => addLeaseHolder(port, token, pid),
      }
    }
    // Leased but occupied by something outside this system: give the lease
    // back rather than holding a port we cannot use.
    dropLease(port, token)
  }

  throw new Error(
    `no free port for '${name}' — its declared port ${declared} and ` +
      `every free port in band '${reg.ports[name]?.band}' are taken.`,
  )
}

/**
 * Resolve several names together, releasing all of them if any fails.
 *
 * A partial block is worse than none: the Tauri wrapper exports up to four
 * ports to one child, and a failure on the fourth would otherwise leave the
 * first three leased by a process that then exits.
 *
 * @experimental
 */
export async function resolveDevPorts(
  names: string[],
  opts: ResolveOptions = {},
): Promise<Record<string, Resolution>> {
  const reg = opts.registry ?? loadRegistry(opts.cwd)
  const got: Resolution[] = []
  try {
    // Once each: a second lease for one name would have nobody to release it.
    for (const name of new Set(names)) {
      got.push(await resolveDevPort(name, { ...opts, registry: reg }))
    }
  } catch (err) {
    for (const r of got) r.release()
    throw err
  }
  return Object.fromEntries(got.map((r) => [r.name, r]))
}
