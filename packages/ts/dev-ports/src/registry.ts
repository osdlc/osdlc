/**
 * The dev-port registry: parsing `dev-ports.yaml` and answering questions
 * about it.
 *
 * Parsing is pure over a string; only `findRegistryRoot` and `loadRegistry`
 * read the filesystem. Nothing here touches the network or decides whether a
 * port is currently free: that is `resolve.ts`. Keeping the two apart lets a
 * repository's own checks reuse the parser with no socket probe.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { parse } from 'yaml'

/**
 * A run of ports with one owner.
 *
 * @experimental
 */
export type Band = {
  /** Inclusive [low, high]. */
  range: [number, number]
  /** Repo-relative path prefix this band owns. */
  owner: string
  note?: string
}

/**
 * One declared port.
 *
 * @experimental
 */
export type Entry = {
  port: number
  band: string
  project: string
  note?: string
}

/**
 * The table, as parsed.
 *
 * @experimental
 */
export type Registry = {
  bands: Record<string, Band>
  /** Ports the repo does not allocate — a tool or external convention fixes them. */
  reserved: Set<number>
  ports: Record<string, Entry>
}

/**
 * The registry filename, at the repo root.
 *
 * @experimental
 */
export const REGISTRY_FILE = 'dev-ports.yaml'

/**
 * Ports a browser refuses to load and Nuxt's port picker refuses to bind.
 *
 * Chromium's restricted-port list, as get-port-please mirrors it for
 * `nuxt dev`, plus 6000: X11 is on Chromium's and Firefox's lists but not the
 * library's, so `nuxt dev` would bind it and the browser would then refuse the
 * page. The whole list is kept, privileged numbers included, so the set means
 * one thing rather than "the part that happened to matter".
 *
 * Which bands avoid them all: ../README.md, "Choosing bands".
 */
export const UNSAFE_PORTS: ReadonlySet<number> = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6697, 10080,
])

/**
 * Where the OS's ephemeral range begins. Linux hands out 32768-60999 for
 * outgoing connections and macOS 49152-65535; a band above the lower of the
 * two would race the kernel for its own numbers.
 */
export const EPHEMERAL_START = 32768

/**
 * True for a port a browser will not load.
 *
 * @experimental
 */
export function isUnsafePort(port: number): boolean {
  return UNSAFE_PORTS.has(port)
}

type Fields = Record<string, unknown>

/** The entries of one section, each as its fields; a missing or empty section has none. */
function section(doc: Fields, name: string): [string, Fields][] {
  const found = doc[name] ?? {}
  if (!isFields(found)) throw new Error(`${REGISTRY_FILE}: ${name} must be a map of names`)
  return Object.entries(found).map(([key, value]) => [key, isFields(value) ? value : {}])
}

/** The reserved numbers: the keys of a map, or a plain list. */
function reservedIn(doc: Fields): Set<number> {
  const found = doc['reserved'] ?? {}
  if (Array.isArray(found)) return new Set(found.map(port))
  if (!isFields(found)) {
    throw new Error(
      `${REGISTRY_FILE}: reserved must be a list of ports, or a map with ports as keys`,
    )
  }
  return new Set(Object.keys(found).map((key) => (key.trim() ? Number(key) : Number.NaN)))
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const port = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) ? value : Number.NaN
const noted = (fields: Fields): { note?: string } =>
  typeof fields['note'] === 'string' ? { note: fields['note'] } : {}

/**
 * Parse the registry. Sections other than `bands`, `reserved` and `ports` are
 * ignored. A field of the wrong type does not throw here: `registryProblems`
 * reports it. Text that is not YAML, and a section that is not a map, throw.
 *
 * @experimental
 */
