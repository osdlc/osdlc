/**
 * The Herdr app's command lines and replies, without the host: argv builders and parsers
 * for its core's CLI (`hc`) and its window's (`herdr-app`), for a caller that drives them
 * itself. Published as `@osdlc/agent-seat/herdr-app`. It imports neither zod nor the whole of
 * `@osdlc/detect-harness`, so it loads quickly; `./herdr-app.ts` builds the host on it. They
 * run nothing; only {@link hcSpaceId}, and {@link hcRunArgv} without a `space`, read the disk.
 */

import { ran, type CommandResult } from '@osdlc/command-seam'

import { commandArgv } from '../command-line.ts'
import type { CommandRequest, SendReceipt } from '../contract.ts'
import {
  field,
  isRecord,
  nonEmptyString,
  parseJsonOrNull,
  strOrNull,
  type JsonValue,
} from '../json.ts'
import { realResolve, shortHash } from '../util.ts'

/** The label a terminal carries to name the caller session id it was opened for. */
export const HC_SESSION_LABEL = 'agent-seat.session'

/** The label that puts a terminal in the app's window, in the space with that id. */
const HERDR_SPACE_LABEL = 'herdr.space'

/** Lines of history above the screen `capture` asks for. */
const HC_READ_LINES = 200

/** Seconds `hc interrupt` watches for an effect before it reports. */
export const HC_INTERRUPT_WATCH_SECS = 3

/** One terminal of the core's `terminal.list`, reduced to what the host reads. */
export interface HcTerminal {
  /** The terminal's address (`t7`), never reused by the core. */
  address: string
  /** The folder it was launched in, as given then (not resolved). */
  cwd: string
  /** The current folder of its foreground process, or the launch folder when unknown. */
  foregroundCwd: string
  /** The process in its foreground, or null when the core reports none. */
  pid: number | null
  /** The first word of its foreground process's argv, or null. */
  program: string | null
  /** The app name its program reports with its status (`claude-code`), or null for a program that reports none. */
  app: string | null
  /** The status its program reports (`idle`, `working`, `blocked`, ...), or null. */
  status: string | null
  labels: Record<string, string>
}

/**
 * The space id for a folder the window has no space on: stable for the folder, so every
 * session opened there lands in one space. The window names a new space after the folder.
 * It resolves `cwd` on disk (symlinks included), so it depends on this machine's folders.
 */
export function hcSpaceId(cwd: string): string {
  return `agent-seat-${shortHash(realResolve(cwd), 12)}`
}

/**
 * Argv for `hc run`. Without `space` it reads the disk through {@link hcSpaceId}; with one it
 * is pure, so a test can pin it. `--bg` returns once the terminal exists.
 * `--no-parent` and `--no-notify` matter when the caller itself runs in a core terminal: the
 * session then neither ends with the caller nor types its exit note into it.
 */
export function hcRunArgv(req: CommandRequest, space: string = hcSpaceId(req.cwd)): string[] {
  return [
    'run',
    '--bg',
    '--json',
    '--no-parent',
    '--no-notify',
    '--cwd',
    req.cwd,
    ...(req.sessionId === undefined || req.sessionId === ''
      ? []
      : ['--label', `${HC_SESSION_LABEL}=${req.sessionId}`]),
    '--label',
    `${HERDR_SPACE_LABEL}=${space}`,
    '--',
    ...commandArgv(req),
  ]
}

/** Argv for `hc connect`: the core's API over stdin and stdout, one JSON-RPC message a line. */
export function hcConnectArgv(): string[] {
  return ['connect']
}

/**
 * The `terminal.list` request {@link hcConnectArgv} reads on stdin: every live terminal as a
 * full record. `hc ls --json` prints a summary without labels or the current folder.
 */
export function hcListRequest(): string {
  return `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'terminal.list', params: {} })}\n`
}

/**
 * Argv for `hc send`, which pastes the text and presses Enter. `--` ends the options, so text
 * starting with `-` is text.
 */
export function hcSendArgv(address: string, text: string): string[] {
  return ['send', '--json', '--', address, text]
}

export function hcReadArgv(address: string): string[] {
  return ['read', '--lines', String(HC_READ_LINES), '--', address]
}

/** `hc kill <t>`: ends the terminal's program. Its record stays until {@link hcRmArgv}. */
export function hcKillArgv(address: string): string[] {
  return ['kill', '--json', '--', address]
}

/** `hc rm <t>`: removes a finished terminal's record. */
export function hcRmArgv(address: string): string[] {
  return ['rm', '--json', '--', address]
}

/** `hc interrupt <t>`: presses the program's stop key; the terminal stays open. */
export function hcInterruptArgv(address: string): string[] {
  return ['interrupt', '--json', '--timeout', String(HC_INTERRUPT_WATCH_SECS), '--', address]
}

