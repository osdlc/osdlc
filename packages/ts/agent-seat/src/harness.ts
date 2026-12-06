/**
 * The harness axis — pure argv-building + naming for whichever coding-agent
 * CLI a host opens a session in.
 *
 * `Harness` is independent of `HostName` (`contract.ts`): every host composes
 * `harnessArgv` to run whichever harness the caller asked for.
 *
 * Not `@osdlc/agent-call`'s planner: that plans HEADLESS calls (`claude -p`,
 * `codex exec`) whose output a program reads. A session is the opposite — a
 * person sits in it — so the argv is the bare CLI with the first message,
 * plus the Claude-only flags in {@link claudeSessionArgv}.
 *
 * This module also carries harness-specific machinery: codex's own on-disk
 * session-index lookup (`codexSessionsDir` et al. — harness-specific, not
 * host-specific, so it belongs on this axis), `wrapperSession`, the one body
 * every wrapper host's `session()` shares ("build argv, run it, best-effort
 * resolve a session id"), and `harnessNativeSend`, a per-harness
 * message-injection mechanism independent of any host (`contract.ts`'s
 * `Host.send` is the host-level counterpart).
 */

import { closeSync, type Dirent, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

import { z } from 'zod'

import {
  CLAUDE_HOOK_EVENTS,
  claudeHookSettings,
  claudeResumeArgv,
  claudeSessionArgv,
  hasInteractiveArgv,
  interactiveArgv,
  type ClaudeLaunchFlags,
  type ClaudeSessionFlags,
  type ModelChoice,
  type PluginSpec,
} from '@osdlc/agent-call'
import { harnessId } from '@osdlc/detect-harness'

import {
  commandString,
  ran,
  resolveRunner,
  shellJoin,
  shellQuote,
  type CommandRunner,
  type EnvOverrides,
} from '@osdlc/command-seam'
import { isRecord, parseJsonOrNull, realResolve, sleepSync, strOrNull, which } from './util.ts'

// `contract.ts` imports only types from this file (`Harness` for
// `SessionRequest.harness`), so the value imported back here makes no runtime cycle.
import {
  SESSION_ID_ENV,
  hostCanWait,
  type CommandRequest,
  type HostName,
  type SendReceipt,
  type SessionRequest,
} from './contract.ts'

/**
 * The coding-agent CLI a session runs, by its tool id: a built-in one
 * (`BUILTIN_HARNESSES` from `@osdlc/detect-harness`, e.g. `claude`) or one a caller declares.
 */
export type Harness = string

/** A tool id: a lowercase letter, then lowercase letters, digits and hyphens. */
const HARNESS_ID_PATTERN = /^[a-z][a-z0-9-]*$/

/**
 * The schema a harness field validates against. A tool id, not a closed list,
 * since a caller may run a tool of its own.
 */
export const HarnessSchema = z
  .string()
  .regex(HARNESS_ID_PATTERN, 'must be a tool id: lowercase letters, digits and hyphens')

/**
 * `value` (what a host reports running in a pane) as a built-in harness id, or null when
 * it names none. An alias or binary name maps to its id (`cursor-agent` → `cursor`), by
 * `harnessId` from `@osdlc/detect-harness`.
 */
export function harnessOrNull(value: unknown): Harness | null {
  return typeof value === 'string' ? (harnessId(value) ?? null) : null
}

/** Whether an interactive argv can be built for `tool`; `@osdlc/agent-call` owns the table. */
export { hasInteractiveArgv }

/**
 * The argv that opens `harness`, run as `binary` (a name on PATH or an
 * absolute path, or a launcher prefix such as `['npx', '-y', 'claude']`
 * whose words lead the argv), interactively with `prompt` as its first
 * message: a thin form of `interactiveArgv` (`@osdlc/agent-call`), which owns
 * each CLI's command line. Throws for a tool with no interactive launch, or a
 * `choice` it has no model or effort flags for.
 *
 * `injected` is the argv a per-launch observation adds (pi's
 * `--session-id` and `-e <extension>`); it sits before the prompt.
 */
export function harnessArgv(
  harness: Harness,
  binary: string | readonly string[],
  prompt: string,
  claude: ClaudeLaunchFlags = {},
  choice: ModelChoice = {},
  injected: readonly string[] = [],
): string[] {
  const bin = typeof binary === 'string' ? [binary] : binary
  if (bin.length === 0 || bin.some((w) => w === '')) {
    throw new Error('harnessArgv needs a binary: a non-empty word, or a list of non-empty words')
  }
  // agent-call takes one binary word; the launcher's remaining words follow it.
  const [first, ...rest] = interactiveArgv(harness, {
    binary: bin[0]!,
    prompt,
    claude,
    choice,
    injected,
  })
  return [first!, ...bin.slice(1), ...rest]
}

/** Session flags only `claude` takes; a caller can store them to resume with the same flags. */
export const ClaudeSessionFlagsSchema = z.object({
  /** Text for `claude --append-system-prompt`. */
  appendSystemPrompt: z.string().optional(),
  /** Session-only plugins (`claude --plugin-dir` / `--settings`). */
  plugins: (
    z.object({
      dirs: z.array(z.string()),
      disable: z.array(z.string()),
    }) satisfies z.ZodType<PluginSpec>
  ).optional(),
  /**
   * The shell command Claude's hooks run (`<caller> hook --harness claude ...`);
   * set, it adds the hook settings of {@link claudeHookSettings} to every launch and
   * resume, since `--settings` is not persisted with the session.
   */
  hookCommand: z.string().optional(),
  /**
   * Tools the session may use without asking, in every turn (`claude --allowedTools`).
   * A headless launch of a skill sets it to the skill's own `allowed-tools`: Claude
   * keeps a skill's grant only for the turn that started the skill, and a session
   * nobody watches has nobody to approve its next tool call.
   */
  allowedTools: z.array(z.string()).optional(),
}) satisfies z.ZodType<ClaudeSessionFlags>

// Fails to compile when agent-call's ClaudeSessionFlags gains a key the stored schema does not parse.
const _schemaCoversFlags: Record<keyof ClaudeSessionFlags, unknown> = ClaudeSessionFlagsSchema.shape
void _schemaCoversFlags
export type { ClaudeLaunchFlags, ClaudeSessionFlags }
export { CLAUDE_HOOK_EVENTS, claudeHookSettings, claudeResumeArgv, claudeSessionArgv }

/**
 * Whether the first word of `binary` (a name on PATH, an absolute path, or a
 * launcher prefix) is on PATH: a synchronous lookup that spawns nothing. Only a
 * PATH hit counts: an installed app bundle (Cursor.app) gives a session nothing
 * to run.
 */
export function harnessAvailable(_harness: Harness, binary: string | readonly string[]): boolean {
  const first = typeof binary === 'string' ? binary : binary[0]
  return first !== undefined && which(first) !== null
}

/** {@link SendReceipt}'s shape, reused here under its own name: both answer "did the message get in", one via a host, one via the harness's own process/daemon directly. */
export type NativeSendResult = SendReceipt

type NativeSendFn = (
  sessionId: string,
  text: string,
  opts: { runner?: CommandRunner | undefined },
) => NativeSendResult

/**
 * `codex queue --thread <id> --message <text>` — the FLAGS are verified (`codex queue --help`-shaped syntax), but
 * whether this actually reaches a session that is CURRENTLY OPEN in a live
 * TUI, versus only queuing for a future `codex resume`, is
 * unresolved — no bundled source to check, no live test run. Through
 * the command seam, `opts.runner` injectable so a test never shells out for
 * real (`cwd: process.cwd()` — `queue` addresses by `--thread <id>`, not by
 * working directory, so any real directory does). `ack` is always
 * false regardless of exit code: a clean exit only proves the daemon
 * ACCEPTED the queue request, never that a live session consumed it — the
 * same honesty `hosts/tmux.ts`'s `send` applies for a different reason (no
 * confirmation mechanism at all, versus this one's confirmed-but-unresolved
 * mechanism).
 */
function codexNativeSend(
  sessionId: string,
  text: string,
  opts: { runner?: CommandRunner | undefined },
): NativeSendResult {
  const runner = resolveRunner('codex', opts.runner)
  const res = runner.run(['queue', '--thread', sessionId, '--message', text], {
    cwd: process.cwd(),
    timeoutMs: 30_000,
  })
  return { accepted: ran(res), ack: false }
}

/**
 * Per-harness native message injection, independent of any host — a caller's
 * "native send" step (`docs/planning/research/orca.md`'s "Recommended
 * shape" section), distinct from `Host.send` (`contract.ts`'s `SendRequest`):
 * this reaches the harness's OWN process/daemon directly, never through
 * whichever terminal happens to host it. Only `codex` gets a real entry here
 * — every other harness is simply ABSENT from this map, meaning "no known
 * native-send mechanism," not "not implemented yet": `claude` has no way to
 * inject into a running session at all (it has its own separate `--bg`/`attach` background-session mechanism
 * instead, unrelated to sending into an interactive one); `cursor`'s
 * published docs describe no such surface; `pi`'s only send-like channel,
 * `--mode rpc`, requires the dispatcher to have spawned and held that
 * process's own stdin from the very start — not a way to reach an already-running independent `pi` TUI process, and
 * building that headless-RPC surface is out of scope here besides.
 *
 * Deciding when to PREFER native-send over host `send` is left to the caller;
 * `harnessNativeSend` just needs to exist and be callable.
 */
const NATIVE_SEND: Partial<Record<Harness, NativeSendFn>> = {
  codex: codexNativeSend,
}

/** `NATIVE_SEND[harness]`, called if present; `null` — not a thrown error — when the harness has no known native-send mechanism at all (see the map's own doc for which). */
export function harnessNativeSend(
  harness: Harness,
  sessionId: string,
  text: string,
  opts: { runner?: CommandRunner | undefined } = {},
): NativeSendResult | null {
  const fn = Object.hasOwn(NATIVE_SEND, harness) ? NATIVE_SEND[harness] : undefined
  return fn === undefined ? null : fn(sessionId, text, opts)
}

/** `~/.codex/sessions` (or under an injected `codexHome`, for tests). */
export function codexSessionsDir(codexHome?: string): string {
  return join(codexHome ?? join(homedir(), '.codex'), 'sessions')
}

/**
 * Recursively finds every `rollout-*.jsonl` file under `dir`. Missing/
 * unreadable dirs yield `[]`. Exported so a caller that needs the transcript
 * path can reuse this walk; {@link findCodexSessionId} returns only the id.
 */
export function walkRolloutFiles(dir: string): string[] {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const files: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...walkRolloutFiles(full))
    } else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) {
      files.push(full)
    }
  }
  return files
}

