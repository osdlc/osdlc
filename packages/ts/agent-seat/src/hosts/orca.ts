/**
 * Orca (com.stablyai.orca): a terminal tab on `cwd` running a command.
 *
 * Orca knows a worktree by path once its repository is registered, so an
 * unknown-worktree failure is retried after `orca repo add --path <repoRoot>`; any
 * other failure, and a second one, is reported verbatim.
 *
 * `terminal create --json` returns the new terminal's handle, which is
 * remembered against the caller's session id (`./session-panes.ts`); a later
 * request for that session targets that terminal among the worktree's, so two
 * sessions in one worktree reach two terminals. A request without a remembered
 * handle (no id, or a terminal opened before handles were remembered) targets the
 * worktree's one live, writable agent terminal, and none when there are several. `close`,
 * `interrupt` and `retitle` with an id act only on its remembered terminal.
 */

import { existsSync } from 'node:fs'

import {
  failureText,
  ran,
  resolveRunner,
  type CommandResult,
  type CommandRunner,
} from '@osdlc/command-seam'
import { delivery, oneLine, samePath, tempCwd } from '../util.ts'

import {
  errorMessage,
  FOCUSED,
  focusFailure,
  focusMove,
  focusParts,
  noSessionToFocus,
  notFocused,
  onPath,
  supportsPlatform,
  type FindQuery,
  type FoundSession,
  type Host,
  type SendReceipt,
  type SendRequest,
  type SessionListing,
} from '../contract.ts'
import { sessionViaTerminal, type Harness } from '../harness.ts'
import {
  isOrcaHandleStale,
  orcaCloseArgv,
  orcaCreateArgv,
  orcaErrorCode,
  orcaFindArgv,
  orcaFoundSession,
  orcaInterruptArgv,
  orcaListArgv,
  orcaRenameArgv,
  orcaSendArgv,
  orcaSwitchArgv,
  parseOrcaCreatedHandle,
  parseOrcaSendResponse,
  parseOrcaTerminalList,
  parseOrcaTruncatedTotal,
  type OrcaTerminalEntry,
} from './orca-argv.ts'
import {
  boundPane,
  rememberSessionPane,
  rememberedSessionPanes,
  sessionOfPane,
  type SessionPane,
} from './session-panes.ts'
import { registryDirOf, type HostStateOptions } from './registry.ts'

export * from './orca-argv.ts'

/** The CLI the app bundle ships when `orca` is not on PATH. */
export const ORCA_BUNDLED_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'

export function orcaBinary(): string | null {
  if (onPath('orca')) return 'orca'
  return existsSync(ORCA_BUNDLED_CLI) ? ORCA_BUNDLED_CLI : null
}

/**
 * True when Orca answered that no workspace matches the worktree selector: it is running and
 * holds no terminal for that folder (`docs/planning/research/orca.md`, "find").
 */
function isOrcaSelectorNotFound(stdout: string): boolean {
  return orcaErrorCode(stdout) === 'selector_not_found'
}

/**
 * Every terminal of the worktree; a truncated first page is listed again with `--limit` of
 * `totalCount`. Returns [] when the first listing fails; when the full listing fails, is no
 * listing, or is still truncated, the first page's terminals stand (an empty find would always open a duplicate).
 */
function listOrcaTerminals(runner: CommandRunner, cwd: string): OrcaTerminalEntry[] {
  return listOrca(runner, cwd).entries
}

/**
 * {@link listOrcaTerminals} for one worktree, or for every worktree when `cwd` is null, with
 * whether the listing is whole: false when it failed, or stayed truncated. `failed` is the
 * result of a first listing that failed.
 */