/** Argv for `herdr-app ls`: the open window's spaces, tabs and terminals. */
export function herdrAppLsArgv(): string[] {
  return ['ls']
}

/**
 * Argv for `herdr-app do <command>` with its arguments as one JSON object, so a value starting
 * with `-` is never read as a flag, and a string that parses as JSON (`123`, `true`) stays a
 * string. A value is any JSON value: `space.new` takes `focus: false` and an `argv` array.
 */
export function herdrAppDoArgv(command: string, args: Record<string, JsonValue>): string[] {
  return ['do', command, JSON.stringify(args)]
}

/** The new terminal's address in `hc run --bg --json` output, or null. */
export function parseHcRunAddress(stdout: string): string | null {
  return nonEmptyString(field(parseJsonOrNull(stdout.trim()), 'address'))
}

/**
 * Parses the reply to {@link hcListRequest}: the live terminals on this machine, or null when
 * the output holds no result (an error reply, or not JSON). A terminal on another machine (its
 * address is `machine/t7`) is left out: its folders are that machine's.
 */
export function parseHcTerminals(stdout: string): HcTerminal[] | null {
  let terminals: unknown
  for (const line of stdout.split('\n')) {
    const reply = parseJsonOrNull(line)
    if (field(reply, 'id') !== 1) continue
    terminals = field(field(reply, 'result'), 'terminals')
  }
  if (!Array.isArray(terminals)) return null
  const out: HcTerminal[] = []
  for (const t of terminals) {
    if (!isRecord(t) || t['state'] !== 'live') continue
    const address = strOrNull(t['address'])
    const cwd = strOrNull(t['cwd'])
    if (address === null || address.includes('/') || cwd === null) continue
    const foreground = t['foreground']
    const argv = field(foreground, 'argv')
    const pid = field(foreground, 'pid')
    const labels: Record<string, string> = {}
    for (const [k, v] of Object.entries(isRecord(t['labels']) ? t['labels'] : {})) {
      if (typeof v === 'string') labels[k] = v
    }
    out.push({
      address,
      cwd,
      foregroundCwd: strOrNull(field(foreground, 'cwd')) ?? cwd,
      pid: typeof pid === 'number' ? pid : null,
      program: Array.isArray(argv) ? strOrNull(argv[0]) : null,
      app: strOrNull(field(t['status'], 'app')),
      status: strOrNull(field(t['status'], 'state')),
      labels,
    })
  }
  return out
}

/**
 * Turns an `hc send` result into a receipt. Exit 0 with `started: true`: the core saw the
 * program start a turn, so `ack`. Exit 0 without it: the text was typed but no turn was seen.
 * A call that never exited may have typed it too. Both are `uncertain`. Any other failure
 * (`blocked`, `finished`, `not_found`) typed nothing.
 */
export function hcSendReceipt(res: CommandResult): SendReceipt {
  if (ran(res)) {
    return field(parseJsonOrNull(res.stdout.trim()), 'started') === true
      ? { accepted: true, ack: true }
      : { accepted: true, ack: false, uncertain: true }
  }
  if (res.neverExited === true) return { accepted: true, ack: false, uncertain: true }
  return { accepted: false, ack: false }
}

/** One space of `herdr-app ls`, reduced to what the host reads. */
export interface HerdrAppSpace {
  id: string
  /** The folder its terminals start in; null when the window reports none. */
  folder: string | null
  /** True for a space on another machine. */
  remote: boolean
  tabs: Array<{ id: string; name: string | null; terminals: string[] }>
}

/** Parses `herdr-app ls`: `spaces[]`, each with its `tabs[]` and their terminals' addresses. */
export function parseHerdrAppSpaces(stdout: string): HerdrAppSpace[] | null {
  const spaces = field(parseJsonOrNull(stdout), 'spaces')
  if (!Array.isArray(spaces)) return null
  const out: HerdrAppSpace[] = []
  for (const space of spaces) {
    const id = strOrNull(field(space, 'id'))
    if (id === null) continue
    const tabs: HerdrAppSpace['tabs'] = []
    for (const tab of asArray(field(space, 'tabs'))) {
      const tabId = strOrNull(field(tab, 'id'))
      if (tabId === null) continue
      const terminals = asArray(field(tab, 'terminals')).flatMap(
        (t) => strOrNull(field(t, 'terminal')) ?? [],
      )
      tabs.push({ id: tabId, name: nonEmptyString(field(tab, 'name')), terminals })
    }
    const machine = field(space, 'machine')
    out.push({
      id,
      folder: strOrNull(field(space, 'folder')),
      remote: machine !== null && machine !== undefined && machine !== '',
      tabs,
    })
  }
  return out
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
