/**
 * The WezTerm CLI's command lines and replies, without the host: argv builders and parsers for a
 * caller that drives it itself. `../entries/wezterm.ts` publishes them as `@osdlc/agent-seat/wezterm`.
 * It imports neither zod nor the root of `@osdlc/detect-harness`, so it loads quickly;
 * `./wezterm.ts` builds the host on it. They run nothing.
 */

import { hostname } from 'node:os'

import { commandArgv } from '../command-line.ts'
import type { CommandRequest } from '../contract.ts'
import { nonEmptyString, parseJsonOrNull } from '../json.ts'

/** Argv for `wezterm cli spawn`: a new tab running `req.argv` in `req.cwd`. `--` guards the program's own flags. */
export function weztermSpawnArgv(req: CommandRequest, newWindow = false): string[] {
  return [
    'cli',
    'spawn',
    '--cwd',
    req.cwd,
    ...(newWindow ? ['--new-window'] : []),
    '--',
    ...commandArgv(req),
  ]
}

export function weztermListArgv(): string[] {
  return ['cli', 'list', '--format', 'json']
}

/**
 * `send-text` argv. With `noPaste` the bytes go as typed (used for the Enter);
 * without it the text is a bracketed paste, so embedded newlines stay in the
 * input instead of submitting. Pasted text is not on argv: omitted TEXT is read
 * from stdin, which also keeps a leading `-` from parsing as a flag (the docs
 * show no `--` separator).
 */
export function weztermSendTextArgv(paneId: number, noPaste: boolean, text?: string): string[] {
  return [
    'cli',
    'send-text',
    '--pane-id',
    String(paneId),
    ...(noPaste ? ['--no-paste'] : []),
    ...(text !== undefined ? [text] : []),
  ]
}

/** The pane id `cli spawn` prints on stdout, or null. */
export function parseSpawnedPane(stdout: string): number | null {
  const id = Number(stdout.trim())
  return Number.isInteger(id) && id >= 0 && stdout.trim() !== '' ? id : null
}

export function weztermActivateArgv(paneId: number): string[] {
  return ['cli', 'activate-pane', '--pane-id', String(paneId)]
}

export function weztermGetTextArgv(paneId: number): string[] {
  return ['cli', 'get-text', '--pane-id', String(paneId)]
}

/** `wezterm cli kill-pane`: kills the pane and what runs in it, without asking. */
export function weztermKillPaneArgv(paneId: number): string[] {
  return ['cli', 'kill-pane', '--pane-id', String(paneId)]
}

/**
 * A path in comparable form: forward slashes, no trailing slash, and
 * case-folded on Windows (case-insensitive file systems).
 */
export function normalizePath(p: string, platform: NodeJS.Platform = process.platform): string {
  const out = withoutTrailingSlash(p.replace(/\\/g, '/'))
  return platform === 'win32' ? out.toLowerCase() : out
}

/** `p` without its trailing slashes; a row's cwd URL usually ends in one (`file:///home/wez/`). */
export function withoutTrailingSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p
}

/**
 * The local path inside a pane's `cwd` field, a `file://` URL
 * (`file://foo/home/wez/`: host `foo`, path `/home/wez/`). On POSIX the host
 * must be empty, `localhost` or this machine's hostname, else null (a remote
 * pane). Percent-encoding is decoded (a malformed escape gives null); on Windows `file:///C:/Users/x` becomes `C:/Users/x` (drive letter
 * kept, leading slash dropped) and `file://server/share/x` a UNC path.
 * Null when the value is not a file URL.
 */
export function weztermCwdPath(
  url: string,
  platform: NodeJS.Platform = process.platform,
  localHost: string = hostname(),
): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'file:') return null
  let path: string
  try {
    path = decodeURIComponent(u.pathname)
  } catch {
    return null
  }
  if (platform !== 'win32') {
    // OSC 7 from an ssh'd pane names the remote machine; its path is not ours.
    const host = u.hostname.toLowerCase()
    const local = localHost.toLowerCase()
    if (host !== '' && host !== 'localhost' && host !== local && host !== local.split('.')[0]) {
      return null
    }
  } else {
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1)
    else if (u.hostname !== '' && u.hostname !== 'localhost') path = `//${u.hostname}${path}`
  }
  return path
}

export interface WeztermPane {
  paneId: number
  cwd: string
  /** The pane's `tty_name` from `cli list`, when it reports one. */
  ttyName?: string
}

export interface WeztermRow {
  paneId: number
  /** The local path of the pane's cwd URL; null for a remote pane or an unparseable one. */
  path: string | null
  ttyName?: string
  /** What the pane's tab shows: the tab's own title when one was set, else the pane's. */
  title?: string
}

/** Every pane in `cli list --format json`; unparseable output yields []. */
export function parseWeztermRows(
  stdout: string,
  platform: NodeJS.Platform = process.platform,
  localHost: string = hostname(),
): WeztermRow[] {
  return weztermRowsOrNull(stdout, platform, localHost) ?? []
}

/** {@link parseWeztermRows}, with null for output that is not a `cli list` array. */
export function weztermRowsOrNull(
  stdout: string,
  platform: NodeJS.Platform,
  localHost: string,
): WeztermRow[] | null {
  const data = parseJsonOrNull(stdout)
  if (!Array.isArray(data)) return null
  const out: WeztermRow[] = []
  for (const row of data) {
    if (typeof row !== 'object' || row === null) continue
    const {
      pane_id: paneId,
      cwd: url,
      tty_name: tty,
      tab_title: tabTitle,
      title: paneTitle,
    } = row as Record<string, unknown>
    if (typeof paneId !== 'number' || typeof url !== 'string') continue
    // A tab has no title of its own until one is set; it then shows its active pane's.
    const title = nonEmptyString(tabTitle) ?? nonEmptyString(paneTitle)
    out.push({
      paneId,
      path: weztermCwdPath(url, platform, localHost),
      ...(typeof tty === 'string' && tty !== '' ? { ttyName: tty } : {}),
      ...(title === null ? {} : { title }),
    })
  }
  return out
}

/** The panes among `rows` whose cwd is `cwd`. */
export function panesIn(rows: WeztermRow[], cwd: string, platform: NodeJS.Platform): WeztermPane[] {
  const want = normalizePath(cwd, platform)
  return rows
    .filter((r) => r.path !== null && normalizePath(r.path, platform) === want)
    .map((r) => ({
      paneId: r.paneId,
      cwd,
      ...(r.ttyName !== undefined ? { ttyName: r.ttyName } : {}),
    }))
}

/** Panes from `cli list --format json` whose cwd is `cwd`; unparseable output yields []. */
export function parseWeztermList(
  stdout: string,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
  localHost: string = hostname(),
): WeztermPane[] {
  return panesIn(parseWeztermRows(stdout, platform, localHost), cwd, platform)
}