function listOrca(
  runner: CommandRunner,
  cwd: string | null,
): { entries: OrcaTerminalEntry[]; complete: boolean; failed?: CommandResult } {
  const argv = (limit?: number): string[] =>
    cwd === null ? orcaListArgv(limit) : orcaFindArgv({ cwd }, limit)
  const opts = { cwd: cwd ?? tempCwd(), timeoutMs: 30_000 }
  const first = runner.run(argv(), opts)
  if (!ran(first)) return { entries: [], complete: false, failed: first }
  const entries = parseOrcaTerminalList(first.stdout)
  const total = parseOrcaTruncatedTotal(first.stdout)
  if (total === null) return { entries: entries ?? [], complete: entries !== null }
  const full = runner.run(argv(total), opts)
  const all = ran(full) ? parseOrcaTerminalList(full.stdout) : null
  if (all !== null && parseOrcaTruncatedTotal(full.stdout) === null) {
    return { entries: all, complete: entries !== null }
  }
  return { entries: entries ?? [], complete: false }
}

/**
 * Listed terminals as results, each placed by {@link orcaFoundSession} and carrying the session
 * it was opened for: the remembered pane with its handle and its worktree.
 * The worktree is compared too, as for a bound request.
 */
function orcaFound(
  entries: OrcaTerminalEntry[],
  cwd: string | null,
  rememberedPanes: () => readonly SessionPane[],
): FoundSession[] {
  if (entries.length === 0) return []
  const remembered = rememberedPanes()
  return entries.map((entry) => {
    const found = orcaFoundSession(entry, cwd)
    const { handle } = found
    const sessionId =
      typeof handle === 'string'
        ? sessionOfPane(remembered, handle, (r) => samePath(r.cwd, found.cwd))
        : null
    return { ...found, sessionId }
  })
}

/**
 * The handle of the terminal for `cwd` to act on, or null. With a remembered handle
 * (`bound`) that is that terminal if Orca still lists it as writable, whether or not it shows
 * an agent there, and nothing otherwise: another session's terminal at the same worktree is not this one's. Without
 * one it is the one live, writable agent terminal on `cwd` (of `harness` when given), or
 * null when there are none or several: delivering into the wrong session is worse than no
 * delivery. Handles change when Orca restarts, so resolve one right before using it.
 */
export function resolveOrcaHandle(
  runner: CommandRunner,
  cwd: string,
  bound: string | null = null,
  harness?: Harness,
): string | null {
  return pickOrcaHandle(listOrcaTerminals(runner, cwd), bound, harness).handle
}

/**
 * {@link resolveOrcaHandle} among terminals already listed, with why none was picked: the
 * bound terminal is gone (`bound-gone`), or `agents` terminals could take the text and that
 * is not exactly one.
 */
function pickOrcaHandle(
  terminals: OrcaTerminalEntry[],
  bound: string | null,
  harness?: Harness,
): { handle: string } | { handle: null; why: 'bound-gone' } | { handle: null; agents: number } {
  if (bound !== null) {
    return terminals.some((t) => t.handle === bound && t.writable)
      ? { handle: bound }
      : { handle: null, why: 'bound-gone' }
  }
  const matches = terminals.filter(
    (t) => t.alive && t.writable && t.handle && (harness === undefined || t.harness === harness),
  )
  const only = matches.length === 1 ? matches[0]?.handle : undefined
  return typeof only === 'string' ? { handle: only } : { handle: null, agents: matches.length }
}

/**
 * Whether a failed `terminal create` says Orca does not know the worktree. The exact
 * wording is not recorded (`docs/planning/research/orca.md`), so this matches any
 * mention of a worktree in its output.
 */
function isOrcaUnknownWorktree(res: { stdout: string; stderr: string }): boolean {
  return /worktree/i.test(res.stderr) || /worktree/i.test(res.stdout)
}

/**
 * The Orca host: opens terminal tabs in Orca through its CLI, found as `orca` on PATH or the app's bundled CLI.
 * darwin only. Remembers the terminal handle of each session under `runtimeDir`/`registryDir` ({@link HostStateOptions}).
 */