export function parseRegistry(yaml: string): Registry {
  const doc: unknown = parse(yaml) ?? {}
  if (!isFields(doc)) throw new Error(`${REGISTRY_FILE}: the file must be a map of sections`)
  const bands = section(doc, 'bands').map(([name, f]): [string, Band] => {
    const given: unknown[] = Array.isArray(f['range']) ? f['range'] : [0, 0]
    const range = given.length === 2 ? given : []
    return [name, { range: [port(range[0]), port(range[1])], owner: text(f['owner']), ...noted(f) }]
  })
  const ports = section(doc, 'ports').map(([name, f]): [string, Entry] => [
    name,
    { port: port(f['port']), band: text(f['band']), project: text(f['project']), ...noted(f) },
  ])
  return {
    bands: Object.fromEntries(bands),
    reserved: reservedIn(doc),
    ports: Object.fromEntries(ports),
  }
}

/**
 * Walk up from `start` to the directory holding the registry.
 *
 * Walking up rather than resolving a fixed relative path: callers start from
 * different directories, and each worktree is its own root.
 *
 * @experimental
 */
export function findRegistryRoot(start: string): string {
  let dir = start
  for (;;) {
    try {
      readFileSync(join(dir, REGISTRY_FILE), 'utf8')
      return dir
    } catch {
      const up = dirname(dir)
      if (up === dir) throw new Error(`${REGISTRY_FILE} not found above ${start}`)
      dir = up
    }
  }
}

/**
 * Load the registry by walking up from `start`.
 *
 * @experimental
 */
export function loadRegistry(start: string = process.cwd()): Registry {
  const root = findRegistryRoot(start)
  return parseRegistry(readFileSync(join(root, REGISTRY_FILE), 'utf8'))
}

/**
 * The band owning a repo-relative path — longest owner prefix wins.
 *
 * @experimental
 */
export function bandOwning(rel: string, bands: Record<string, Band>): string | undefined {
  let best: string | undefined
  let bestLen = -1
  for (const [name, band] of Object.entries(bands)) {
    if (rel.startsWith(band.owner) && band.owner.length > bestLen) {
      best = name
      bestLen = band.owner.length
    }
  }
  return best
}

/**
 * Index port number → the name that declares it.
 *
 * @experimental
 */
export function declaredPorts(reg: Registry): Map<number, string> {
  const byPort = new Map<number, string>()
  for (const [name, entry] of Object.entries(reg.ports)) {
    if (!byPort.has(entry.port)) byPort.set(entry.port, name)
  }
  return byPort
}

/**
 * Every problem with the registry itself, as human-readable lines.
 *
 * @experimental
 */
