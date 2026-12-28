/**
 * The built-in repair agents: `claude`, `codex`, `cursor` and `pi`.
 *
 * Each is one `@osdlc/agent-call` call run in the update worktree. agent-call
 * handles every CLI's argument list, permission flags, timeout and result
 * parsing, so nothing here knows an agent's argv. A preset only says what the
 * call is for: the shared prompt, a permission mode that lets the agent edit
 * files without asking, and the repair timeout.
 *
 * The permission mode is `edits`: file edits without prompts. agent-call
 * translates it per agent and notes any approximation; codex maps it to
 * `--sandbox workspace-write`, which also allows workspace commands. That is
 * all a repair needs. The executor (`../update/execute.ts`)
 * checks the result afterwards (no commit, no new ref, no conflict markers), so
 * the agent's own sandbox is a second check, not the only one. A repair that is handed a whole
 * rebase (`RepairRequest.handoff`) also needs git, so only an agent that can be allowed single
 * commands takes one (`HANDOFF_AGENTS`).
 *
 * The agent's API key variable (`REPAIR_KEY_VARS`) may hold several keys, as a CI
 * secret set to `work-key,personal-key` does. Each is tried in order with
 * agent-call's `callWithKeys`: a key that is rejected or out of credit is passed
 * over, with a notice that names it by position, and is not tried again for the
 * rest of the run.
 */

import { randomUUID } from 'node:crypto'

import {
  callAgent,
  callWithKeys,
  claudeAdapter,
  codexAdapter,
  cursorAdapter,
  KeyRing,
  parseKeyList,
  piAdapter,
  planCall,
  type AgentAdapter,
  type AgentCallSpec,
  type AgentResult,
  type PlannedCall,
} from '@osdlc/agent-call'
import { forwardedSignal } from '@osdlc/command-seam'
import { REPOSITORY_VARS } from '@osdlc/typed-git'

import type { Repair, RepairRequest } from '../ports.ts'
import { HANDOFF_AGENTS, type RepairAgent } from './names.ts'
import { repairPrompt } from './prompt.ts'

export {
  REPAIR_AGENTS,
  REPAIR_AGENT_SUMMARIES,
  HANDOFF_AGENTS,
  REPAIR_MODES,
  type RepairAgent,
  type RepairMode,
} from './names.ts'

/** What a preset takes beyond the request. */
export interface AgentRepairOptions {
  /** The agent's own model name; unset means the CLI's default. */
  model?: string | null | undefined
  /** Kill the agent after this long; null or unset means no limit. */
  timeoutSeconds?: number | null | undefined
}

/** What a headless repair takes beyond {@link AgentRepairOptions}. */
export interface HeadlessRepairOptions extends AgentRepairOptions {
  /**
   * The API keys to try, kept for every repair of the run. Unset means the keys in the
   * agent's {@link REPAIR_KEY_VARS} variable; null means none, so the agent's own
   * environment and login are used as they are.
   */
  keys?: KeyRing | null | undefined
  /** One line to the person: a key that was passed over. */
  notice?: ((line: string) => void) | undefined
}

/**
 * The environment variable each agent's headless CLI reads its API key from. `codex exec`
 * reads `CODEX_API_KEY` and ignores `OPENAI_API_KEY`. pi has none: its key depends on the
 * provider it is set up for, so its environment is passed on as it is.
 */
export const REPAIR_KEY_VARS: Readonly<Partial<Record<RepairAgent, string>>> = Object.freeze({
  claude: 'ANTHROPIC_API_KEY',
  codex: 'CODEX_API_KEY',
  cursor: 'CURSOR_API_KEY',
})

/**
 * The keys in `agent`'s key variable in `env`, as a ring, or null when the agent has no such
 * variable or it holds no key.
 */
export function repairKeyRing(
  agent: RepairAgent,
  env: NodeJS.ProcessEnv = process.env,
): KeyRing | null {
  const variable = REPAIR_KEY_VARS[agent]
  if (variable === undefined) return null
  const keys = parseKeyList(env[variable])
  return keys.length === 0 ? null : new KeyRing(variable, keys)
}

