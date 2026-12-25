/**
 * The `orca` plugin: worktrees that the Orca app keeps a record of, and the
 * terminals and agents it holds open in them.
 *
 * Detected when the `orca` CLI is found (on `PATH`, or in the app bundle).
 * When the app is not running, or `orca status` fails or prints no JSON,
 * Orca's records cannot be read, so every `git` worktree under
 * {@link ORCA_WORKSPACES} is refused with `orca-unreachable` and the other
 * worktrees are left to `git`; `detect` gives the reason as its note.
 *
 * The `git` plugin owns a worktree, so it removes the directory. This plugin
 * objects first (an agent at work refuses; open terminals protest with
 * {@link CLOSE_TERMINALS}; every Orca worktree gets a note), closes the
 * terminals in `prepare`, and in `deleted` asks Orca to forget the record,
 * which `orca worktree rm` does and which would also delete the directory, so
 * it is only asked once the directory is gone. A record whose directory is
 * already gone is its own `orca-record` candidate, a ref to the record.
 * Settings: `plugins.orca.repos` (default true) adds the repositories Orca lists to the sweep.
 *
 * Orca's records are the running app's, not the home folder's, so the plugin
 * is `readsOutsideHome`: the core leaves it out when `HOME` is not the
 * account's own, unless the run opts it in. Then only `objectOffline` runs,
 * which refuses every `git` worktree under {@link ORCA_WORKSPACES} with
 * `orca-unreachable`, as when Orca cannot be asked, and asks Orca nothing.
 */

import { existsSync } from 'node:fs'

import { spawnRunner, which, type CommandRunner } from '@osdlc/command-seam'
import { z } from 'zod'

import {
  ExplainedError,
  type Explanation,
  type Legend,
  type TodoItem,
  legendEntry,
  SWEEP_AGAIN,
} from './explain.ts'
import {
  errorText,
  failureReason,
  isGitWorktree,
  isObject,
  num,
  objector,
  realOr,
  str,
} from './helpers.ts'
import {
  PLUGIN_API,
  builtIn,
  definePlugin,
  type Candidate,
  type Ctx,
  type Objection,
  type PathCandidate,
  type Plugin,
} from './types.ts'

/** The plugin's name: its candidates' `owner` and its entry under the config's `plugins`. */
export const ORCA_PLUGIN = 'orca'

/** The risk a person grants by name before the terminals in a worktree are closed. */
export const CLOSE_TERMINALS = 'close-terminals'

/** A path holding this is under Orca's workspaces folder, so the worktree is taken to be Orca's. */
export const ORCA_WORKSPACES = '/orca/workspaces/'

/**
 * Where the desktop app puts its CLI when it is not on `PATH`.
 *
 * @experimental
 */
export const ORCA_BUNDLE_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'

/** Agent states that mean nothing is working. Any other state counts as busy. */
const QUIET_AGENT = new Set(['idle', 'done'])
/** Worktree statuses that mean nothing is working. Any other status counts as busy. */
const QUIET_STATUS = new Set(['', 'inactive', 'active', 'idle', 'done'])

const RECORD_LIMIT = 1000

const START_ORCA: TodoItem = {
  text: 'Start the Orca app, then sweep again',
  flag: 'workstation-cleaner plan',
}

/** A failed `orca` call, with the `error.code` Orca gave when it printed one. */
export class OrcaError extends Error {
  override name = 'OrcaError'
  readonly code: string | undefined
  constructor(message: string, code: string | undefined) {
    super(message)
    this.code = code
  }
}

/** The code Orca gives when no worktree matches the selector: it has no such record. */
export const SELECTOR_NOT_FOUND = 'selector_not_found'

const notFound = (err: unknown): boolean =>
  err instanceof OrcaError && err.code === SELECTOR_NOT_FOUND