/** The `cwd`/session-id pair recorded in a rollout file's first (`session_meta`) line, or null if unparsable. */
export function parseRolloutMeta(firstLine: string): { cwd: string; sessionId: string } | null {
  const parsed = parseJsonOrNull(firstLine.trim())
  const payload = isRecord(parsed) ? parsed['payload'] : null
  if (!isRecord(payload)) return null
  const cwd = strOrNull(payload['cwd'])
  const sessionId = strOrNull(payload['session_id']) ?? strOrNull(payload['id'])
  return cwd === null || sessionId === null ? null : { cwd, sessionId }
}

/**
 * How far before the launch instant a rollout's creation may fall and still
 * count as this launch's: the file name has one-second resolution, and file
 * timestamps come from a coarser clock than `Date.now()`, so a file created
 * just after the launch can read a little before it.
 */
export const ROLLOUT_CREATED_MARGIN_MS = 2_000

const ROLLOUT_NAME_TIME = /^rollout-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-/

/**
 * How far a rollout's name time can sit from its real creation instant: codex
 * stamps the name from its own local clock, and two UTC offsets differ by at
 * most 26 hours (UTC-12 to UTC+14).
 */
const ROLLOUT_NAME_ZONE_SLACK_MS = 26 * 3_600_000

/**
 * The instant in a rollout file name, `rollout-<YYYY-MM-DDTHH-MM-SS>-<uuid>.jsonl`,
 * or null when the name has none. Read as LOCAL time: codex stamps the name
 * (and the `yyyy/mm/dd` buckets) from its local clock, so this is exact only
 * when codex ran in the same time zone as this process.
 */
