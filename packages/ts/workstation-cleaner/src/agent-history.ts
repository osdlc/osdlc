/**
 * The `agent-history` plugin: Claude Code's history of projects whose folder
 * no longer exists, such as a removed worktree.
 *
 * A project folder's name ({@link projectFolderName}) cannot be reversed, so
 * the path is read from what the folder records ({@link decodeFolder}); a
 * folder whose records do not match its name is skipped, never guessed. The
 * candidates, refusals and why Codex is left out: "The `agent-history` plugin"
 * in the package README.
 */

import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import { nodeGuard } from '@osdlc/path-guard/node'
import { z } from 'zod'

import {
  ExplainedError,
  type Explanation,
  type Legend,
  legendEntry,
  SWEEP_AGAIN,
} from './explain.ts'
import {
  DISCOVER_LIMIT_MS,
  checkAgain,
  envFolderFits,
  errorText,
  isObject,
  num,
  objectionsTo,
  str,
  yieldToLimit,
  type Row,
} from './helpers.ts'
import { present, type Kit } from './kit.ts'
import { PLUGIN_API, builtIn, definePlugin, type Ctx, type Plugin } from './types.ts'

/** The plugin's name: its candidates' `owner` and its entry under the config's `plugins`. */
export const AGENT_HISTORY_PLUGIN = 'agent-history'

/** What each of the plugin's codes, holds and failures means, for a person. */
export const AGENT_HISTORY_LEGEND: Legend = {
  'live-session': {
    title: 'A Claude Code session runs',
    means:
      'A Claude Code session is running in this project, so its history is in use. It is not removed.',
    todo: [{ text: 'End that Claude Code session, then sweep again' }, SWEEP_AGAIN],
  },
  'session-state-unreadable': {
    title: 'Sessions could not be read',
    means:
      "A record in Claude Code's sessions folder could not be read, so a running session could be in any project. Every project folder is refused.",
    todo: [
      { text: 'Check the file or folder named, and its permissions, then sweep again' },
      SWEEP_AGAIN,
    ],
  },
  'live-process': {
    title: 'Something runs in the project',
    means:
      'A process is working in a folder this history belongs to, so the project may be in use again. It is not removed.',
    todo: [{ text: 'Stop the processes named, then sweep again' }, SWEEP_AGAIN],
  },
  'process-table-unreadable': {
    title: 'Running programs unknown',
    means:
      'The list of running programs could not be read, so whether something works in the project is not known. It is not removed.',
    todo: [{ text: 'Run the survey again' }, SWEEP_AGAIN],
  },
  'held:history': {
    title: 'Chat history of a gone project',
    means:
      'Claude Code kept the chat history of a project whose folder no longer exists. Deleting it loses those transcripts for good. It is held, and runs only when you pick it and allow the loss.',
    todo: [
      {
        text: 'Pick it and allow the loss, if you no longer need the history',
        flag: '--pick <id> --allow discard-user-data',
      },
    ],
  },
  'fail:not-project': {
    title: 'Not a project folder',
    means:
      "The folder is not one of Claude Code's project folders, so it was not removed. This is a bug, or the config folder moved since the plan.",
    todo: [SWEEP_AGAIN],
  },
  'fail:changed': {
    title: 'History changed since the plan',
    means:
      'The project folder now records other paths or sessions than the plan showed, so it was not removed.',
    todo: [SWEEP_AGAIN],
  },
}

/**
 * {@link AGENT_HISTORY_LEGEND}'s entry for `key` with this row's facts: `why`,
 * and each `<name>` in a todo's flag replaced by `fill[name]`.
 */
const tell = (
  key: string,
  why?: string,
  fill: Readonly<Record<string, string>> = {},
): Explanation => legendEntry(AGENT_HISTORY_LEGEND, key, why, { fill })

/** How much of a transcript is read at first for its first `cwd`; doubled while it is not found. */
const HEAD_BYTES = 16 * 1024
/** The most of a transcript read for it, so that one long first line, such as a pasted prompt, fits. */
const MAX_HEAD_BYTES = 4 * 1024 * 1024

/** Where removable volumes are mounted; a gone path's volume may be away when the nearest folder above it that exists is one of these or below one. */
const MOUNTS: readonly string[] = ['/Volumes', '/mnt', '/media', '/run/media']