/** Why no key in `ring` works, without showing a key. */
function noKeyLeft(ring: KeyRing): string {
  const retired = ring.retired()
  const auth = retired.filter((k) => k.cause === 'auth').length
  const quota = retired.length - auth
  if (ring.size === 1) {
    return auth === 1
      ? `the key in ${ring.variable} failed authentication`
      : `the key in ${ring.variable} is out of credit or quota`
  }
  if (quota === 0) return `all ${ring.size} keys in ${ring.variable} failed authentication`
  if (auth === 0) return `all ${ring.size} keys in ${ring.variable} are out of credit or quota`
  return `no key in ${ring.variable} works: ${auth} failed authentication, ${quota} out of credit or quota`
}

/** The notice for a key that was passed over. */
function passedOverNotice(agent: RepairAgent, variable: string, position: number, cause: string) {
  return cause === 'auth'
    ? `repair (${agent}): key ${position} in ${variable} failed authentication; remove it from the secret`
    : `repair (${agent}): key ${position} in ${variable} is out of credit or quota`
}

/** Runs one agent call; tests substitute a fake so no real agent ever starts. */
export type CallAgent = (adapter: AgentAdapter, spec: AgentCallSpec) => Promise<AgentResult>

const ADAPTERS: Record<RepairAgent, () => AgentAdapter> = {
  claude: () => claudeAdapter(),
  codex: () => codexAdapter(),
  // Cursor refuses a headless run in a workspace it has not been told to trust.
  // The worktree is this run's own and temporary, and choosing this agent is the consent.
  cursor: () => cursorAdapter({ trustWorkspace: true }),
  pi: () => piAdapter(),
}

/** Host tokens a repair agent must not inherit. Empty overrides the parent's value. */
export const SCRUBBED_ENV: Record<string, string> = {
  GH_TOKEN: '',
  GITHUB_TOKEN: '',
  GH_ENTERPRISE_TOKEN: '',
  GITHUB_ENTERPRISE_TOKEN: '',
}

/**
 * Claude reads `.claude/settings.json` (hooks, permissions, env), `.claude/settings.local.json`
 * and `.mcp.json` from the working directory. `--setting-sources user` drops the project and
 * local sources; an empty strict MCP set drops `.mcp.json`. The other agents have no such flag
 * in agent-call, so for them only the environment is scrubbed.
 */
const CLAUDE_ISOLATION: Pick<AgentCallSpec, 'extraArgs' | 'mcp'> = {
  extraArgs: ['--setting-sources', 'user'],
  mcp: { servers: {}, strict: true },
}

/**
 * The commands a handed-over rebase needs besides reading, as claude's permission rules. Claude
 * runs git's read-only commands (`status`, `diff`, `log`, `show`) without a rule.
 */
const HANDOFF_COMMANDS = ['Bash(git add *)', 'Bash(git rm *)', 'Bash(git rebase --continue)']

/**
 * The agent-call spec for one repair: shared prompt, worktree, timeout, and permission to edit
 * files and, with `req.handoff`, to run `HANDOFF_COMMANDS`. `resume` is the id of the agent
 * session kept from an earlier stop.
 */
export function repairCallSpec(
  req: RepairRequest,
  opts: AgentRepairOptions = {},
  agent?: RepairAgent,
  resume?: string,
): AgentCallSpec {
  return {
    prompt: repairPrompt(req),
    permissions: {
      mode: 'edits',
      ...(req.handoff === undefined ? {} : { allowTools: HANDOFF_COMMANDS }),
    },
    cwd: req.worktree,
    // A repair is one-off; leave no session log behind where the CLI allows it. One that a later
    // stop resumes has to stay on disk.
    session:
      resume !== undefined
        ? { resume }
        : req.session !== undefined
          ? { id: req.session.id }
          : { persist: false },
    // The worktree is the PR branch's own content, which its author controls. Keep credentials
    // out of the agent's environment (an empty value overrides the inherited one), and for
    // claude keep that branch's project settings, hooks and MCP servers from loading. An
    // inherited `GIT_DIR` would make the agent's git act on another repository: unset it.
    env: { ...req.handoff?.env, ...SCRUBBED_ENV },
    unsetEnv: REPOSITORY_VARS,
    ...(agent === 'claude' ? CLAUDE_ISOLATION : {}),
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.timeoutSeconds ? { timeoutMs: opts.timeoutSeconds * 1000 } : {}),
  }
}