export function rolloutNameTimeMs(path: string): number | null {
  const m = ROLLOUT_NAME_TIME.exec(basename(path))
  if (m === null) return null
  const fields = m.slice(1)
  const [y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0] = fields.map(Number)
  const date = new Date(y, mo - 1, d, h, mi, s)
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  const back = [
    pad(date.getFullYear(), 4),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ]
  // `Date` rolls an out-of-range field over (month 13, hour 25); such a name has no instant.
  return back.join('-') === fields.join('-') ? date.getTime() : null
}

/**
 * When a rollout file was created: its birthtime when the file system records
 * one (a birthtime of 0 means it does not), else the time in its name, else its
 * mtime. The name is read in this process's time zone ({@link rolloutNameTimeMs}),
 * so it is off by the zone difference when codex ran elsewhere; a name time
 * later than the file's last write (beyond the margin) cannot be right and
 * falls through to the mtime.
 */
export function rolloutCreatedMs(
  path: string,
  stats: { birthtimeMs: number; mtimeMs: number },
): number {
  if (stats.birthtimeMs > 0) return stats.birthtimeMs
  const named = rolloutNameTimeMs(path)
  return named !== null && named <= stats.mtimeMs + ROLLOUT_CREATED_MARGIN_MS
    ? named
    : stats.mtimeMs
}