/** The name Claude Code gives the project folder of `path`, before it shortens a long one. */
export const projectFolderName = (path: string): string => path.replace(/[^A-Za-z0-9]/g, '-')

/** The longest name Claude Code keeps whole; a longer one is cut to this and a hash added. */
const NAME_LIMIT = 200

/**
 * Whether `name` is the project folder of `path`: its name, or, past
 * {@link NAME_LIMIT} characters, its first {@link NAME_LIMIT} and a hash.
 */
export function isFolderOf(path: string, name: string): boolean {
  const full = projectFolderName(path)
  // A Claude Code that did not shorten names wrote a long one whole.
  if (full === name) return true
  if (full.length <= NAME_LIMIT) return false
  const cut = `${full.slice(0, NAME_LIMIT)}-`
  return name.startsWith(cut) && /^-?[0-9a-z]+$/i.test(name.slice(cut.length))
}

/** The mount points `/etc/fstab` text names, but the root and swap. */
export function fstabMounts(text: string): string[] {
  return text.split('\n').flatMap((line) => {
    const [source, at] = line.trim().split(/\s+/)
    if (source === undefined || source.startsWith('#') || at === undefined) return []
    // fstab writes a space in a path as `\040`.
    const point = at
      .replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)))
      .replace(/\/+$/, '')
    return point.startsWith('/') ? [point] : []
  })
}

/** The mount points in this host's `/etc/fstab`. */
function mountPoints(): ReadonlySet<string> {
  try {
    return new Set(fstabMounts(readFileSync('/etc/fstab', 'utf8')))
  } catch {
    // No fstab: only the usual places.
    return new Set()
  }
}

/** Claude Code's config folder: `CLAUDE_CONFIG_DIR`, a relative one under `cwd`, else `.claude` in `home`, the process's when unset. */
export function claudeConfigDir(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  home: string = homedir(),
): string {
  const set = env.CLAUDE_CONFIG_DIR
  return set !== undefined && set !== '' ? resolve(cwd, set) : join(home, '.claude')
}

const isDir = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true

/** Whether `path` is gone; false when it cannot be told. */
function gone(path: string): boolean {
  try {
    return !present(path)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOTDIR'
  }
}

/** The device `path` is on, or undefined when it cannot be read. */
const deviceOf = (path: string): number | undefined => {
  try {
    return statSync(path).dev
  } catch {
    return undefined
  }
}

/**
 * Whether `path` may be on a volume that is not mounted, by the nearest folder
 * above it that exists, as spelled and with links followed: it is one of
 * `mounts` and on its parent's device (nothing is mounted there), or one of
 * `roots` or below one (such as an empty `/mnt/usb`) and on that root's device
 * (no volume is mounted under it), or it is a link that leads nowhere, or it
 * is the root, as for `/Volumes/x` recorded on a Mac and read on Linux, or a
 * Windows drive that is away, or it is the folder that holds `home` (such as
 * `/home`), as for another user's or another machine's home that is not here.
 */
export function unmounted(
  path: string,
  mounts: ReadonlySet<string> = new Set(),
  roots: readonly string[] = MOUNTS,
  home?: string,
): boolean {
  let dir = dirname(path)
  while (dirname(dir) !== dir && gone(dir)) dir = dirname(dir)
  if (dirname(dir) === dir) return true
  let real: string
  try {
    real = realpathSync.native(dir)
  } catch {
    return true
  }
  if (home !== undefined && home !== '' && [dir, real].includes(dirname(home))) return true
  const device = deviceOf(real)
  // A device that differs from the one above shows a volume is mounted there.
  const onDeviceOf = (other: string): boolean => {
    const at = deviceOf(other)
    return device === undefined || at === undefined || at === device
  }
  return (
    ((mounts.has(dir) || mounts.has(real)) && onDeviceOf(dirname(real))) ||
    roots.some((r) => (dir.startsWith(`${r}/`) || nodeGuard.contains(r, real)) && onDeviceOf(r))
  )
}