/** The call a preset would make, planned and not run: its command line and what was approximated. */
export function planRepair(
  agent: RepairAgent,
  req: RepairRequest,
  opts: AgentRepairOptions = {},
): PlannedCall {
  return planCall(ADAPTERS[agent](), repairCallSpec(req, opts, agent))
}

/** The executable `agent` runs as. */
export function repairBinary(agent: RepairAgent): string {
  return ADAPTERS[agent]().binary
}

/** The last non-empty line of `text`, cut to a note's size. */
function lastLine(text: string): string {
  const line = text.trim().split('\n').at(-1) ?? ''
  return line.length > 300 ? `${line.slice(0, 299)}…` : line
}

/**
 * A `Repair` that runs `agent` on the request. The exit status gives `ok`. The
 * agent's final text gives the note, or why it failed when it said nothing.
 *
 * With `req.session`, the session of a PR's first stop is kept under the id the agent reports,
 * and its later stops resume it. An agent that reports none starts a new session each time, with
 * a notice.
 */
export function agentRepair(
  agent: RepairAgent,
  opts: HeadlessRepairOptions = {},
  call: CallAgent = callAgent,
): Repair {
  // One ring for the run: a key found dead on one repair is not tried on the next.
  const ring = opts.keys === undefined ? repairKeyRing(agent) : opts.keys
  /** The agent's session of each `req.session` that has had one. */
  const kept = new Map<string, string>()
  let saidNoSession = false
  return async (req) => {
    // The host got SIGINT/SIGTERM/SIGHUP and is stopping: agent-call would refuse to start it.
    if (forwardedSignal() !== undefined) return { ok: false, note: `${agent}: interrupted` }
    if (req.handoff !== undefined && !HANDOFF_AGENTS.includes(agent)) {
      return { ok: false, note: `${agent}: cannot be given a rebase to finish` }
    }
    let result: AgentResult
    try {
      const adapter = ADAPTERS[agent]()
      const resume = req.session === undefined ? undefined : kept.get(req.session.id)
      const spec = repairCallSpec(req, opts, agent, resume)
      if (ring === null) {
        result = await call(adapter, spec)
      } else {
        let calls = 0
        const keyed = await callWithKeys(ring, spec, (s) => {
          calls += 1
          // A key that was refused may have used up the id: the next key's session gets its own.
          const again = calls > 1 && s.session?.id !== undefined
          return call(adapter, again ? { ...s, session: { id: randomUUID() } } : s)
        })
        for (const k of keyed.passedOver) {
          opts.notice?.(passedOverNotice(agent, ring.variable, k.position, k.cause))
        }
        // Decide from this call's own last run, not from `exhausted`: a repair running beside
        // this one may retire the key this one just succeeded with.
        const lastRetired = keyed.passedOver.at(-1)?.position === keyed.position
        if (keyed.result === undefined || lastRetired) {
          return { ok: false, note: `${agent}: ${noKeyLeft(ring)}` }
        }
        result = keyed.result
      }
    } catch (e) {
      // agent-call rejects for a call it could not plan or set up (bad spec, temp
      // directory failure); see callAgent's @throws.
      return { ok: false, note: `${agent}: ${e instanceof Error ? e.message : String(e)}` }
    }
    // Signalled during the call: even a clean agent exit must not be committed or pushed.
    if (forwardedSignal() !== undefined) return { ok: false, note: `${agent}: interrupted` }
    const said = lastLine(result.text)
    if (result.ok) {
      if (req.session === undefined) return { ok: true, note: said }
      const session = result.sessionId
      if (session !== undefined) {
        kept.set(req.session.id, session)
        return { ok: true, note: said, session }
      }
      if (!saidNoSession) {
        saidNoSession = true
        opts.notice?.(
          `repair (${agent}): the agent named no session to resume, so each stop gets a new one`,
        )
      }
      return { ok: true, note: said }
    }
    const why = result.error === undefined ? '' : `${result.error.reason}: ${result.error.detail}`
    return { ok: false, note: said === '' ? lastLine(`${agent} ${why}`) : said }
  }
}