/** Whether two paths name the same place once symlinks are resolved. */
function samePlace(a: string, b: string): boolean {
  return a === b || realResolve(a) === realResolve(b)
}

/**
 * The session id of the newest candidate (by creation instant) created no more
 * than {@link ROLLOUT_CREATED_MARGIN_MS} before `sinceMs` whose rollout `cwd`
 * names the same directory as `opts.cwd` (compared as real paths, so a cwd
 * reached through a symlink matches), or null when none qualifies. Takes
 * canned candidates, so a test needs no rollout files.
 */
export function newestRolloutSessionIdSince(
  candidates: { firstLine: string; createdMs: number }[],
  opts: { sinceMs: number; cwd: string },
): string | null {
  const cutoff = opts.sinceMs - ROLLOUT_CREATED_MARGIN_MS
  let best: { sessionId: string; createdMs: number } | null = null
  for (const c of candidates) {
    if (c.createdMs < cutoff) continue
    const meta = parseRolloutMeta(c.firstLine)
    if (meta === null || !samePlace(meta.cwd, opts.cwd)) continue
    if (best === null || c.createdMs > best.createdMs)
      best = { sessionId: meta.sessionId, createdMs: c.createdMs }
  }
  return best?.sessionId ?? null
}

/** The first line of the file at `path` (without its `\n`), read no further than it. */
function readFirstLine(path: string): string {
  const fd = openSync(path, 'r')
  try {
    let buf = Buffer.alloc(4096)
    let len = 0
    for (;;) {
      const n = readSync(fd, buf, len, buf.length - len, len)
      const end = buf.indexOf(0x0a, len)
      len += n
      if (end !== -1 && end < len) return buf.toString('utf-8', 0, end)
      if (n === 0) return buf.toString('utf-8', 0, len)
      if (len === buf.length) buf = Buffer.concat([buf, Buffer.alloc(buf.length)])
    }
  } finally {
    closeSync(fd)
  }
}

/** How long, and with which clock, a session-id lookup keeps looking for a file not written yet. */
export interface SessionIdWaitOptions {
  /** How long to keep looking, ms; 0 (the default) looks once. */
  waitMs?: number | undefined
  /** Pause between looks, ms; default 250. */
  pollMs?: number | undefined
  /** Blocks for the given ms; default `sleepSync`. */
  sleep?: ((ms: number) => void) | undefined
  /** The clock, ms; default `Date.now`. */
  now?: (() => number) | undefined
  /** Codex's home directory; default `~/.codex`. */
  codexHome?: string | undefined
}

/**
 * The `yyyy/mm/dd` folders under `sessionsDir` a rollout created between
 * `fromMs` and `toMs` can sit in. codex names a folder by its own local date,
 * which can differ from this process's by up to {@link ROLLOUT_NAME_ZONE_SLACK_MS},
 * so the range is widened by that much on each side (one or two days).
 */
export function rolloutDayDirs(sessionsDir: string, fromMs: number, toMs: number): string[] {
  const from = new Date(fromMs - ROLLOUT_NAME_ZONE_SLACK_MS)
  const to = new Date(toMs + ROLLOUT_NAME_ZONE_SLACK_MS)
  const last = new Date(to.getFullYear(), to.getMonth(), to.getDate()).getTime()
  const pad = (n: number) => String(n).padStart(2, '0')
  const dirs: string[] = []
  for (
    let day = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    day.getTime() <= last;
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)
  ) {
    dirs.push(
      join(sessionsDir, String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate())),
    )
  }
  return dirs
}

