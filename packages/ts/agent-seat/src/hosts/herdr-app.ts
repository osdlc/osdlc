/**
 * The Herdr desktop app: a terminal in herdr-core running a command, shown as a tab in the
 * app's window. Behaviour follows `docs/planning/research/herdr-app.md` (hc 0.1.23 and
 * herdr-app 0.1.20, driven live). The older terminal multiplexer is `./herdr.ts`; the two do
 * not share terminals.
 *
 * Two CLIs. `hc` (herdr-core) runs the terminals and keeps them alive when the window closes;
 * every part but `focus` goes through it. `herdr-app` talks to the open window and is only
 * used to name a new tab and to bring a terminal forward. It is never run bare, which would
 * open or raise the window.
 *
 * Any `hc` command starts a core when none is running. `terminal` and `session` let it: a launch
 * needs one. Every other part first checks for the core's socket ({@link hcCoreState}) and
 * reports "nothing there" without running `hc` when it finds none.
 *
 * A terminal carries labels, kept by the core. A launch with a caller session id sets
 * {@link HC_SESSION_LABEL} to it, and later requests for that session target the terminal
 * carrying the label, so the host keeps no file of its own. `herdr.space` puts the terminal in
 * the window, in the space the window already has on the folder or one named after it.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'

import {
  failureText,
  ran,
  resolveRunner,
  type CommandResult,
  type CommandRunOptions,
  type CommandRunner,
} from '@osdlc/command-seam'
import {
  field,
  isRecord,
  nonEmptyString,
  parseJsonOrNull,
  realResolve,
  samePath,
  shortHash,
  sleepSync,
  strOrNull,
} from '../util.ts'

import {
  FOCUSED,
  focusFailure,
  focusParts,
  focusReader,
  noSessionToFocus,
  notFocused,
  onPath,
  quietRead,
  quietRun,
  supportsPlatform,
  type CommandRequest,
  type FindQuery,
  type FoundSession,
  type Host,
  type HostRead,
  type SendReceipt,
  type SendRequest,
  type SessionListing,
} from '../contract.ts'
import { commandArgv, harnessOrNull, sessionViaTerminal, type Harness } from '../harness.ts'

/** The label a terminal carries to name the caller session id it was opened for. */
export const HC_SESSION_LABEL = 'agent-seat.session'

/** The label that puts a terminal in the app's window, in the space with that id. */
const HERDR_SPACE_LABEL = 'herdr.space'

/** Lines of history above the screen `capture` asks for. */
const HC_READ_LINES = 200

/** Seconds `hc interrupt` watches for an effect before it reports. */
const HC_INTERRUPT_WATCH_SECS = 3

/**
 * Milliseconds a `send` may take: `hc send` holds the text while a person has an unfinished
 * draft in the terminal, up to 60 seconds after their last key.
 */
const HC_SEND_TIMEOUT_MS = 75_000

/** How often, and how many times, a launch looks for its new tab in the window. */
const ADOPT_POLL_MS = 250
const ADOPT_POLLS = 8

/** Milliseconds one `herdr-app` call may take; the window answers in well under a second. */
const WINDOW_TIMEOUT_MS = 5_000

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
 */
export function hcSpaceId(cwd: string): string {
  return `agent-seat-${shortHash(realResolve(cwd), 12)}`
}

/**
 * Argv for `hc run` — pure, so a test can pin it. `--bg` returns once the terminal exists.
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
 * with `-` is never read as a flag.
 */