/** The `cwd` of one transcript line, or undefined when it records none. */
function cwdOf(line: string): string | undefined {
  let row: unknown
  try {
    row = JSON.parse(line)
  } catch {
    return undefined
  }
  return isObject(row) && typeof row.cwd === 'string' ? row.cwd : undefined
}

/**
 * The first `cwd` a transcript records, read only as far as the line that
 * gives it; undefined when it gives none in its first {@link MAX_HEAD_BYTES}.
 */
function firstCwd(file: string): string | undefined {
  const fd = openSync(file, 'r')
  try {
    let buf = Buffer.allocUnsafe(HEAD_BYTES)
    let n = 0
    // Where the first line not yet read starts.
    let from = 0
    for (;;) {
      const got = readSync(fd, buf, n, buf.length - n, n)
      if (got === 0) return cwdOf(buf.toString('utf8', from, n))
      const filled = buf.subarray(0, n + got)
      // Lines before `from` are done, and those bytes of this one hold no line end.
      for (let nl = filled.indexOf(0x0a, n); nl !== -1; nl = filled.indexOf(0x0a, from)) {
        const cwd = cwdOf(filled.toString('utf8', from, nl))
        if (cwd !== undefined) return cwd
        from = nl + 1
      }
      n += got
      if (n < buf.length) continue
      // The line the read stopped in may be whole yet have no line end.
      if (n >= MAX_HEAD_BYTES) return cwdOf(buf.toString('utf8', from, n))
      buf = Buffer.concat([buf], n * 2)
    }
  } finally {
    closeSync(fd)
  }
}