/**
 * The codex session started in `cwd` at or after `sinceMs`
 * ({@link newestRolloutSessionIdSince}), or null.
 *
 * Reads codex's own on-disk session index. `~/.codex/session_index.jsonl` is
 * NOT used: it only records threads that were given a name. Instead this scans
 * the rollout files, `~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl`, in
 * the date folders from the launch through now ({@link rolloutDayDirs}), for
 * the session created at or after the launch whose first line, a
 * `session_meta` record
 * (`{"type":"session_meta","payload":{"session_id":"<uuid>","cwd":"<path>",…}}`),
 * names `cwd`. The cwds are compared as real paths: codex records its
 * process's directory with symlinks resolved.
 *
 * Selection is by the rollout's creation instant ({@link rolloutCreatedMs}),
 * not its mtime: another codex session in the same cwd keeps appending to its
 * own rollout, so its mtime would pass a launch-time cutoff. This is still
 * best-effort: two codex sessions launched from the same cwd within a couple of
 * seconds of each other (or one launched in that cwd while a waiting host holds
 * ours) can be mistaken for each other. No local signal tells them apart.
 *
 * With `waitMs`, keeps looking that long for a rollout file codex has not
 * written yet; a file ruled out once (created too early, or another cwd) is not
 * read again. `listFiles` and `codexHome` are injectable so a test needs no
 * real `~/.codex/`.
 */
export function findCodexSessionId(
  sinceMs: number,
  cwd: string,
  opts: { listFiles?: (() => string[]) | undefined } & SessionIdWaitOptions = {},
): string | null {
  const now = opts.now ?? Date.now
  const listFiles =
    opts.listFiles ??
    (() =>
      rolloutDayDirs(codexSessionsDir(opts.codexHome), sinceMs, now()).flatMap(walkRolloutFiles))
  const cutoff = sinceMs - ROLLOUT_CREATED_MARGIN_MS
  const realCwd = realResolve(cwd)
  const ruledOut = new Set<string>()
  const look = (): string | null => {
    const candidates: { firstLine: string; createdMs: number }[] = []
    for (const path of listFiles()) {
      if (ruledOut.has(path)) continue
      // The name time can be off by a time-zone difference (`rolloutCreatedMs`), so
      // only a name earlier than that rules the file out unread.
      const named = rolloutNameTimeMs(path)
      if (named !== null && named < cutoff - ROLLOUT_NAME_ZONE_SLACK_MS) {
        ruledOut.add(path)
        continue
      }
      try {
        const createdMs = rolloutCreatedMs(path, statSync(path))
        if (createdMs < cutoff) {
          ruledOut.add(path)
          continue
        }
        const firstLine = readFirstLine(path)
        // A first line not yet complete parses as null and is read again on the next look.
        const meta = parseRolloutMeta(firstLine)
        if (meta !== null && !samePlace(meta.cwd, realCwd)) ruledOut.add(path)
        else candidates.push({ firstLine, createdMs })
      } catch {
        // Raced away (deleted) or unreadable — skip, not fatal.
      }
    }
    return newestRolloutSessionIdSince(candidates, { sinceMs, cwd: realCwd })
  }
  return pollFor(look, opts)
}

/** `look()` until it gives a value or `opts.waitMs` runs out; null then. */
function pollFor<T>(look: () => T | null, opts: SessionIdWaitOptions): T | null {
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? sleepSync
  const pollMs = opts.pollMs ?? 250
  const deadline = now() + (opts.waitMs ?? 0)
  for (;;) {
    const found = look()
    if (found !== null) return found
    const left = deadline - now()
    if (left <= 0) return null
    sleep(Math.min(pollMs, left))
  }
}

/** A harness-specific, best-effort post-launch session-id lookup. */
type SessionIdResolver = (sinceMs: number, cwd: string, wait: SessionIdWaitOptions) => string | null

/**
 * Only `codex` has a resolver. `claude` needs none: a caller presets the
 * session id with `claude --session-id` (`ClaudeLaunchFlags.harnessSessionId`)
 * and so knows it already. `cursor` has no local session index or rollout file
 * to look an id up in.
 */
const SESSION_ID_RESOLVERS: Partial<Record<Harness, SessionIdResolver>> = {
  codex: findCodexSessionId,
}

/** How long {@link wrapperSession} waits for the agent to record its session after a host returned early. */
export const SESSION_ID_WAIT_MS = 3_000