export function registryProblems(reg: Registry): string[] {
  const problems: string[] = []
  const seen = new Map<number, string>()

  // `parseRegistry` leaves a band with no `range` at [0, 0], and a bound that is
  // not a whole number at NaN. Those bands and an inverted one would pass the
  // range checks below, so they are reported here and left out of the sweep.
  const valid: [string, Band][] = []
  for (const [name, band] of Object.entries(reg.bands)) {
    const [lo, hi] = band.range
    if (lo === 0 && hi === 0) {
      problems.push(`${REGISTRY_FILE}: band ${name} has no range`)
    } else if (Number.isNaN(lo) || Number.isNaN(hi)) {
      problems.push(`${REGISTRY_FILE}: band ${name} needs a range of two port numbers`)
    } else if (lo > hi) {
      problems.push(`${REGISTRY_FILE}: band ${name} (${lo}-${hi}) starts above its end`)
    } else {
      valid.push([name, band])
    }
  }

  // In start order, a band overlaps exactly the earlier bands whose end reaches
  // its start. Why bands may not overlap: ../README.md.
  const byStart = valid.sort((a, b) => a[1].range[0] - b[1].range[0])
  let open: [string, Band][] = []
  for (const [name, band] of byStart) {
    const [lo, hi] = band.range
    if (hi >= EPHEMERAL_START) {
      problems.push(
        `${REGISTRY_FILE}: band ${name} (${lo}-${hi}) reaches the ephemeral range at ${EPHEMERAL_START}`,
      )
    }
    for (const unsafe of UNSAFE_PORTS) {
      if (unsafe >= lo && unsafe <= hi) {
        problems.push(
          `${REGISTRY_FILE}: band ${name} (${lo}-${hi}) contains ${unsafe}, which browsers refuse to load`,
        )
      }
    }
    open = open.filter(([, prev]) => prev.range[1] >= lo)
    for (const [prevName, prev] of open) {
      const [prevLo, prevHi] = prev.range
      problems.push(
        `${REGISTRY_FILE}: band ${name} (${lo}-${hi}) overlaps band ${prevName} (${prevLo}-${prevHi})`,
      )
    }
    open.push([name, band])
  }

  for (const number of reg.reserved) {
    if (!Number.isInteger(number) || number < 1 || number > 65535) {
      problems.push(`${REGISTRY_FILE}: something under reserved is not a port number`)
    }
  }

  for (const [name, entry] of Object.entries(reg.ports)) {
    if (Number.isNaN(entry.port)) {
      problems.push(`${REGISTRY_FILE}: '${name}' has no port number`)
      continue
    }
    if (isUnsafePort(entry.port)) {
      problems.push(
        `${REGISTRY_FILE}: '${name}' is ${entry.port}, which browsers refuse to load and nuxt dev will not bind`,
      )
    }
    if (reg.reserved.has(entry.port)) {
      problems.push(`${REGISTRY_FILE}: '${name}' is ${entry.port}, which is reserved`)
    }
    const band = Object.hasOwn(reg.bands, entry.band) ? reg.bands[entry.band] : undefined
    if (!band) {
      problems.push(`${REGISTRY_FILE}: '${name}' names unknown band '${entry.band}'`)
      continue
    }
    const [lo, hi] = band.range
    if (entry.port < lo || entry.port > hi) {
      problems.push(
        `${REGISTRY_FILE}: '${name}' is ${entry.port}, outside band ${entry.band} (${lo}-${hi})`,
      )
    }
    const clash = seen.get(entry.port)
    if (clash) {
      problems.push(`${REGISTRY_FILE}: ${entry.port} declared twice — '${clash}' and '${name}'`)
    } else {
      seen.set(entry.port, name)
    }
  }

  return problems
}

/**
 * The declared port for `name`. Throws when the name is not in the registry.
 *
 * @experimental
 */
export function portFor(name: string, reg: Registry): number {
  const entry = Object.hasOwn(reg.ports, name) ? reg.ports[name] : undefined
  if (!entry) {
    throw new Error(
      `'${name}' is not declared in ${REGISTRY_FILE}. ` +
        `Add it to your band rather than picking a number.`,
    )
  }
  if (Number.isNaN(entry.port)) {
    throw new Error(`'${name}' has no port number in ${REGISTRY_FILE}.`)
  }
  return entry.port
}

/**
 * The ports `name` may fall forward onto: its declared port, then upward
 * through its own band, then wrapping to the band's start, skipping ports other
 * entries declare, `reserved` numbers and `UNSAFE_PORTS`.
 *
 * Why it stays in the band and searches upward first: ../README.md,
 * "Fall-forward".
 *
 * @throws When `name` is not declared or names an unknown band.
 *
 * @experimental
 */
export function candidatesFor(name: string, reg: Registry): number[] {
  const entry = Object.hasOwn(reg.ports, name) ? reg.ports[name] : undefined
  if (!entry) throw new Error(`'${name}' is not declared in ${REGISTRY_FILE}`)
  const band = Object.hasOwn(reg.bands, entry.band) ? reg.bands[entry.band] : undefined
  if (!band) throw new Error(`'${name}' names unknown band '${entry.band}'`)

  const taken = new Set<number>()
  for (const [other, e] of Object.entries(reg.ports)) {
    if (other !== name) taken.add(e.port)
  }
  for (const r of reg.reserved) taken.add(r)
  for (const u of UNSAFE_PORTS) taken.add(u)

  const [lo, hi] = band.range
  const out = [entry.port]
  for (let p = entry.port + 1; p <= hi; p += 1) {
    if (!taken.has(p)) out.push(p)
  }
  for (let p = lo; p < entry.port; p += 1) {
    if (!taken.has(p)) out.push(p)
  }
  return out
}
