/**
 * Whether a newer version of the running tool is published, and how to say
 * so. `defineApp` and `runMain` use it when given an {@link UpdateCheck}.
 *
 * The latest version comes from the npm registry's `latest` dist-tag. A
 * lookup is cached for a day in the tool's cache directory, takes at most a
 * short timeout, and says nothing when it fails. Nothing here writes to
 * stdout except the `--version` line.
 */

import { accessSync, constants, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { envStem, envVars, systemDirs } from '@osdlc/config-layers/dirs'
import { atomicWrite } from '@osdlc/etag-write'

import type { CliContext, CliIo } from './io.ts'

/**
 * How a tool was installed, which picks the command that upgrades it.
 * @experimental
 */
export type InstallKind = 'npm' | 'pnpm' | 'yarn' | 'bun' | 'volta' | 'mise' | 'npx'

/**
 * Say when a newer version of the tool is published on npm. Give it to
 * `defineApp` as `update`, or to `runMain` for a tool not on `defineApp`.
 * Only `package` is needed; the rest is for tests.
 *
 * - `--version`, with stdout on a terminal, adds the latest version when it is
 *   newer: `tool 0.20.5 (0.27.1 available: npm i -g @acme/tool)`.
 * - A run with stderr on a terminal ends with a notice on stderr, at most
 *   once a day, when the tool is a minor version or more behind, with the
 *   upgrade command for how it was installed. When the install is not one it
 *   recognises, such as a project's own dependency, it names no command.
 * - Off under `CI`, with `OSDLC_NO_UPDATE_CHECK` set, and for JSON or JSON
 *   lines output (`--json`, `--jsonl`, `--output` or `--format` `json`,
 *   `jsonl` or `ndjson`).
 * @experimental
 */
export interface UpdateCheck {
  /** The npm package the tool is published as, such as `@osdlc/repo-cleaner`. */
  package: string
  /** How the tool was installed. Default: read from the path of the running script. */
  install?: InstallKind
  /**
   * Returns the latest published version, or null when it is not known.
   * Default: the `latest` dist-tag from the npm registry
   * (`npm_config_registry` when set). Tests pass their own, so they make no
   * network call.
   */
  fetchLatest?: (pkg: string, signal: AbortSignal) => Promise<string | null>
  /** The directory the lookup is cached in. Default: `update-check` in the tool's cache directory. */
  cacheDir?: string
  /** The clock, in milliseconds since the epoch. Default: `Date.now`. */
  now?: () => number
  /** How long a lookup may take, in milliseconds. Default 1000. */
  timeoutMs?: number
  /** The running script, which says how the tool was installed. Default: the realpath of `process.argv[1]`. */
  script?: string
}

/**
 * Set on `App.main` when the app was given `update`. The app then owns the
 * check: `runMain` leaves `--version` and the notice to it.
 */
export const APP_UPDATE = Symbol.for('@osdlc/cli-tool.app-update')

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 1000
const CACHE_FILE = 'latest.json'

interface CacheEntry {
  package: string
  /** When the registry was last asked, whether or not it answered. */
  checkedAt: number
  latest: string | null
  /** When the notice was last printed. */
  notifiedAt: number | null
}

interface Version {
  major: number
  minor: number
  patch: number
  pre: boolean
}

/** A newer published version, and how to get it. */
export interface Available {
  latest: string
  /** The command that upgrades the tool, when the install is one this module recognises. */
  command?: string
  /** How far behind the installed version is. */
  behind: 'patch' | 'minor' | 'major'
  /**
   * The first version that may break the installed one's use: before 1.0 the
   * next minor, from 1.0 on the next major. Absent when nothing may break.
   */
  breakingFrom?: string
}

/** True for a set variable that is not `0` or `false`. */
function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false'
}

/** Off under `CI` or with `OSDLC_NO_UPDATE_CHECK` set. */
export function updateCheckOff(env: Record<string, string | undefined>): boolean {
  return isSet(env['CI']) || isSet(env['OSDLC_NO_UPDATE_CHECK'])
}

