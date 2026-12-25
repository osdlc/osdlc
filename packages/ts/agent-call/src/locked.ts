import { resolve } from 'node:path'

import { isOutside } from './paths.js'
import type { PlannedCall } from './plan.js'
import type { AgentCallSpec } from './spec.js'

/** The only built-in tools a locked call may have: claude's tools that read files. */
export const LOCKED_TOOLS: readonly string[] = Object.freeze(['Read', 'Grep', 'Glob'])

/**
 * Variables a locked claude always gets, over whatever the host or `spec.env`
 * sets. Set to 1, this one makes claude load the `CLAUDE.md` and rules of every
 * `context.dirs` entry as instructions.
 */
const LOCKED_ENV: Readonly<Record<string, string>> = Object.freeze({
  CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '0',
})

/**
 * `env` with `LOCKED_ENV` laid over it. A name in another case goes too: on
 * Windows it is the same variable, and the last one set would win.
 */
export function lockedEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  const kept = Object.entries(env).filter(([name]) => !(name.toUpperCase() in LOCKED_ENV))
  return { ...Object.fromEntries(kept), ...LOCKED_ENV }
}

const FIELD = 'permissions.locked'

/** Whether the spec asks for the locked posture. An untyped value that is not `false` counts as asking. */
export function isLocked(spec: AgentCallSpec): boolean {
  const locked: unknown = spec.permissions?.locked
  return locked !== undefined && locked !== null && locked !== false
}

/**
 * Why a spec cannot be locked, or `null` when it can: it is not read-only, it
 * sets a field that would give the agent back something the lock takes away, or
 * it names a context file that the lock keeps the agent from reading.
 */
function lockedConflict(spec: AgentCallSpec): string | null {
  const { mode, tools = [], allowTools = [] } = spec.permissions ?? {}
  if (mode !== 'read-only') return "needs permissions.mode 'read-only'"
  const extra = tools.find((tool) => !LOCKED_TOOLS.includes(tool))
  if (extra !== undefined) {
    return `allows only the tools ${LOCKED_TOOLS.join(', ')}, not ${JSON.stringify(extra)}`
  }
  const loosening: [string, boolean][] = [
    ['permissions.allowTools', allowTools.length > 0],
    ['mcp.servers', Object.keys(spec.mcp?.servers ?? {}).length > 0],
    ['plugins', (spec.plugins?.dirs.length ?? 0) + (spec.plugins?.disable.length ?? 0) > 0],
    ['session.resume', spec.session?.resume !== undefined],
    ['session.continueLast', spec.session?.continueLast === true],
    ['extraArgs', (spec.extraArgs ?? []).length > 0],
  ]
  const field = loosening.find(([, set]) => set)?.[0]
  if (field !== undefined) return `cannot be combined with ${field}`
  const file = unreadableFile(spec)
  if (file === undefined) return null
  return `cannot read the context.files entry ${JSON.stringify(file)}: it is outside cwd and context.dirs`
}

/**
 * The first of `context.files` that a locked agent is refused: it is named in
 * the prompt, and read with a tool. Paths are compared by name, so nothing is
 * read here: a link is not followed, and `~` is not expanded.
 */
function unreadableFile(spec: AgentCallSpec): string | undefined {
  const cwd = resolve(spec.cwd ?? '.')
  const readable = [cwd, ...(spec.context?.dirs ?? []).map((dir) => resolve(cwd, dir))]
  return spec.context?.files?.find((file) =>
    readable.every((dir) => isOutside(dir, resolve(cwd, file))),
  )
}

/** Refuse a locked spec that the lock cannot hold with. For an adapter that can lock. */
export function checkLocked(agent: string, spec: AgentCallSpec): void {
  const conflict = isLocked(spec) ? lockedConflict(spec) : null
  if (conflict !== null) throw new Error(`${agent}: ${FIELD} ${conflict}`)
}

/** Refuse a locked spec outright. For an adapter whose CLI cannot express the posture. */
export function refuseLocked(agent: string, spec: AgentCallSpec): void {
  if (isLocked(spec)) {
    throw new Error(`${agent}: ${FIELD} is not supported by this agent; only claude can hold to it`)
  }
}

/**
 * The plan, unless its spec is locked and the adapter did not say it applied
 * the lock: an adapter written elsewhere may not know the field.
 */
export function heldLock(planned: PlannedCall, spec: AgentCallSpec): PlannedCall {
  if (!planned.notes.some((n) => n.field === FIELD && n.support === 'native')) {
    refuseLocked(planned.agent, spec)
  }
  return planned
}