/**
 * `argv` carrying `env`, so the vars reach the process whatever terminal runs it.
 * POSIX: prefixed with `env [-u K ...] [K=V ...]`. win32 has no `env`, so the
 * argv becomes a `powershell -Command` that sets (`$env:K='V'`) or clears
 * (`Remove-Item Env:K`) each variable and then runs the original command.
 *
 * Windows limits (not run on Windows): `powershell` is Windows PowerShell 5.1,
 * which passes an argument containing `"` to a native program without escaping
 * it (the program sees it split, or with the quotes gone) and drops an empty
 * argument; and `-Command` turns the program's exit code into 0 or 1. Every
 * word of the command is single-quoted, even one that needs no quoting: Windows
 * PowerShell 5.1 drops a bare `--` (the guard `harnessArgv` puts before the
 * prompt) and splits a bare `-name.value`, which a quoted word avoids.
 *
 * @throws Error if a variable name is not a plain identifier.
 */
export function withEnv(
  argv: string[],
  env: EnvOverrides | undefined,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const entries = Object.entries(env ?? {})
  if (entries.length === 0) return argv
  if (platform === 'win32') {
    for (const [k] of entries) assertEnvName(k)
    const sets = entries.map(([k, v]) =>
      v === undefined
        ? `Remove-Item -ErrorAction SilentlyContinue ${powershellLiteral(`Env:${k}`)}`
        : `$env:${k} = ${powershellLiteral(v)}`,
    )
    return [
      'powershell',
      '-NoProfile',
      '-Command',
      `${sets.join('; ')}; & ${argv.map(powershellLiteral).join(' ')}`,
    ]
  }
  const unset: string[] = []
  const pairs: string[] = []
  for (const [k, v] of entries) {
    assertEnvName(k)
    if (v === undefined) unset.push('-u', k)
    else pairs.push(`${k}=${v}`)
  }
  return ['env', ...unset, ...pairs, ...argv]
}

/**
 * Throws unless `name` is a plain identifier. PowerShell takes the name unquoted, `env`
 * misreads a name holding `=` or starting with `-`, and a shell treats `K=V` as an
 * assignment only when `K` is an identifier.
 */
function assertEnvName(name: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    throw new Error(`invalid environment variable name: ${name}`)
}

/**
 * `argv` as one command line with `env` as a plain POSIX assignment prefix
 * (`K=V cmd`), for typing into an interactive shell. Unlike `env K=V cmd` (see
 * {@link withEnv}) the shell resolves the command itself, so a shell function or alias
 * still runs. It is a string, not an argv: `commandString` quotes a first word that
 * holds `=`, so an argv cannot carry the prefix.
 *
 * On win32 there is no such prefix, so the line is `commandString(withEnv(argv, env, 'win32'))`.
 *
 * @throws RangeError if argv is empty; Error if a value is `undefined` (a prefix cannot
 * unset) or a name is not a plain identifier.
 *
 * @example
 * envPrefixLine(['a', 'x y'], { K: 'v w' }, 'linux') // K='v w' a 'x y'
 */
export function envPrefixLine(
  argv: string[],
  env: EnvOverrides | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  if (argv.length === 0) throw new RangeError('argv must not be empty')
  if (platform === 'win32') {
    return commandString(withEnv(argv, env, platform), { platform })
  }
  const entries = Object.entries(env ?? {})
  for (const [k, v] of entries) {
    assertEnvName(k)
    if (v === undefined)
      throw new Error(`cannot unset ${k} in an assignment prefix: use withEnv for \`env -u\``)
  }
  const assigns = entries.map(([k, v]) => `${k}=${shellQuote(v!)}`)
  return [...assigns, shellJoin(argv)].join(' ')
}

/**
 * `req.argv` under `req.env`: what a host runs for a {@link CommandRequest}. With a
 * `req.sessionId`, on POSIX, the env also sets {@link SESSION_ID_ENV} to it, unless `req.env`
 * names that variable itself. Windows gets no such variable: one alone would put a command that
 * had no env behind PowerShell (see {@link withEnv}).
 *
 * @throws Error if `req.argv` is empty, even when `req.env` is set.
 */
export function commandArgv(
  req: Pick<CommandRequest, 'argv' | 'env' | 'sessionId'>,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (req.argv.length === 0) throw new Error('empty argv')
  // `req.env` is spread last, so the caller's own value for the name wins.
  return withEnv(req.argv, { ...sessionEnv(req, platform), ...req.env }, platform)
}