export function herdrAppDoArgv(command: string, args: Record<string, string>): string[] {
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
    const labels: Record<string, string> = {}
    for (const [k, v] of Object.entries(isRecord(t['labels']) ? t['labels'] : {})) {
      if (typeof v === 'string') labels[k] = v
    }
    out.push({
      address,
      cwd,
      foregroundCwd: strOrNull(field(foreground, 'cwd')) ?? cwd,
      pid:
        typeof field(foreground, 'pid') === 'number' ? (field(foreground, 'pid') as number) : null,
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
interface WindowSpace {
  id: string
  /** The folder its terminals start in; null when the window reports none. */
  folder: string | null
  /** True for a space on another machine. */
  remote: boolean
  tabs: Array<{ id: string; name: string | null; terminals: string[] }>
}

/** Parses `herdr-app ls`: `spaces[]`, each with its `tabs[]` and their terminals' addresses. */
export function parseHerdrAppSpaces(stdout: string): WindowSpace[] | null {
  const spaces = field(parseJsonOrNull(stdout), 'spaces')
  if (!Array.isArray(spaces)) return null
  const out: WindowSpace[] = []
  for (const space of spaces) {
    const id = strOrNull(field(space, 'id'))
    if (id === null) continue
    const tabs: WindowSpace['tabs'] = []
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

/**
 * Where the core's socket can be, most specific first: `HC_SOCKET`, else the `socket` setting
 * of `config.toml`, else the session's socket under the runtime directory and under the state
 * directory. Null when it cannot be told: an explicit path that is not absolute (`hc` resolves
 * it its own way), or a `socket` setting this reader cannot follow. Observed on macOS for all
 * but `/run/user/<uid>`, which is docs-only (Linux).
 */
export function hcSocketCandidates(
  session: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string[] | null {
  const set = (name: string): string | null => nonEmptyString(env[name])
  const home = set('HOME') ?? homedir()
  const explicit =
    set('HC_SOCKET') ?? configuredSocket(set('XDG_CONFIG_HOME') ?? join(home, '.config'))
  if (explicit !== undefined) return explicit !== null && isAbsolute(explicit) ? [explicit] : null
  const name = session ?? set('HC_SESSION') ?? 'default'
  const runtime = set('XDG_RUNTIME_DIR')
  const uid = process.getuid?.()
  return [
    ...(runtime === null ? [] : [join(runtime, 'herdr-core', `${name}.sock`)]),
    ...(uid === undefined ? [] : [join('/run/user', String(uid), 'herdr-core', `${name}.sock`)]),
    join(
      set('XDG_STATE_HOME') ?? join(home, '.local', 'state'),
      'herdr-core',
      name,
      `${name}.sock`,
    ),
  ]
}

/**
 * The top-level `socket = "..."` of herdr-core's `config.toml` under `configHome`: its value,
 * undefined when the file sets none, or null when it sets one in a form not read here (an
 * escape, a multi-line string).
 */
function configuredSocket(configHome: string): string | null | undefined {
  let text: string
  try {
    text = readFileSync(join(configHome, 'herdr-core', 'config.toml'), 'utf8')
  } catch {
    return undefined
  }
  // Top-level keys come before the first table header.
  const top = text.split(/^\s*\[/m)[0] ?? ''
  if (!/^\s*socket\s*=/m.test(top)) return undefined
  const match = /^\s*socket\s*=\s*(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$/m.exec(top)
  return match?.[1] ?? match?.[2] ?? null
}

/** Whether a herdr-core runs: it does, it does not, or this host cannot tell. */
export type HcCoreState = 'running' | 'stopped' | 'unknown'

/**
 * Whether a herdr-core is running, read from its socket file without running `hc` (which would
 * start one). `running`: one of {@link hcSocketCandidates} exists. `stopped`: none does, on
 * macOS, where the paths were observed; a clean stop removes the socket. `unknown`: none does,
 * and either the path could not be told or the platform's paths come from the documentation
 * only, so a core may be running somewhere this did not look. A core that crashed can leave
 * its socket; that reads as `running`, and the next `hc` call then starts one.
 */
export function hcCoreState(
  session: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): HcCoreState {
  const candidates = hcSocketCandidates(session, env)
  if (candidates?.some((path) => existsSync(path)) === true) return 'running'
  return candidates !== null && platform === 'darwin' ? 'stopped' : 'unknown'
}

/**
 * The Herdr desktop app host: runs terminals in herdr-core through `hc`, which must be on PATH,
 * and drives the open window through `herdr-app` when that is on PATH too. darwin and linux.
 * Keeps no state of its own; the core keeps each terminal's labels.
 */
export function makeHerdrAppHost(
  opts: {
    /** Runs `hc`. */
    runner?: CommandRunner | undefined
    /** Runs `herdr-app`. */
    appRunner?: CommandRunner | undefined
    available?: (() => boolean) | undefined
    /** Whether the window can be driven; default: `herdr-app` is on PATH. */
    appAvailable?: (() => boolean) | undefined
    /** A named core (`HC_SESSION`); defaults to hc's own choice (the variable, else `default`). */
    session?: string | undefined
    /** Replaces the socket check ({@link hcCoreState}). */
    coreState?: (() => HcCoreState) | undefined
    /** The pause between looks for a new tab; tests replace it. */
    sleep?: ((ms: number) => void) | undefined
  } = {},
): Host {
  const sleep = opts.sleep ?? sleepSync
  const hc = (): CommandRunner => resolveRunner('hc', opts.runner)
  const app = (): CommandRunner => resolveRunner('herdr-app', opts.appRunner)
  const coreState = opts.coreState ?? (() => hcCoreState(opts.session))
  const appAvailable = opts.appAvailable ?? (() => onPath('herdr-app'))
  const windowRun = { cwd: tmpdir(), timeoutMs: WINDOW_TIMEOUT_MS }

  /**
   * Run options for `hc`, selecting the named core when one is configured. `hc` runs from the
   * temp directory, not the request's cwd: a launch names its folder with `--cwd`, and a session
   * whose folder was removed can still be found and closed.
   */
  const hcRun = (timeoutMs: number, input?: string): CommandRunOptions => ({
    cwd: tmpdir(),
    timeoutMs,
    ...(input === undefined ? {} : { input }),
    ...(opts.session === undefined ? {} : { env: { HC_SESSION: opts.session } }),
  })

  /** The window's spaces, or null when no window answers. Never throws. */
  const windowSpaces = (read: HostRead = quietRead(app())): WindowSpace[] | null => {
    const out = read(herdrAppLsArgv(), windowRun)
    return out === null ? null : parseHerdrAppSpaces(out)
  }

  /** The tab of the window that holds the terminal at `address`. */
  const tabOf = (spaces: WindowSpace[], address: string): WindowSpace['tabs'][number] | undefined =>
    spaces.flatMap((s) => s.tabs).find((t) => t.terminals.includes(address))

  /** Runs one window command; false when it failed or no window answers. Never throws. */
  const windowDo = (command: string, args: Record<string, string>): boolean =>
    quietRun(app(), herdrAppDoArgv(command, args), windowRun) !== null

  /**
   * Every live terminal on this machine, newest first, or null when the core could not be
   * read. Runs `hc`, so only for a core that is running.
   */
  const readTerminals = (read: HostRead = quietRead(hc())): HcTerminal[] | null => {
    const out = read(hcConnectArgv(), hcRun(10_000, hcListRequest()))
    // The core lists in the order it started them.
    return out === null ? null : (parseHcTerminals(out)?.reverse() ?? null)
  }

  /** The terminals a part may act on: none without a running core, and `hc` is not run. */
  const terminals = (): HcTerminal[] => (coreState() === 'running' ? (readTerminals() ?? []) : [])

  const sessionOf = (t: HcTerminal): string | null => t.labels[HC_SESSION_LABEL] ?? null

  /** Whether a program in the terminal reports a status, which only an agent does. */
  const reports = (t: HcTerminal): boolean => t.status !== null

  const harnessOf = (t: HcTerminal): Harness | null =>
    harnessOrNull(t.app) ?? (t.program === null ? null : harnessOrNull(basename(t.program)))

  /**
   * The terminals a request addresses, newest first: those labelled with its session id, else
   * those at its cwd (as launch folder or current folder) that are not labelled for another
   * session, reporting ones first. `bound` says which of the two it was.
   */
  const targets = (
    target: FindQuery,
    all: HcTerminal[] = terminals(),
  ): { found: HcTerminal[]; bound: boolean } => {
    if (target.sessionId !== undefined) {
      const own = all.filter((t) => sessionOf(t) === target.sessionId)
      if (own.length > 0) return { found: own, bound: true }
    }
    // The core reports the launch folder as given and the current one resolved.
    const here = all.filter(
      (t) =>
        (target.sessionId === undefined || sessionOf(t) === null) &&
        (samePath(t.cwd, target.cwd) || samePath(t.foregroundCwd, target.cwd)),
    )
    return { found: [...here.filter(reports), ...here.filter((t) => !reports(t))], bound: false }
  }

  /**
   * The one terminal a destructive part (`close`, `interrupt`) may act on, or undefined. With a
   * session id that is the terminal labelled with it and never the cwd's: another session may
   * run there. Without one it is the cwd's only reporting terminal: the first there may be a
   * person's own shell, and any pick among several agents could hit another session.
   */
  const ownTerminal = (query: FindQuery): HcTerminal | undefined => {
    const { found, bound } = targets(query)
    if (query.sessionId !== undefined) return bound ? found[0] : undefined
    const agents = found.filter(reports)
    return agents.length === 1 ? agents[0] : undefined
  }

  /**
   * The name of the tab each terminal is in, by address: the title the window shows. Empty
   * when there is no terminal to name, no window answers or `herdr-app` is not installed.
   */
  const tabNames = (count: number): Map<string, string> => {
    const names = new Map<string, string>()
    if (count === 0 || !appAvailable()) return names
    for (const space of windowSpaces() ?? []) {
      for (const tab of space.tabs) {
        if (tab.name !== null) for (const address of tab.terminals) names.set(address, tab.name)
      }
    }
    return names
  }

  const toFound = (t: HcTerminal, cwd: string, names: Map<string, string>): FoundSession => ({
    cwd,
    harness: harnessOf(t),
    alive: reports(t) || harnessOf(t) !== null,
    lastOutputAt: null,
    handle: t.address,
    sessionId: sessionOf(t),
    title: names.get(t.address) ?? null,
    pid: t.pid,
  })

  return {
    name: 'herdr-app',
    acksSend: true,
    platforms: ['darwin', 'linux'],
    available() {
      if (opts.available !== undefined) return opts.available()
      return supportsPlatform(this) && onPath('hc')
    },
    terminal(req) {
      // The space the window already has on this folder, so the session opens beside the
      // person's own work there; else a space of this host's, which the window makes on demand.
      const spaces = appAvailable() ? windowSpaces() : null
      const space =
        spaces?.find((s) => !s.remote && s.folder !== null && samePath(s.folder, req.cwd))?.id ??
        hcSpaceId(req.cwd)
      const res = hc().run(hcRunArgv(req, space), hcRun(60_000))
      if (!ran(res)) throw new Error(`hc run failed: ${failureText(res)}`)
      const address = parseHcRunAddress(res.stdout)
      if (address === null) throw new Error(`hc run returned no address: ${res.stdout.trim()}`)
      // Without an open window the terminal runs in the core and shows when the window opens.
      if (spaces === null) return 0
      // The window takes a moment to give the terminal its tab. Naming and showing it are best
      // effort: the session runs either way, and a window that stops answering ends the wait.
      for (let look = 1; look <= ADOPT_POLLS; look++) {
        const now = windowSpaces()
        if (now === null) break
        const tab = tabOf(now, address)
        if (tab !== undefined) {
          windowDo('tab.rename', { id: tab.id, name: req.title })
          if (req.focus !== false) windowDo('agent.focus', { terminal: address })
          break
        }
        if (look < ADOPT_POLLS) sleep(ADOPT_POLL_MS)
      }
      return 0
    },
    session: sessionViaTerminal,
    send(req: SendRequest): SendReceipt {
      try {
        // Only a terminal whose program reports a status receives text. `hc send` pastes and
        // presses Enter whatever runs there: a shell would run the message as a command, and
        // claude's folder-trust dialog, which reports no status, would take the Enter as its
        // answer. By cwd, with `req.harness`, only that harness's terminal, and only when
        // exactly one is left: any pick among several could reach another session.
        const { found, bound } = targets(req)
        const agents = found.filter(
          (t) => reports(t) && (bound || req.harness === undefined || harnessOf(t) === req.harness),
        )
        const target = bound || agents.length === 1 ? agents[0] : undefined
        if (target === undefined) return { accepted: false, ack: false }
        return hcSendReceipt(
          hc().run(hcSendArgv(target.address, req.text), hcRun(HC_SEND_TIMEOUT_MS)),
        )
      } catch {
        // The runner throws on text it cannot pass at all (a NUL byte); `send` never throws.
        return { accepted: false, ack: false }
      }
    },
    find(query: FindQuery): FoundSession[] {
      const { found } = targets(query)
      const names = tabNames(found.length)
      return found.map((t) => toFound(t, query.cwd, names))
    },
    list(): SessionListing {
      // A core known to be stopped has no terminal, which is a complete answer. One that may
      // run where this host did not look, or that does not answer, may hide terminals. The cwd
      // is the folder each terminal was launched in.
      const state = coreState()
      if (state !== 'running') return { sessions: [], complete: state === 'stopped' }
      const all = readTerminals()
      if (all === null) return { sessions: [], complete: false }
      const names = tabNames(all.length)
      return { sessions: all.map((t) => toFound(t, t.cwd, names)), complete: true }
    },
    ...focusParts((query, act) => {
      if (!appAvailable()) {
        return notFocused('host-unavailable', 'The herdr-app command was not found.')
      }
      // A stopped core holds no terminal: the first session starts it, so the answer is the
      // same as for a session that is not open.
      const state = coreState()
      if (state === 'stopped') return noSessionToFocus(query)
      if (state === 'unknown') {
        return notFocused('host-unavailable', 'No herdr-core socket was found.')
      }
      const core = focusReader('hc', hc())
      const all = readTerminals(core.read)
      if (all === null) {
        return (
          core.failure() ??
          notFocused('host-unavailable', 'herdr-core answered with a list that could not be read.')
        )
      }
      const target = targets(query, all).found[0]
      if (target === undefined) return noSessionToFocus(query)
      if (!act) {
        // The window shows a terminal that has a pane or a `herdr.space` label. One started
        // outside this host with neither is unknown to it: `agent.focus` then fails, and so
        // does this check, without trying.
        const window = focusReader('herdr-app', app())
        const spaces = windowSpaces(window.read)
        if (spaces === null) {
          return (
            window.failure() ??
            notFocused(
              'host-unavailable',
              'The Herdr window answered with a list that could not be read.',
            )
          )
        }
        return tabOf(spaces, target.address) === undefined
          ? notFocused('failed', `The Herdr window does not show terminal ${target.address}.`)
          : FOCUSED
      }
      const argv = herdrAppDoArgv('agent.focus', { terminal: target.address })
      const res = app().run(argv, windowRun)
      // Exit 2 is "no Herdr window" (docs/planning/research/herdr-app.md); the listing above
      // exits the same way, so both parts give the same reason.
      return (
        focusFailure('herdr-app', argv, res, res.exitCode === 2 ? 'host-unavailable' : 'failed') ??
        FOCUSED
      )
    }),
    capture(query: FindQuery): string | null {
      const target = targets(query).found[0]
      if (target === undefined) return null
      return quietRun(hc(), hcReadArgv(target.address), hcRun(10_000))
    },
    close(query: FindQuery): boolean {
      const target = ownTerminal(query)
      if (target === undefined) return false
      if (quietRun(hc(), hcKillArgv(target.address), hcRun(30_000)) === null) return false
      // A killed terminal stays listed as finished until removed. Best effort.
      quietRun(hc(), hcRmArgv(target.address), hcRun(10_000))
      return true
    },
    interrupt(query: FindQuery): boolean {
      // For a program that reports no status the stop key is Ctrl+C, which would end it.
      const target = ownTerminal(query)
      if (target === undefined || !reports(target)) return false
      const watch = hcRun((HC_INTERRUPT_WATCH_SECS + 10) * 1_000)
      return quietRun(hc(), hcInterruptArgv(target.address), watch) !== null
    },
  }
}
