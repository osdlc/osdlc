/**
 * The attended repair modes: the agent's interactive CLI, with the person watching.
 *
 * `interactive` runs it in this terminal with stdio inherited. `terminal` opens it in a detached
 * tmux session through `@osdlc/agent-seat`, the one host that holds a launch until the session
 * ends, and waits. Both give the agent `repairPrompt(req)` as its first message, then return
 * to the executor, which checks the result as it does a headless one (see `Repair` in
 * ports.ts and `tryRepair` in update/execute.ts). A person who quits without a fix gets
 * the same `conflict` or `failed` as a headless repair that gave up.
 *
 * A seat is one session, so it gets one key: when the agent's key variable holds a list
 * (`REPAIR_KEY_VARS`), the first key in it. Trying the next key is left to the person.
 */

import { harnessArgv, makeTmuxHost, tmuxRunSessionName, type Host } from '@osdlc/agent-seat'
import { forwardedSignal, streamRunner } from '@osdlc/command-seam'

import type { Repair } from '../ports.ts'
import { UNSET_REPOSITORY_VARS } from '../update/execute.ts'
import { parseKeyList } from '@osdlc/agent-call'

import { REPAIR_KEY_VARS, SCRUBBED_ENV, repairBinary, type AgentRepairOptions } from './agents.ts'
import type { RepairAgent, RepairMode } from './names.ts'
import { repairPrompt } from './prompt.ts'

/** Runs `binary` with `argv` and inherited stdio; tests substitute a fake. */
export type RunInherited = (
  binary: string,
  argv: string[],
  opts: { cwd: string; timeoutMs?: number; env: Record<string, string | undefined> },
) => number

/**
 * A seat's environment: no host tokens, and none of the variables that pick a repository, so the
 * agent's git works in the update worktree and not in the repository an inherited `GIT_DIR`
 * names.
 */
const SEAT_ENV = { ...SCRUBBED_ENV, ...UNSET_REPOSITORY_VARS }

/**
 * `agent`'s seat environment: {@link SEAT_ENV}, and the first key of its key variable when
 * that holds a list, since the CLI would read the whole list as one key.
 */
export function seatEnv(
  agent: RepairAgent,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const variable = REPAIR_KEY_VARS[agent]
  const first = variable === undefined ? undefined : parseKeyList(env[variable])[0]
  return variable === undefined || first === undefined
    ? SEAT_ENV
    : { ...SEAT_ENV, [variable]: first }
}

const runInherited: RunInherited = (binary, argv, opts) =>
  streamRunner(binary).run(argv, opts).exitCode

/** What the attended modes reach outside the process; tests replace them. */
export interface SeatDeps {
  run?: RunInherited
  /** The host `terminal` mode opens its session on. */
  host?: Host
  /** One line to the person: where to attach. */
  notice?: (line: string) => void
}

/** A `Repair` that puts `agent` in front of the person, in `mode`. */
export function seatRepair(
  agent: RepairAgent,
  mode: Exclude<RepairMode, 'headless'>,
  opts: AgentRepairOptions = {},
  deps: SeatDeps = {},
): Repair {
  const binary = repairBinary(agent)
  const timeoutMs = opts.timeoutSeconds ? opts.timeoutSeconds * 1000 : undefined
  let saidNoSession = false
  return async (req) => {
    if (req.session !== undefined && !saidNoSession) {
      saidNoSession = true
      deps.notice?.(`repair (${agent}): ${mode} mode opens a new session at each stop`)
    }
    if (forwardedSignal() !== undefined) return { ok: false, note: `${agent}: interrupted` }
    const prompt = repairPrompt(req)
    const env = { ...req.handoff?.env, ...seatEnv(agent) }
    const model = opts.model ? { model: opts.model } : {}
    let exitCode: number
    try {
      if (mode === 'interactive') {
        const argv = harnessArgv(agent, binary, prompt, {}, model)
        exitCode = (deps.run ?? runInherited)(binary, argv.slice(1), {
          cwd: req.worktree,
          env,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        })
      } else {
        const host = deps.host ?? makeTmuxHost({})
        if (!host.available() || host.session === undefined) {
          return { ok: false, note: `${agent}: repair.mode terminal needs tmux on PATH` }
        }
        const runId = `pr-update-${req.pr}-${process.pid}`
        deps.notice?.(
          `repair #${req.pr}: attach with \`tmux attach -t ${tmuxRunSessionName(runId)}\``,
        )
        exitCode = host.session({
          cwd: req.worktree,
          harness: agent,
          binary,
          prompt,
          title: `pr-update #${req.pr}`,
          env,
          ...(opts.model ? { model: opts.model } : {}),
          focus: false,
          wait: { runId, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
        }).exitCode
      }
    } catch (e) {
      return { ok: false, note: `${agent}: ${e instanceof Error ? e.message : String(e)}` }
    }
    if (forwardedSignal() !== undefined) return { ok: false, note: `${agent}: interrupted` }
    return exitCode === 0
      ? { ok: true, note: `${agent}: ${mode} session ended` }
      : { ok: false, note: `${agent}: ${mode} session exited ${exitCode}` }
  }
}