/** The `projectPath` of each entry in a `sessions-index.json`; a file that does not parse names none. */
function indexPaths(file: string): string[] {
  let body: unknown
  try {
    body = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  const entries = isObject(body) && Array.isArray(body.entries) ? body.entries : []
  return entries.flatMap((e) =>
    isObject(e) && typeof e.projectPath === 'string' ? [e.projectPath] : [],
  )
}

/** What one project folder records: the paths it names, sorted, and its transcripts' file names. */
export interface ProjectRecord {
  paths: string[]
  sessions: string[]
}

/**
 * The paths the project folder `dir` records, or null when it records none,
 * or one that is not absolute, does not turn into the folder's name, or fails
 * `keep`, or a transcript gives no `cwd` in what is read of it. It stops
 * reading at the first such path or transcript. Links inside it are not
 * followed. Throws when it cannot be read.
 */
export function decodeFolder(
  dir: string,
  keep: (path: string) => boolean = () => true,
): ProjectRecord | null {
  const name = basename(dir)
  const paths = new Set<string>()
  const sessions: string[] = []
  const ok = (p: string): boolean => {
    if (paths.has(p)) return true
    paths.add(p)
    return isAbsolute(p) && isFolderOf(p, name) && keep(p)
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = join(dir, entry.name)
    if (entry.name.endsWith('.jsonl')) {
      sessions.push(entry.name)
      const cwd = firstCwd(file)
      // The `cwd` past what was read could be another path, and a transcript with none is no project's.
      if (cwd === undefined || !ok(cwd)) return null
    } else if (entry.name === 'sessions-index.json') {
      if (!indexPaths(file).every(ok)) return null
    }
  }
  if (paths.size === 0) return null
  return { paths: [...paths].sort(), sessions: sessions.sort() }
}

/** A Claude Code session whose process is alive. */
interface Session {
  pid: number
  sessionId: string
  cwd: string
}

/** The live sessions, and why they may be incomplete. */
interface Sessions {
  live: Session[]
  unknown?: string | undefined
}

/**
 * The live sessions in `<config>/sessions/<pid>.json`, by `kit.alive`. The
 * process of a live session started before its record says it did and before
 * the record was last written, so a process that started after both reused
 * the pid, and the record is not live. `unknown` is set when the folder
 * cannot be read, or the file of a live pid cannot, since that session could
 * be in any project. No folder means no session is recorded. A readable
 * record that fails `wanted` is left out before its pid is checked.
 */
function liveSessions(
  kit: Kit,
  config: string,
  wanted: (s: Session) => boolean = () => true,
): Sessions {
  const dir = join(config, 'sessions')
  let names: string[]
  try {
    if (!present(dir)) return { live: [] }
    names = readdirSync(dir)
  } catch (err) {
    return { live: [], unknown: `${dir} cannot be read: ${errorText(err)}` }
  }
  const live: Session[] = []
  let unknown: string | undefined
  for (const name of names.sort()) {
    const m = /^(\d+)\.json$/.exec(name)
    if (m === null) continue
    const pid = Number(m[1])
    if (pid <= 0) continue
    const file = join(dir, name)
    let written = 0
    let body: unknown
    let unread: string | undefined
    try {
      written = statSync(file).mtimeMs
      body = JSON.parse(readFileSync(file, 'utf8'))
      if (!isObject(body)) unread = `${file} is not a session record`
    } catch (err) {
      // The session ended between the listing and the read.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      unread = `${file} cannot be read: ${errorText(err)}`
    }
    const record = isObject(body) ? body : {}
    const session = { pid, sessionId: str(record.sessionId), cwd: str(record.cwd) }
    if (unread === undefined && !wanted(session)) continue
    const last = Math.ceil(Math.max(written, num(record.startedAt)))
    if (!kit.alive(pid, last > 0 ? String(last) : undefined)) continue
    if (unread !== undefined) unknown ??= unread
    else live.push(session)
  }
  return { live, unknown }
}

/**
 * Whether `s` is a session of the project folder `name`, which records
 * `record`: its transcript is there, or its `cwd` gives the folder's whole name
 * or that of a path the folder records. A shortened name's hash is of the whole
 * path, so another path with the same first {@link NAME_LIMIT} characters has
 * another folder.
 */
function sessionOf(s: Session, name: string, record: ProjectRecord): boolean {
  if (record.sessions.includes(`${s.sessionId}.jsonl`)) return true
  if (s.cwd === '') return false
  const full = projectFolderName(s.cwd)
  return full === name || record.paths.some((p) => projectFolderName(p) === full)
}

/** What a scan reads once for every folder; `sessions` gives the live sessions that may be a folder's. */
interface Seen {
  sessions: (name: string, record: ProjectRecord) => Sessions
  mounts: ReadonlySet<string>
  ctx: Ctx
}

/** The row for the project folder `dir`, or undefined when it is not a candidate; `sized: false` leaves out its bytes. */
function rowFor(kit: Kit, dir: string, seen: Seen, { sized = true } = {}): Row | undefined {
  const name = basename(dir)
  if (!isDir(dir)) return undefined
  let record: ProjectRecord | null
  try {
    record = decodeFolder(
      dir,
      (p) => gone(p) && !unmounted(p, seen.mounts, MOUNTS, seen.ctx.home || homedir()),
    )
  } catch {
    return undefined
  }
  if (record === null) return undefined

  const blockers: Row['blockers'] = []
  const { live, unknown } = seen.sessions(name, record)
  const sessions = live.filter((s) => sessionOf(s, name, record))
  if (sessions.length > 0) {
    blockers.push({
      code: 'live-session',
      reason: `a Claude Code session is running in it (pid ${sessions.map((s) => s.pid).join(', ')})`,
    })
  }
  if (unknown !== undefined) blockers.push({ code: 'session-state-unreadable', reason: unknown })
  let unreadable: string | undefined
  for (const p of record.paths) {
    const held = kit.running({ in: p }, seen.ctx)
    unreadable ??= held.unknown
    if (held.names.length > 0) {
      blockers.push({ code: 'live-process', reason: `running in ${p}: ${held.names.join(', ')}` })
    }
  }
  if (unreadable !== undefined) {
    blockers.push({
      code: 'process-table-unreadable',
      reason: `process table unreadable: ${unreadable}`,
    })
  }
  const bytes = sized ? kit.size(dir) : null
  const why = `Claude Code's history of ${record.paths.join(', ')}, which no longer ${record.paths.length === 1 ? 'exists' : 'exist'}`
  const sessionCount = record.sessions.length
  return {
    // Each told, so a refusal at delete time explains itself too.
    blockers: blockers.map((b) => ({ ...b, explain: tell(b.code, b.reason) })),
    candidate: kit.candidate({
      kind: 'claude-history',
      path: dir,
      why,
      costDescription: 'lost',
      // The core holds a `lost` one; this says what is lost.
      heldBecause: tell(
        'held:history',
        `${why}; it holds ${sessionCount} session ${sessionCount === 1 ? 'transcript' : 'transcripts'}.`,
        { id: `claude-history:${dir}` },
      ),
      ...(bytes === null ? {} : { bytes }),
      evidence: {
        kind: 'claude-history',
        path: dir,
        project: record.paths,
        sessions: record.sessions,
      },
    }),
  }
}

/** The plugin on `kit`, reading Claude Code's folders under `env`. */
function agentHistoryPlugin(kit: Kit, env: Readonly<Record<string, string | undefined>>): Plugin {
  const configOf = (ctx: Ctx): string => {
    // An empty home, as from `HOME=`, would make the folder relative.
    const home = ctx.home || homedir()
    const dir = claudeConfigDir(env, ctx.cwd, home)
    // A throwaway HOME inherits the real home's CLAUDE_CONFIG_DIR: one outside it counts only for the account's own home.
    return envFolderFits(dir, home, ctx.accountHome) ? dir : join(home, '.claude')
  }
  const projectsOf = (ctx: Ctx): string => join(configOf(ctx), 'projects')
  let rows = new Map<string, Row>()
  /** For a scan of every folder: the sessions read once, when a folder first asks. */
  const look = (ctx: Ctx): Seen => {
    let sessions: Sessions | undefined
    return {
      sessions: () => (sessions ??= liveSessions(kit, configOf(ctx))),
      mounts: mountPoints(),
      ctx,
    }
  }
  /** For one folder: only the sessions that may be its are checked for a live pid. */
  const lookAt = (ctx: Ctx): Seen => {
    const config = configOf(ctx)
    const sessions = (name: string, record: ProjectRecord): Sessions =>
      liveSessions(kit, config, (s) => sessionOf(s, name, record))
    return { sessions, mounts: mountPoints(), ctx }
  }

  return builtIn({
    name: AGENT_HISTORY_PLUGIN,
    legend: AGENT_HISTORY_LEGEND,
    limits: { discover: DISCOVER_LIMIT_MS },
    // `projects` may be a link, such as to a synced folder; the folders in it may not.
    detect: (ctx) => statSync(projectsOf(ctx), { throwIfNoEntry: false })?.isDirectory() === true,
    roots: (ctx) => [projectsOf(ctx)],
    async discover(ctx) {
      const seen = look(ctx)
      const projects = projectsOf(ctx)
      const names = readdirSync(projects, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
      const found: Row[] = []
      for (const name of names) {
        await yieldToLimit(ctx)
        const row = rowFor(kit, join(projects, name), seen)
        if (row !== undefined) found.push(row)
      }
      rows = new Map(found.map((r) => [r.candidate.id, r]))
      return found.map((r) => r.candidate)
    },
    object: (all) =>
      all.flatMap((c) => {
        const row = rows.get(c.id)
        return c.owner === AGENT_HISTORY_PLUGIN && row !== undefined
          ? objectionsTo(AGENT_HISTORY_PLUGIN, row)
          : []
      }),
    delete(c, ctx) {
      const projects = projectsOf(ctx)
      if (c.path === undefined || dirname(c.path) !== projects) {
        const text = `${c.id} is not a Claude Code project folder in ${projects}`
        throw new ExplainedError(text, tell('fail:not-project', text))
      }
      if (!present(c.path)) return { text: `already gone: ${c.path}`, outcome: 'already-gone' }
      // Not sized again: `kit.remove` sizes it.
      const now = rowFor(kit, c.path, lookAt(ctx), { sized: false })
      checkAgain(c, now)
      if (JSON.stringify(now.candidate.evidence) !== JSON.stringify(c.evidence)) {
        const text = `${c.path} changed since it was proposed`
        throw new ExplainedError(text, tell('fail:changed', text))
      }
      return kit.removeFolder(c.path, ctx)
    },
  })
}

/** The `agent-history` plugin as the command line builds it. */
export const agentHistoryDefinition = definePlugin({
  name: AGENT_HISTORY_PLUGIN,
  api: PLUGIN_API,
  legend: AGENT_HISTORY_LEGEND,
  settings: z.strictObject({}),
  create: ({ kit, env }) => agentHistoryPlugin(kit, env),
})