export function makeOrcaHost(
  opts: {
    binary?: string | null | undefined
    runner?: CommandRunner | undefined
    /** Registered on an unknown-worktree miss, then the create is retried once. */
    repoRoot?: string | undefined
  } & HostStateOptions,
): Host {
  const binary = () => (opts.binary === undefined ? orcaBinary() : opts.binary)
  const registryDir = registryDirOf('orca', opts)
  const boundHandle = (target: FindQuery): string | null => boundPane(registryDir, target)
  // Calls that must not reach another session (close, interrupt, retitle): a session whose terminal was never remembered (opened
  // before handles were) is left alone rather than acting on whichever agent terminal is first there.
  const runOnBoundTerminal = (query: FindQuery, argv: (handle: string) => string[]): boolean => {
    const bin = binary()
    if (bin === null) return false
    try {
      const bound = boundHandle(query)
      if (query.sessionId !== undefined && bound === null) return false
      const runner = resolveRunner(bin, opts.runner)
      const handle = resolveOrcaHandle(runner, query.cwd, bound)
      if (handle === null) return false
      return runner.run(argv(handle), { cwd: query.cwd, timeoutMs: 30_000 }).exitCode === 0
    } catch {
      return false
    }
  }
  return {
    name: 'orca',
    acksSend: true,
    // Orca sets it in each terminal's shell to the handle `terminal list` reports.
    paneEnv: 'ORCA_TERMINAL_HANDLE',
    // Observed on macOS only; a platform that was not run is left out.
    platforms: ['darwin'],
    available() {
      if (opts.binary === undefined && !supportsPlatform(this)) return false
      return binary() !== null
    },
    terminal(req) {
      const bin = binary()
      if (bin === null) throw new Error(`orca is not on PATH and ${ORCA_BUNDLED_CLI} is absent`)
      // orcaCreateArgv opens a plain shell for an empty argv; the host launches a command, as
      // every other host does, so a session id is never bound to a shell that runs none.
      if (req.argv.length === 0) throw new Error('empty argv')
      const runner = resolveRunner(bin, opts.runner)
      const argv = orcaCreateArgv(req)
      let res = runner.run(argv, { cwd: req.cwd, timeoutMs: 60_000 })
      // Only an unknown worktree is retried. Any other failure, or a create that never exited
      // (timed out, killed), may have opened the terminal already: a second create would start
      // the agent twice.
      if (
        !ran(res) &&
        res.neverExited !== true &&
        opts.repoRoot !== undefined &&
        isOrcaUnknownWorktree(res)
      ) {
        runner.run(['repo', 'add', '--path', opts.repoRoot], { cwd: req.cwd, timeoutMs: 60_000 })
        res = runner.run(argv, { cwd: req.cwd, timeoutMs: 60_000 })
      }
      if (!ran(res)) {
        throw new Error(
          `orca terminal create failed: ${failureText(res)}\n` +
            `If Orca does not know this worktree, open it there first: orca worktree list`,
        )
      }
      const handle = parseOrcaCreatedHandle(res.stdout)
      if (handle !== null && req.sessionId !== undefined) {
        rememberSessionPane(registryDir, req.sessionId, handle, req.cwd)
      }
      // Not `create --focus`: see orcaCreateArgv.
      if (handle !== null && req.focus !== false) {
        runner.run(orcaSwitchArgv(handle), { cwd: req.cwd, timeoutMs: 30_000 })
      }
      return 0
    },
    // Orca's own `terminal create` call carries no session identity of its
    // own to hand back, but `wrapperSession` (`../harness.ts`) can still
    // resolve one independently of Orca, when the harness itself exposes a
    // way to (codex's own rollout-file scan) — see its doc for why
    // claude/cursor/pi currently always come back null regardless of host.
    session: sessionViaTerminal,
    send(req: SendRequest): SendReceipt {
      const bin = binary()
      if (bin === null) return { accepted: false, ack: false }
      const runner = resolveRunner(bin, opts.runner)
      const trySend = () => {
        try {
          const handle = resolveOrcaHandle(runner, req.cwd, boundHandle(req), req.harness)
          if (handle === null) return null
          return runner.run(orcaSendArgv(handle, req.text), { cwd: req.cwd, timeoutMs: 30_000 })
        } catch {
          // The runner throws on text or a cwd it cannot pass at all (a NUL byte); `send` never throws.
          return null
        }
      }
      let res = trySend()
      if (res !== null && isOrcaHandleStale(res.stdout)) res = trySend()
      if (res === null) return { accepted: false, ack: false }
      return ran(res) ? parseOrcaSendResponse(res.stdout) : delivery(res)
    },
    find(query: FindQuery): FoundSession[] {
      const bin = binary()
      if (bin === null) return []
      // A find failure means "nothing found", not an exception, also when the runner throws.
      let found: OrcaTerminalEntry[]
      try {
        found = listOrcaTerminals(resolveRunner(bin, opts.runner), query.cwd)
      } catch {
        return []
      }
      const bound = boundHandle(query)
      const { sessionId, cwd } = query
      if (bound === null || sessionId === undefined) {
        return orcaFound(found, cwd, () => rememberedSessionPanes(registryDir))
      }
      // A terminal found through the query's own record is that session's; only a find by cwd
      // reads the other records.
      return orcaFound(
        found.filter((t) => t.handle === bound),
        cwd,
        () => [{ sessionId, pane: bound, cwd }],
      )
    },
    list(): SessionListing {
      const bin = binary()
      if (bin === null) return { sessions: [], complete: false }
      try {
        const { entries, complete } = listOrca(resolveRunner(bin, opts.runner), null)
        return {
          sessions: orcaFound(entries, null, () => rememberedSessionPanes(registryDir)),
          complete,
        }
      } catch {
        return { sessions: [], complete: false }
      }
    },
    ...focusParts((query, act) => {
      const bin = binary()
      if (bin === null) {
        return notFocused('host-unavailable', 'The orca command was not found.')
      }
      const runner = resolveRunner(bin, opts.runner)
      let listing
      try {
        listing = listOrca(runner, query.cwd)
      } catch (thrown) {
        return notFocused('host-unavailable', errorMessage(thrown))
      }
      const { entries, failed } = listing
      // Orca saying it knows no such worktree is an answer: no terminal is there. Any other
      // failed listing means Orca did not answer, or answered with an error.
      if (failed !== undefined && !isOrcaSelectorNotFound(failed.stdout)) {
        return focusFailure('orca', orcaFindArgv(query), failed, 'host-unavailable')!
      }
      const picked = pickOrcaHandle(entries, boundHandle(query))
      if (picked.handle === null) {
        if ('why' in picked) {
          return noSessionToFocus(
            query,
            `The Orca terminal opened for session '${query.sessionId}' is no longer open.`,
          )
        }
        // Several agent terminals and no binding: none is picked, as for `send`.
        return noSessionToFocus(
          query,
          picked.agents > 1
            ? `${picked.agents} agent terminals are open at ${query.cwd} and none was opened for this session.`
            : undefined,
        )
      }
      if (!act) return FOCUSED
      return focusMove('orca', runner, orcaSwitchArgv(picked.handle), {
        cwd: query.cwd,
        timeoutMs: 30_000,
      })
    }),
    close(query: FindQuery): boolean {
      return runOnBoundTerminal(query, orcaCloseArgv)
    },
    interrupt(query: FindQuery): boolean {
      return runOnBoundTerminal(query, orcaInterruptArgv)
    },
    retitle(query: FindQuery, title: string): boolean {
      const line = oneLine(title)
      return line !== '' && runOnBoundTerminal(query, (handle) => orcaRenameArgv(handle, line))
    },
  }
}
