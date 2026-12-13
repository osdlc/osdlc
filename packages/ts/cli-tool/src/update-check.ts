/**
 * Whether a newer version of the running tool is published, and how to say
 * so. `defineApp` and `runMain` use it when given an {@link UpdateCheck}:
 * `--version` adds the latest version when it is newer, and a run on a
 * terminal ends with a notice on stderr, at most once a day, when the tool is
 * a minor version or more behind.
 *
 * The latest version comes from the npm registry's `latest` dist-tag. A
 * lookup is cached for a day in the tool's cache directory, takes at most a
 * short timeout, and says nothing when it fails. Nothing here writes to
 * stdout except the `--version` line, and nothing runs under `CI`, with
 * `OSDLC_NO_UPDATE_CHECK` set, or for JSON output.
 */

import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { envStem, envVars, systemDirs } from '@osdlc/config-layers/dirs'

import type { CliContext, CliIo } from './io.ts'

/**
 * How a tool was installed, which picks the command that upgrades it.
 * @experimental
 */
export type InstallKind = 'npm' | 'pnpm' | 'bun' | 'mise' | 'npx'

/**
 * Check whether a newer version of the tool is published. Give it to
 * `defineApp` as `update`, or to `runMain` for a tool not on `defineApp`.
 * Only `package` is needed; the rest is for tests.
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

/** Set on `App.main` when the app checks for updates itself, so `runMain` leaves `--version` to it. */
export const APP_UPDATE = Symbol.for('@osdlc/cli-tool.app-update')

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 1000
const CACHE_FILE = 'latest.json'

/** What the cache file holds. */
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
  /** The command that upgrades the tool, for how it was installed. */
  command: string
  /** How far behind: `patch`, or `minor` and more. */
  behind: 'patch' | 'minor' | 'major'
  /**
   * The first version that may break the installed one's use: the next major,
   * or before 1.0 the next minor. Absent for a patch.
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

/**
 * How the tool at `script` was installed: npx's cache, mise's npm backend,
 * bun's or pnpm's global directory, and npm otherwise. A global npm install
 * under a Node that mise manages is npm's.
 */