function parseVersion(text: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.exec(text.trim())
  if (m === null) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] !== undefined }
}

/** How `latest` is ahead of `installed`, or null when it is not. */
function behindBy(installed: Version, latest: Version): Available['behind'] | null {
  if (latest.major !== installed.major) return latest.major > installed.major ? 'major' : null
  if (latest.minor !== installed.minor) return latest.minor > installed.minor ? 'minor' : null
  return latest.patch > installed.patch ? 'patch' : null
}

/** Where a global install of each kind puts its packages, as a `/`-separated path. */
const INSTALL_PATHS: readonly [InstallKind, RegExp][] = [
  ['npx', /\/_npx\//],
  ['mise', /\/mise\/installs\/npm-/],
  ['volta', /\/\.volta\/tools\/image\/packages\//],
  ['bun', /\/\.bun\/install\/global\//],
  ['pnpm', /\/pnpm\/global\//],
  ['yarn', /\/yarn\/(data\/)?global\/node_modules\//i],
  // npm's global prefix: `<prefix>/lib/node_modules` on POSIX, `npm/node_modules` on Windows.
  // A global npm install under a Node that mise or nvm manages is npm's.
  ['npm', /\/lib\/node_modules\/|\/npm\/node_modules\//],
]

/**
 * How the tool at `script` was installed, from where its package sits, or
 * null when that is not a global install this module recognises, such as a
 * project's own dependency run through `npx`, `pnpm exec` or a script.
 */
export function installKind(script: string | undefined): InstallKind | null {
  const path = (script ?? '').replaceAll('\\', '/')
  return INSTALL_PATHS.find(([, pattern]) => pattern.test(path))?.[0] ?? null
}

/** The command that upgrades `pkg`, for how it was installed. */
export function upgradeCommand(kind: InstallKind, pkg: string): string {
  switch (kind) {
    case 'npx':
      return `npx ${pkg}@latest`
    case 'mise':
      return `mise use -g npm:${pkg}@latest`
    case 'volta':
      return `volta install ${pkg}`
    case 'bun':
      return `bun add -g ${pkg}`
    case 'pnpm':
      return `pnpm add -g ${pkg}`
    case 'yarn':
      return `yarn global add ${pkg}`
    case 'npm':
      return `npm i -g ${pkg}`
  }
}

/** The realpath of the running script, or undefined. */
function runningScript(): string | undefined {
  const script = process.argv[1]
  if (script === undefined) return undefined
  try {
    return realpathSync(script)
  } catch {
    return script
  }
}

/** The latest version from the npm registry's `latest` dist-tag. */
function registryFetcher(
  env: Record<string, string | undefined>,
): (pkg: string, signal: AbortSignal) => Promise<string | null> {
  return async (pkg, signal) => {
    const configured = env['npm_config_registry'] ?? env['NPM_CONFIG_REGISTRY']
    const registry = (configured || 'https://registry.npmjs.org/').replace(/\/*$/, '/')
    const res = await fetch(`${registry}-/package/${pkg.replace('/', '%2f')}/dist-tags`, {
      signal,
      headers: { accept: 'application/json' },
    })
    if (!res.ok) return null
    const body = (await res.json()) as { latest?: unknown } | null
    return typeof body?.latest === 'string' ? body.latest : null
  }
}

/** The tool's cache file, or null when its directory cannot be worked out. */
function cacheFile(
  name: string,
  check: UpdateCheck,
  env: Record<string, string | undefined>,
): string | null {
  if (check.cacheDir !== undefined) return join(check.cacheDir, CACHE_FILE)
  try {
    // With the process's own environment, tiered-dirs puts a test run's
    // directories under a temporary root.
    const opts = env === process.env ? {} : { env }
    const dirs = systemDirs({ vendor: name, envVars: envVars(envStem(name)) }, opts)
    return join(dirs.standalone(name).cache().app('update-check').path, CACHE_FILE)
  } catch {
    return null
  }
}

/** True when the cache file's directory exists, or can be made, and can be written. */
function writableDir(file: string): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true })
    accessSync(dirname(file), constants.W_OK)
    return true
  } catch {
    return false
  }
}

function readCache(file: string, pkg: string): CacheEntry | null {
  try {
    const data = JSON.parse(readFileSync(file, 'utf-8')) as Partial<CacheEntry>
    if (data.package !== pkg || typeof data.checkedAt !== 'number') return null
    return {
      package: pkg,
      checkedAt: data.checkedAt,
      latest: typeof data.latest === 'string' ? data.latest : null,
      notifiedAt: typeof data.notifiedAt === 'number' ? data.notifiedAt : null,
    }
  } catch {
    return null
  }
}

/** Write the cache file atomically. Returns false when it could not be written. */
function writeCache(file: string, entry: CacheEntry): boolean {
  try {
    atomicWrite(file, `${JSON.stringify(entry)}\n`)
    return true
  } catch {
    return false
  }
}

/** Within the last day, by `now`. A time in the future does not count. */
function withinDay(at: number | null | undefined, now: number): boolean {
  return at !== null && at !== undefined && at <= now && now - at < DAY_MS
}

/** `fetchLatest`, given at most the check's timeout. Never rejects. */
function boundedFetch(
  check: UpdateCheck,
  fetchLatest: NonNullable<UpdateCheck['fetchLatest']>,
): Promise<string | null> {
  // Its timer does not keep the process alive.
  const signal = AbortSignal.timeout(check.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  // An injected `fetchLatest` may ignore the signal, so race it too.
  const timedOut = new Promise<null>((resolve) =>
    signal.addEventListener('abort', () => resolve(null), { once: true }),
  )
  const lookup = Promise.resolve()
    .then(() => fetchLatest(check.package, signal))
    .then(
      (v) => (typeof v === 'string' ? v : null),
      () => null,
    )
  return Promise.race([lookup, timedOut])
}

/** One tool's update check, bound to its context. */
interface Checker {
  /** The time the check runs at. */
  now: number
  /** The cache file, or null when there is none. */
  file: string | null
  /** The cache entry as read when the check started. */
  entry: CacheEntry | null
  /** The newer published version, or null: from the cache within a day, else from the registry. */
  available(): Promise<Available | null>
  /** Record that the notice is printed. False when that could not be recorded. */
  noticed(): boolean
}

function checker(
  name: string,
  version: string,
  check: UpdateCheck,
  ctx: Pick<CliContext, 'env'>,
): Checker | null {
  const installed = parseVersion(version)
  // A prerelease or unstamped version is a development build.
  if (installed === null || installed.pre) return null
  const script = check.script ?? runningScript()
  // A checkout runs its TypeScript source: it is not an install.
  if (script !== undefined && /\.[cm]?tsx?$/.test(script)) return null
  const now = (check.now ?? Date.now)()
  const file = cacheFile(name, check, ctx.env)
  const entry = file === null ? null : readCache(file, check.package)

  const available = async (): Promise<Available | null> => {
    let latest = entry?.latest ?? null
    if (!withinDay(entry?.checkedAt, now)) {
      const fetched = await boundedFetch(check, check.fetchLatest ?? registryFetcher(ctx.env))
      latest = fetched ?? latest
      // A failed lookup counts too, so a registry that is down is asked once a
      // day. The file is read again so a notice another run recorded is kept.
      if (file !== null) {
        const notifiedAt = readCache(file, check.package)?.notifiedAt ?? entry?.notifiedAt ?? null
        writeCache(file, { package: check.package, checkedAt: now, latest, notifiedAt })
      }
    }
    const parsed = latest === null ? null : parseVersion(latest)
    if (latest === null || parsed === null || parsed.pre) return null
    const behind = behindBy(installed, parsed)
    if (behind === null) return null
    const kind = check.install ?? installKind(script)
    const out: Available = { latest, behind }
    if (kind !== null) out.command = upgradeCommand(kind, check.package)
    if (installed.major === 0 && behind !== 'patch') out.breakingFrom = `0.${installed.minor + 1}.0`
    else if (behind === 'major') out.breakingFrom = `${installed.major + 1}.0.0`
    return out
  }

  return {
    now,
    file,
    entry,
    available,
    noticed() {
      if (file === null) return false
      const current = readCache(file, check.package) ?? entry
      if (current === null) return false
      return writeCache(file, { ...current, notifiedAt: now })
    },
  }
}

/** The words before `--`: the ones a flag can be among. */
function flagWords(argv: readonly string[]): readonly string[] {
  const dash = argv.indexOf('--')
  return dash === -1 ? argv : argv.slice(0, dash)
}

/** True when `argv` asks for JSON or JSON lines. */
function machineOutput(argv: readonly string[]): boolean {
  const words = flagWords(argv)
  return words.some((word, i) => {
    if (word === '--json' || word === '--jsonl') return true
    const eq = word.indexOf('=')
    const flag = eq === -1 ? word : word.slice(0, eq)
    const value = eq === -1 ? words[i + 1] : word.slice(eq + 1)
    return (flag === '--output' || flag === '--format') && /^(json|jsonl|ndjson)$/.test(value ?? '')
  })
}

/**
 * The `--version` line's addition, such as `0.27.1 available: npm i -g
 * @osdlc/repo-cleaner`, or undefined. Only for text on a terminal: a script
 * that reads `--version` from a pipe gets the plain line.
 */
export async function versionAvailable(
  name: string,
  version: string,
  check: UpdateCheck | undefined,
  ctx: Pick<CliContext, 'env' | 'terminal'>,
  json: boolean,
): Promise<string | undefined> {
  if (check === undefined || json || ctx.terminal?.stdout !== true) return undefined
  if (updateCheckOff(ctx.env)) return undefined
  const found = await checker(name, version, check, ctx)?.available()
  if (found == null) return undefined
  return found.command === undefined
    ? `${found.latest} available`
    : `${found.latest} available: ${found.command}`
}

/** The notice's lines, each starting with `<name>: `. */
export function noticeText(name: string, version: string, found: Available): string {
  const upgrade = found.command === undefined ? '' : ` Upgrade with: ${found.command}`
  let text = `${name}: ${found.latest} is available; this is ${version}.${upgrade}\n`
  if (found.breakingFrom !== undefined) {
    text +=
      `${name}: ${found.breakingFrom} to ${found.latest} may change commands and flags; ` +
      `read those sections of the package's CHANGELOG.md.\n`
  }
  return text
}

/** A started update check, whose notice is printed when the command is done. */
export interface PendingNotice {
  /** Print the notice, when there is one, waiting at most the lookup's timeout. */
  finish(io: CliIo): Promise<void>
}

/**
 * Start the check for the notice, alongside the command, or return null when
 * it is off: no `check`, stderr not a terminal, `CI`,
 * `OSDLC_NO_UPDATE_CHECK`, JSON output, `--version`, a cache that cannot be
 * written (so the notice could not be kept to once a day), or a notice
 * already printed in the last day.
 */
export function startNotice(
  name: string,
  version: string,
  check: UpdateCheck | undefined,
  ctx: Pick<CliContext, 'env' | 'terminal'>,
  argv: readonly string[],
): PendingNotice | null {
  if (check === undefined || ctx.terminal?.stderr !== true || updateCheckOff(ctx.env)) return null
  if (machineOutput(argv) || flagWords(argv).includes('--version')) return null
  const c = checker(name, version, check, ctx)
  if (c === null || c.file === null || withinDay(c.entry?.notifiedAt, c.now)) return null
  if (!writableDir(c.file)) return null
  const found = c.available()
  return {
    async finish(io) {
      const result = await found
      if (result === null || result.behind === 'patch') return
      // Printed only once it is recorded, so it cannot repeat the same day.
      if (c.noticed()) io.stderr(noticeText(name, version, result))
    },
  }
}