/** The variable that tells a session its id ({@link SESSION_ID_ENV}); none on Windows or without an id. */
function sessionEnv(
  req: Pick<CommandRequest, 'sessionId'>,
  platform: NodeJS.Platform,
): Record<string, string> {
  return req.sessionId === undefined || platform === 'win32'
    ? {}
    : { [SESSION_ID_ENV]: req.sessionId }
}

/**
 * {@link commandArgv} as one line for a host that types the command into the person's shell
 * (Orca, cmux, otty, herdr, a new window). The session id goes in a plain `K=V` prefix
 * ({@link envPrefixLine}), not under `env`: the shell still resolves the command itself, so a
 * harness that is a shell alias or function runs. `req.env` stays under `env`, as before, and
 * so wins over the prefix.
 *
 * @throws Error if `req.argv` is empty.
 *
 * @example
 * commandLine({ argv: ['claude', 'hi'], sessionId: 'pr 7' }, 'linux') // AGENT_SEAT_SESSION_ID='pr 7' claude hi
 */
export function commandLine(
  req: Pick<CommandRequest, 'argv' | 'env' | 'sessionId'>,
  platform: NodeJS.Platform = process.platform,
): string {
  if (req.argv.length === 0) throw new Error('empty argv')
  return envPrefixLine(withEnv(req.argv, req.env, platform), sessionEnv(req, platform), platform)
}

/** `word` as a single-quoted PowerShell literal, each single quote (typographic ones too) doubled. */
function powershellLiteral(word: string): string {
  return `'${word.replace(/['‘’‚‛]/g, (q) => q + q)}'`
}

/**
 * The shared body of every wrapper host's `session()`: build `harnessArgv`
 * under `req.env`, run it, best-effort resolve a session id.
 *
 * Most hosts return as soon as the pane exists, before the agent has recorded
 * its session, so after a clean launch the lookup keeps trying for
 * `opts.waitMs` (default {@link SESSION_ID_WAIT_MS}). With `opts.hostWaited`
 * (the host held the launch until the agent exited) it looks once.
 *
 * @param terminal The calling host's own `terminal()`, which opens its
 *   terminal or workspace.
 */
export function wrapperSession(
  terminal: (req: CommandRequest) => number,
  req: SessionRequest,
  opts: SessionIdWaitOptions & { hostWaited?: boolean | undefined } = {},
): { exitCode: number; harnessSessionId: string | null } {
  const sinceMs = (opts.now ?? Date.now)()
  const argv = [
    ...(req.wrap ?? []),
    ...harnessArgv(req.harness, req.binary, req.prompt, req, req, req.injectedArgv),
  ]
  const exitCode = terminal({
    cwd: req.cwd,
    argv: withEnv(argv, req.env),
    title: req.title,
    sessionId: req.sessionId,
    ...(req.wait !== undefined ? { wait: req.wait } : {}),
    ...(req.focus !== undefined ? { focus: req.focus } : {}),
  })
  const resolver = Object.hasOwn(SESSION_ID_RESOLVERS, req.harness)
    ? SESSION_ID_RESOLVERS[req.harness]
    : undefined
  if (resolver === undefined) return { exitCode, harnessSessionId: null }
  // A failed launch started no agent, and a held one has written its file: look once.
  const waitMs =
    exitCode !== 0 || opts.hostWaited === true ? 0 : (opts.waitMs ?? SESSION_ID_WAIT_MS)
  return { exitCode, harnessSessionId: resolver(sinceMs, req.cwd, { ...opts, waitMs }) }
}

/**
 * The `session` part of a host whose `terminal` part opens the harness: assign
 * it as `session: sessionViaTerminal`. `this` is the host the part is called on,
 * so the host's own `terminal` runs; a host that has none throws rather than
 * start nothing. A host honouring `req.wait` returns only once the agent
 * exited, so the session-id lookup does not wait.
 */
export function sessionViaTerminal(
  this: { name?: HostName; terminal?: (req: CommandRequest) => number },
  req: SessionRequest,
): { exitCode: number; harnessSessionId: string | null } {
  const terminal = this.terminal
  if (terminal === undefined) throw new Error('host has no terminal part to open a session with')
  const hostWaited = req.wait !== undefined && this.name !== undefined && hostCanWait(this.name)
  return wrapperSession((r) => terminal.call(this, r), req, { hostWaited })
}