/** The `error` of Orca's JSON answer `stdout`, as code and message; undefined when it printed none. */
function errorOf(stdout: string): { code: string; message: string } | undefined {
  let body: unknown
  try {
    body = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (!isObject(body) || !isObject(body.error)) return undefined
  return { code: str(body.error.code), message: str(body.error.message) }
}

/** What each of the plugin's codes, holds, notes and failures means, for a person. */
export const ORCA_LEGEND: Legend = {
  'orca-unreachable': {
    title: 'Orca could not be asked',
    means:
      "Orca may hold this worktree open, and Orca could not be asked about it. A worktree under Orca's workspaces folder, or every worktree when Orca's list failed, is refused until Orca answers.",
    todo: [START_ORCA],
  },
  'orca-unreachable:list': {
    title: "Orca's worktrees could not be listed",
    means:
      'Orca runs, but listing its worktrees failed, so any git worktree may be one it holds. Every git worktree is refused this run.',
    todo: [{ text: 'Check that Orca answers, for example with orca worktree ps' }, SWEEP_AGAIN],
  },
  'orca-unreachable:offline': {
    title: 'Orca not asked: HOME is not your real home',
    means:
      "With HOME set to another folder, the orca plugin does not ask the running app. A worktree under Orca's workspaces folder may be one it holds, so it is refused.",
    todo: [
      {
        text: 'Run the orca plugin with this HOME and keep the other plugins: set this in the config',
        flag: 'plugins.orca.outsideHome: true',
      },
      {
        text: 'Or run it this time only, naming every plugin to run (--plugin runs only the ones it names), such as git and orca',
        flag: '--plugin git,orca',
      },
    ],
  },
  'orca-managed': {
    title: 'Managed by Orca',
    means:
      'Orca keeps a record of this worktree. When git removes the folder, the plugin asks Orca to forget the record too. This is a note only.',
  },
  'orca-agent-active': {
    title: 'An agent works in it',
    means: 'Orca shows an agent at work in this worktree, so it is not removed.',
    todo: [{ text: 'Wait for the agent to finish, or stop it in Orca' }, SWEEP_AGAIN],
  },
  'orca-terminal-unverifiable': {
    title: 'Orca terminals not checked',
    means:
      'Orca has terminals in this worktree that it cannot look into, so what runs there is not known. It is not removed.',
    todo: [{ text: 'Close those terminals in Orca' }, SWEEP_AGAIN],
  },
  [CLOSE_TERMINALS]: {
    title: 'Closes open Orca terminals',
    means:
      'Orca has terminals open in this worktree. Deleting it closes them first, and anything running in them stops.',
    todo: [
      {
        text: 'Close the terminals in Orca yourself, or allow the plugin to close them. That --allow covers every worktree in the plan with open terminals',
      },
    ],
  },
  'held:record': {
    title: 'Orca record of a gone folder',
    means:
      'Orca lists a worktree whose folder no longer exists. Deleting it only asks Orca to forget the record; nothing on disk is removed. It is held for review.',
    todo: [{ text: 'Pick it to have Orca forget the record', flag: '--pick <id>' }],
  },
  'note:down': {
    title: 'Orca is not running',
    means:
      'The Orca app is installed but not running, so its records cannot be read. Git worktrees under its workspaces folder are refused.',
    todo: [START_ORCA],
  },
  'note:status': {
    title: "Orca's status unreadable",
    means:
      'orca status failed or printed nothing this plugin can read, so Orca is treated as not running. Git worktrees under its workspaces folder are refused.',
    todo: [{ text: 'Check that orca status works, then sweep again', flag: 'orca status' }],
  },
  'fail:down': {
    title: 'Orca could not be asked',
    means:
      "At delete time Orca could not be asked about this worktree, and it is under Orca's workspaces folder, so it was not removed.",
    todo: [{ text: 'Start the Orca app, then run clean again' }],
  },
  'fail:agent-now': {
    title: 'An agent started in it',
    means:
      'Right before the delete, Orca showed an agent at work in this worktree, so it was not removed.',
    todo: [{ text: 'Wait for the agent to finish, or stop it in Orca, then run clean again' }],
  },
  'fail:still-exists': {
    title: 'Folder still there',
    means:
      'Orca was not asked to forget the record, because its folder still exists and Orca would delete it.',
    todo: [SWEEP_AGAIN],
  },
  'fail:not-record': {
    title: 'Not an Orca record',
    means: "The step is not one of this plugin's records. This is a bug; nothing was changed.",
  },
}

/**
 * {@link ORCA_LEGEND}'s entry for `key` with this row's facts: `why`, and
 * each `<name>` in a todo's flag replaced by `fill[name]`.
 */
const tell = (
  key: string,
  why?: string,
  fill: Readonly<Record<string, string>> = {},
): Explanation => legendEntry(ORCA_LEGEND, key, why, { fill })

/**
 * The time limit of `orca status`, in milliseconds, below `detect`'s own: a
 * slow Orca then counts as one that cannot be asked, where a `detect` past its
 * limit would leave the plugin, and its refusals, out of the run.
 */
export const ORCA_STATUS_LIMIT_MS = 20_000

/** Options for {@link orcaPlugin}. */
export interface OrcaOptions {
  /** The runner for the `orca` CLI. When absent, the CLI is looked up and spawned. */
  orca?: CommandRunner | undefined
  /** Sweep the repositories `orca repo list` names. Default true. */
  repos?: boolean | undefined
  /** The environment the `orca` CLI is looked up in and run with, over this process's. */
  env?: Readonly<Record<string, string | undefined>> | undefined
}

/** One Orca-managed worktree, as `orca worktree ps --json` reports it. */
export interface OrcaRecord {
  /** `<repo id>::<path>`; what `id:` selects. */
  id: string
  path: string
  name: string
  main: boolean
  terminals: number
  /** Terminals Orca could not look into. */
  unverifiable: number
  /** The state of each agent. */
  agents: string[]
  status: string
}

/** The records in `orca worktree ps --json`; folder workspaces and rows without a path are left out. */
export function parseRecords(result: unknown): OrcaRecord[] {
  const rows = isObject(result) && Array.isArray(result.worktrees) ? result.worktrees : []
  return rows.flatMap((row): OrcaRecord[] => {
    if (!isObject(row) || (row.workspaceKind !== undefined && row.workspaceKind !== 'git'))
      return []
    const path = str(row.path)
    const id = str(row.worktreeId) || str(row.id)
    if (path === '' || id === '') return []
    const agents = (Array.isArray(row.agents) ? row.agents : []).map((a) =>
      isObject(a) ? str(a.state) || 'unknown' : 'unknown',
    )
    return [
      {
        id,
        path,
        name: str(row.displayName) || path,
        main: row.isMainWorktree === true,
        terminals: num(row.liveTerminalCount),
        unverifiable: num(row.unverifiableTerminalCount),
        agents,
        status: str(row.status),
      },
    ]
  })
}

/** Whether something in the worktree is at work, or cannot be told apart from work. */
export const busy = (r: OrcaRecord): boolean =>
  !QUIET_STATUS.has(r.status) || r.agents.some((state) => !QUIET_AGENT.has(state))

/** Whether `c` sits under Orca's workspaces folder, by its real path. */
const inWorkspaces = (c: PathCandidate): boolean => realOr(c.path).includes(ORCA_WORKSPACES)

/**
 * Orca worktrees as `orca-record:<path>` refs when their directory is
 * gone, notes, protests and refusals on `git`'s worktrees that Orca manages,
 * and Orca's record forgotten after `git` removed the worktree.
 */
export function orcaPlugin(options: OrcaOptions = {}): Plugin {
  const found = (): CommandRunner | undefined => {
    if (options.orca !== undefined) return options.orca
    const exe =
      which('orca', { env: options.env }) ??
      (existsSync(ORCA_BUNDLE_CLI) ? ORCA_BUNDLE_CLI : undefined)
    return exe === undefined ? undefined : spawnRunner(exe)
  }

  /** The `result` of `orca <args> --json`; throws with Orca's own message when it fails. */
  const call = (args: readonly string[], ctx: Ctx, timeoutMs?: number): unknown => {
    const runner = found()
    if (runner === undefined) throw new Error('the orca CLI was not found')
    const r = runner.run([...args, '--json'], {
      cwd: ctx.cwd,
      env: options.env,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    })
    if (r.exitCode !== 0) {
      // Orca prints its error as JSON on stdout too: its code says what failed.
      const said = errorOf(r.stdout)
      const why = said === undefined ? failureReason(r) : said.message || said.code
      throw new OrcaError(`orca ${args.join(' ')} failed: ${why}`, said?.code)
    }
    let body: unknown
    try {
      body = JSON.parse(r.stdout)
    } catch {
      throw new Error(`orca ${args.join(' ')} printed no JSON`)
    }
    if (!isObject(body) || body.ok !== true) {
      const said = errorOf(r.stdout)
      throw new OrcaError(`orca ${args.join(' ')} failed: ${said?.message || 'not ok'}`, said?.code)
    }
    return body.result
  }

  const records = (ctx: Ctx): OrcaRecord[] => {
    const result = call(['worktree', 'ps', '--limit', String(RECORD_LIMIT)], ctx)
    // A worktree past the cap would read as not Orca's.
    if (isObject(result) && result.truncated === true) {
      throw new Error(`orca listed more than ${RECORD_LIMIT} worktrees`)
    }
    return parseRecords(result)
  }

  /** Set by `detect` to why Orca cannot be asked (not running, or its status unreadable); no call to Orca is made then. */
  let down: string | undefined
  /** The legend key of `down`. */
  let downKey = 'note:down'

  /** The records seen at `prepare`, kept for `deleted`, since Orca may list less once git has removed the directory. */
  const prepared = new Map<string, OrcaRecord>()

  const recordFor = (c: PathCandidate, all: readonly OrcaRecord[]): OrcaRecord | undefined => {
    const real = realOr(c.path)
    return all.find((r) => !r.main && realOr(r.path) === real)
  }

  /** Asks Orca to forget `r`. `worktree rm` deletes the directory too, so it is never asked of one that exists. */
  const forget = (r: Pick<OrcaRecord, 'id' | 'path'>, ctx: Ctx): void => {
    if (existsSync(r.path)) {
      const text = `${r.path} still exists; Orca would delete it`
      throw new ExplainedError(text, tell('fail:still-exists', text))
    }
    call(['worktree', 'rm', '--worktree', `id:${r.id}`, '--force'], ctx)
  }

  const own = objector(ORCA_PLUGIN)

  return builtIn({
    name: ORCA_PLUGIN,
    legend: ORCA_LEGEND,
    readsOutsideHome: true,
    detect(ctx) {
      down = undefined
      if (found() === undefined) return false
      let status: unknown
      try {
        status = call(['status'], ctx, ORCA_STATUS_LIMIT_MS)
      } catch (err) {
        down = `Orca's status could not be read (${errorText(err)})`
        downKey = 'note:status'
        return { active: true, note: down, explain: tell(downKey, down) }
      }
      const runtime = isObject(status) && isObject(status.runtime) ? status.runtime : {}
      if (runtime.reachable === true) return true
      down = 'Orca is installed but not running'
      downKey = 'note:down'
      return { active: true, note: down, explain: tell(downKey, down) }
    },
    scope(ctx) {
      if (down !== undefined || options.repos === false) return []
      const repos = call(['repo', 'list'], ctx)
      const rows = isObject(repos) && Array.isArray(repos.repos) ? repos.repos : []
      return rows.flatMap((r) =>
        isObject(r) && (r.kind === undefined || r.kind === 'git') && existsSync(str(r.path))
          ? [str(r.path)]
          : [],
      )
    },
    discover(ctx) {
      if (down !== undefined) return []
      return records(ctx)
        .filter((r) => !r.main && !existsSync(r.path))
        .map((r): Candidate => ({
          id: `orca-record:${r.path}`,
          kind: 'orca-record',
          ref: r.id,
          at: r.path,
          owner: ORCA_PLUGIN,
          why: `Orca lists ${r.name}, whose directory is gone`,
          held: true,
          heldBecause: tell(
            'held:record',
            `Orca lists ${r.name} (${r.id}) at ${r.path}, which is gone`,
            { id: `orca-record:${r.path}` },
          ),
          evidence: { kind: 'orca-record', orcaId: r.id, path: r.path },
        }))
    },
    object(all, ctx) {
      const worktrees = all.filter(isGitWorktree)
      if (worktrees.length === 0) return []
      if (down !== undefined) {
        const why = down
        // The legend's todo for why Orca is down: start it, or fix its status.
        const { todo } = tell(downKey)
        // No fallback to git: a worktree Orca may hold open is not taken while it cannot be asked.
        return worktrees.filter(inWorkspaces).map((c) => {
          const reason = `${why}, and ${c.path} is under its workspaces folder`
          return own(c, 'refuse', 'orca-unreachable', reason, {
            ...tell('orca-unreachable', reason),
            todo,
          })
        })
      }
      let seen: OrcaRecord[]
      try {
        seen = records(ctx)
      } catch (err) {
        // A worktree might be Orca's and cannot be told; none is taken meanwhile.
        const why = errorText(err)
        const told = tell('orca-unreachable:list', why)
        return worktrees.map((c) => own(c, 'refuse', 'orca-unreachable', why, told))
      }
      return worktrees.flatMap((c): Objection[] => {
        const r = recordFor(c, seen)
        if (r === undefined) return []
        const out = [own(c, 'note', 'orca-managed', `Orca manages it as ${r.name} (${r.id})`)]
        if (busy(r)) {
          out.push(
            own(
              c,
              'refuse',
              'orca-agent-active',
              `an agent is at work in it in Orca (${r.agents.join(', ') || r.status})`,
            ),
          )
        }
        if (r.unverifiable > 0) {
          out.push(
            own(
              c,
              'refuse',
              'orca-terminal-unverifiable',
              `${r.unverifiable} Orca terminal(s) cannot be inspected`,
            ),
          )
        }
        if (r.terminals > 0) {
          out.push(
            own(c, 'protest', CLOSE_TERMINALS, `closes ${r.terminals} open Orca terminal(s)`),
          )
        }
        return out
      })
    },
    objectOffline: (all) =>
      all
        .filter(isGitWorktree)
        .filter(inWorkspaces)
        .map((c) => {
          const reason = `Orca is not asked while the run's home is not your real one, and ${c.path} is under its workspaces folder`
          return own(
            c,
            'refuse',
            'orca-unreachable',
            reason,
            tell('orca-unreachable:offline', reason),
          )
        }),
    prepare(c, ctx) {
      if (!isGitWorktree(c)) return
      if (down !== undefined) {
        if (inWorkspaces(c)) {
          const text = `${down}, and ${c.path} may be its worktree`
          throw new ExplainedError(text, tell('fail:down', text))
        }
        return
      }
      const r = recordFor(c, records(ctx))
      if (r === undefined) return
      // An agent may have started since `object`.
      if (busy(r)) {
        const text = `an agent is now at work in ${c.path} in Orca`
        throw new ExplainedError(text, tell('fail:agent-now', text))
      }
      prepared.set(c.id, r)
      if (r.terminals > 0) call(['terminal', 'close', '--worktree', `id:${r.id}`, '--all'], ctx)
    },
    delete(c, ctx) {
      if (c.ref === undefined || c.at === undefined) {
        const text = `${c.id} is not an Orca record`
        throw new ExplainedError(text, tell('fail:not-record', text))
      }
      const gone = { text: `Orca no longer lists ${c.at}`, outcome: 'already-gone' as const }
      // `git` may already have had Orca forget a prunable worktree of the same path.
      if (!records(ctx).some((r) => r.id === c.ref)) return gone
      try {
        forget({ id: c.ref, path: c.at }, ctx)
      } catch (err) {
        // Gone only when Orca, asked again, no longer lists it.
        if (notFound(err) && !records(ctx).some((r) => r.id === c.ref)) return gone
        throw err
      }
      return { text: `orca worktree rm forgot ${c.ref}`, outcome: 'removed' }
    },
    deleted(c, ctx) {
      if (!isGitWorktree(c)) return
      const r = prepared.get(c.id)
      prepared.delete(c.id)
      if (r === undefined) return
      try {
        forget(r, ctx)
      } catch (err) {
        // Orca had already let the record go: nothing to forget.
        if (notFound(err)) {
          return { outcome: 'not-tracked', text: 'Orca no longer had a record of it' }
        }
        throw err
      }
    },
  })
}

/** The `orca` plugin as the command line builds it. Settings: `repos`. */
export const orcaDefinition = definePlugin({
  name: ORCA_PLUGIN,
  api: PLUGIN_API,
  readsOutsideHome: true,
  legend: ORCA_LEGEND,
  settings: z.strictObject({
    repos: z
      .boolean()
      .default(true)
      .describe('Sweep the repositories `orca repo list` names, as if they were in `targets`.'),
  }),
  create: ({ settings, env }) => orcaPlugin({ repos: settings.repos, env }),
})