export function installKind(
  script: string | undefined,
  env: Record<string, string | undefined>,
): InstallKind {
  const path = (script ?? '').replaceAll('\\', '/')
  if (path.includes('/_npx/') || env['npm_command'] === 'exec') return 'npx'
  if (/\/mise\/installs\/npm-/.test(path)) return 'mise'
  if (path.includes('/.bun/install/global/')) return 'bun'
  if (/\/pnpm\/global\//.test(path)) return 'pnpm'
  return 'npm'
}

/** The command that upgrades `pkg`, for how it was installed. */
export function upgradeCommand(kind: InstallKind, pkg: string): string {
  switch (kind) {
    case 'npx':
      return `npx ${pkg}@latest`
    case 'mise':
      return `mise use -g npm:${pkg}@latest`
    case 'bun':
      return `bun add -g ${pkg}`
    case 'pnpm':
      return `pnpm add -g ${pkg}`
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

function readCache(file: string | null, pkg: string): CacheEntry | null {
  if (file === null) return null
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

/** Write the cache file whole, through a temporary file. A failure is ignored. */
function writeCache(file: string | null, entry: CacheEntry): void {
  if (file === null) return
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(entry)}\n`)
    renameSync(tmp, file)
  } catch {
    // The cache is an optimisation; without it the next run asks again.
  }
}

/** Within the last day, by `now`. A time in the future does not count. */
function withinDay(at: number | null | undefined, now: number): boolean {
  return at !== null && at !== undefined && at <= now && now - at < DAY_MS
}

/** `fetchLatest`, given at most the check's timeout. Never rejects. */
async function boundedFetch(
  check: UpdateCheck,
  fetchLatest: NonNullable<UpdateCheck['fetchLatest']>,
): Promise<string | null> {
  const ms = check.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, ms)
  })
  try {
    const lookup = Promise.resolve()
      .then(() => fetchLatest(check.package, controller.signal))
      .then(
        (v) => (typeof v === 'string' ? v : null),
        () => null,
      )
    return await Promise.race([lookup, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** One tool's update check, bound to its context. */
interface Checker {
  /** The time the check runs at. */
  now: number
  /** False when there is no cache file, so a notice could not be kept to one a day. */
  cached: boolean
  /** The newer published version, or null: from the cache within a day, else from the registry. */
  available(): Promise<Available | null>
  /** The cache entry as last read or written. */
  entry(): CacheEntry | null
  /** Record that the notice was printed. */
  noticed(): void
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
  let entry = readCache(file, check.package)
  let pending: Promise<Available | null> | undefined

  const lookup = async (): Promise<Available | null> => {
    let latest = entry?.latest ?? null
    if (!withinDay(entry?.checkedAt, now)) {
      const fetched = await boundedFetch(check, check.fetchLatest ?? registryFetcher(ctx.env))
      latest = fetched ?? latest
      // A failed lookup counts too, so a registry that is down is asked once a day.
      entry = {
        package: check.package,
        checkedAt: now,
        latest,
        notifiedAt: entry?.notifiedAt ?? null,
      }
      writeCache(file, entry)
    }
    const parsed = latest === null ? null : parseVersion(latest)
    if (latest === null || parsed === null || parsed.pre) return null
    const behind = behindBy(installed, parsed)
    if (behind === null) return null
    const kind = check.install ?? installKind(script, ctx.env)
    const out: Available = { latest, command: upgradeCommand(kind, check.package), behind }
    if (behind === 'major') out.breakingFrom = `${installed.major + 1}.0.0`
    else if (behind === 'minor' && installed.major === 0) {
      out.breakingFrom = `0.${installed.minor + 1}.0`
    }
    return out
  }

  return {
    now,
    cached: file !== null,
    available: () => (pending ??= lookup()),
    entry: () => entry,
    noticed() {
      if (entry === null) return
      entry = { ...entry, notifiedAt: now }
      writeCache(file, entry)
    },
  }
}

/** True when `argv` asks for JSON or JSON lines. */
function machineOutput(argv: readonly string[]): boolean {
  const machine = /^(json|jsonl|ndjson)$/
  return argv.some(
    (word, i) =>
      word === '--json' ||
      word === '--jsonl' ||
      /^--(output|format)=(json|jsonl|ndjson)$/.test(word) ||
      ((word === '--output' || word === '--format') && machine.test(argv[i + 1] ?? '')),
  )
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
  return found == null ? undefined : `${found.latest} available: ${found.command}`
}

/** The notice's lines, each starting with `<name>: `. */
export function noticeText(name: string, version: string, found: Available): string {
  let text = `${name}: ${found.latest} is available; this is ${version}. Upgrade with: ${found.command}\n`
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

/** Contexts whose notice a caller further out prints, so the app inside does not. */
const claimed = new WeakSet<object>()

/** Mark `ctx` as one whose notice is printed by the caller that made it. */
export function claimNotice<C extends object>(ctx: C): C {
  claimed.add(ctx)
  return ctx
}

/**
 * Start the check for the notice, alongside the command, or return null when
 * it is off: no `check`, a context whose notice is claimed, stderr not a
 * terminal, `CI`, `OSDLC_NO_UPDATE_CHECK`, JSON output, `--version`, or a
 * notice already printed in the last day.
 */
export function startNotice(
  name: string,
  version: string,
  check: UpdateCheck | undefined,
  ctx: Pick<CliContext, 'env' | 'terminal'>,
  argv: readonly string[],
): PendingNotice | null {
  if (check === undefined || claimed.has(ctx) || ctx.terminal?.stderr !== true) return null
  if (updateCheckOff(ctx.env) || machineOutput(argv) || argv.includes('--version')) return null
  const c = checker(name, version, check, ctx)
  if (c === null || !c.cached || withinDay(c.entry()?.notifiedAt, c.now)) return null
  const found = c.available()
  return {
    async finish(io) {
      const result = await found
      if (result === null || result.behind === 'patch') return
      io.stderr(noticeText(name, version, result))
      c.noticed()
    },
  }
}
