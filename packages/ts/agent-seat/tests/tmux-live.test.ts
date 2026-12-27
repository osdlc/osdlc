/**
 * The tmux host against a real tmux server ([[T-EKIV]]): a process started in a
 * session receives a multi-line comment through the host's `send`, the same
 * call `sendLive` makes on the Router's live route. Skipped where tmux is not
 * installed.
 *
 * The server is the test's own. `TMUX_TMPDIR` points at a fresh directory for
 * the whole file, so the socket is not the person's, and `afterAll` kills the
 * server on that socket only — never by process name.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { spawnRunner } from '@osdlc/command-seam'

import { makeTmuxHost } from '../src/hosts/tmux.ts'
import { listHarnessProcesses } from '../src/processes.ts'

import { sleep } from './fixtures/child.ts'

const host = makeTmuxHost({})
const tmuxAvailable = host.available()

// A short root: a unix socket path is capped near 100 bytes on macOS.
let root = ''
const saved = { tmuxTmpdir: process.env.TMUX_TMPDIR, tmux: process.env.TMUX }

beforeAll(() => {
  root = mkdtempSync('/tmp/sdlc-tmux-')
  process.env.TMUX_TMPDIR = root
  // Inside a tmux client $TMUX would name the person's server and win over TMUX_TMPDIR.
  delete process.env.TMUX
})

afterAll(() => {
  if (tmuxAvailable) spawnRunner('tmux').run(['kill-server'], { cwd: root, timeoutMs: 10_000 })
  rmSync(root, { recursive: true, force: true })
  if (saved.tmuxTmpdir === undefined) delete process.env.TMUX_TMPDIR
  else process.env.TMUX_TMPDIR = saved.tmuxTmpdir
  if (saved.tmux !== undefined) process.env.TMUX = saved.tmux
})

/** The file's text once `done` accepts it, else the last text read (null if never written). */
async function waitFor(
  path: string,
  timeoutMs: number,
  done: (text: string) => boolean,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs
  let last: string | null = null
  while (Date.now() < deadline) {
    try {
      last = readFileSync(path, 'utf8')
      if (done(last)) return last
    } catch {
      // not written yet
    }
    await sleep(100)
  }
  return last
}

describe.skipIf(!tmuxAvailable)('tmux host against a real server', () => {
  test('a two-line comment sent to a session reaches the process, first line first', async () => {
    const cwd = join(root, 'work')
    mkdirSync(cwd, { recursive: true })
    host.terminal!({
      cwd,
      // Ask for bracketed paste (as a TUI does), then record every byte as it arrives.
      // Only a real paste is wrapped in ESC[200~ ... ESC[201~; per-line send-keys is not.
      // A paste sent before the terminal is set up is neither wrapped (tmux wraps only for a pane
      // that asked) nor read in raw mode, so the test waits for the `pane-ready` marker on screen.
      // `dd` keeps the raw mode. Bash's `read -n1` turns CR-to-NL translation on while it waits,
      // so a CR would be recorded as CR or as NL depending on when it arrived.
      argv: [
        'bash',
        '-c',
        `printf '\\033[?2004h'; stty raw -echo; printf pane-ready; exec dd bs=1 of=out.txt 2>/dev/null`,
      ],
      title: 'tmux-live',
    })
    expect(host.find!({ cwd })).toMatchObject([{ cwd, alive: true }])
    // tmux parses pane output in order, so once the marker is on screen it has applied ESC[?2004h.
    // A file written by the pane would only show the bytes reached the pty, not that tmux read them.
    const deadline = Date.now() + 10_000
    while (!host.capture!({ cwd })?.includes('pane-ready') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(host.capture!({ cwd }), 'pane never signalled ready').toContain('pane-ready')

    const receipt = host.send!({ cwd, text: 'first line\nsecond line' })

    // tmux has no delivery acknowledgement: accepted, never acked.
    expect(receipt).toEqual({ accepted: true, ack: false })
    const received = await waitFor(join(cwd, 'out.txt'), 10_000, (t) => t.endsWith('\x1b[201~\r'))
    // Both lines arrive inside one paste, then Enter (CR) submits it. tmux sends the newline
    // as CR, as a terminal does for a paste.
    expect(received).toBe('\x1b[200~first line\rsecond line\x1b[201~\r')
  }, 30_000)

  test('list reports every session with its path and the id it was opened for', async () => {
    const cwd = join(root, 'listed')
    mkdirSync(cwd, { recursive: true })
    // An id with characters a session name cannot hold, read by the process from its env.
    const sessionId = 'work item/42 é'
    host.terminal!({
      cwd,
      argv: ['bash', '-c', 'printf %s "$AGENT_SEAT_SESSION_ID" > id.txt; exec sleep 60'],
      title: 'tmux-list',
      sessionId,
    })
    const listing = host.list!()
    expect(listing.complete).toBe(true)
    const mine = listing.sessions.find((s) => s.sessionId === sessionId)
    // The folder the session was opened in, as given: right after a launch the pane's own
    // current path can still be the server's.
    expect(mine).toMatchObject({ cwd, alive: true, harness: null })
    expect(mine?.handle).toBe(host.find!({ cwd, sessionId })[0]?.handle)
    // The session started by the test above carried no id.
    expect(listing.sessions.some((s) => s.sessionId === null)).toBe(true)
    expect(await waitFor(join(cwd, 'id.txt'), 10_000, (t) => t === sessionId)).toBe(sessionId)
    // The title is the window's name now: a person renames it, and find and list follow.
    const renamed = spawnRunner('tmux').run(
      ['rename-window', '-t', `=${mine!.handle!}:`, 'fix the build é'],
      { cwd: root, timeoutMs: 10_000 },
    )
    expect(renamed.exitCode).toBe(0)
    expect(host.find!({ cwd, sessionId })[0]?.title).toBe('fix the build é')
    expect(host.list!().sessions.find((s) => s.sessionId === sessionId)?.title).toBe(
      'fix the build é',
    )
    // Outside a tmux client there is nothing to switch, and nothing is tried.
    expect(host.canFocus!({ cwd, sessionId })).toMatchObject({
      ok: false,
      error: { kind: 'unsupported' },
    })
    // A session that is not there has no title to read, and is not found.
    expect(host.find!({ cwd: join(root, 'nobody-here') })).toEqual([])
    expect(host.close!({ cwd, sessionId })).toBe(true)
    expect(host.list!().sessions.some((s) => s.sessionId === sessionId)).toBe(false)
  }, 30_000)

  test('a harness process in a session is listed with its folder, its session id and its pane', async () => {
    const cwd = join(root, 'proc é')
    mkdirSync(cwd, { recursive: true })
    // A stand-in for a harness: node under the name `claude`, which is how the process table
    // shows it. (A system binary would not do on macOS: its environment is hidden from `ps`.)
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    symlinkSync(process.execPath, join(bin, 'claude'))
    const sessionId = 'proc 1 é'
    host.terminal!({
      cwd,
      argv: [join(bin, 'claude'), '-e', 'setTimeout(() => {}, 60000)'],
      title: 'tmux-proc',
      sessionId,
    })
    // `home` keeps the read away from the person's own harness files.
    const read = () => listHarnessProcesses({ hosts: [host], home: root, env: {} })
    let listing = read()
    const deadline = Date.now() + 10_000
    while (!listing.processes.some((p) => p.sessionId === sessionId) && Date.now() < deadline) {
      await sleep(100)
      listing = read()
    }
    expect(listing.complete).toBe(true)
    const mine = listing.processes.find((p) => p.sessionId === sessionId)
    const session = listing.hosts['tmux']?.sessions.find((s) => s.sessionId === sessionId)
    expect(mine).toMatchObject({
      harness: 'claude',
      cwd: realpathSync(cwd),
      conversationId: null,
      host: 'tmux',
      handle: session?.handle,
    })
    // The pane names its process and terminal, and the process is on that terminal.
    expect(session?.pid).toBeGreaterThan(0)
    expect(session?.tty).toBe(mine?.tty)
    expect(session?.processes?.map((p) => p.pid)).toEqual([mine?.pid])
    // A session with no harness in it is matched too, and holds none.
    const other = listing.hosts['tmux']?.sessions.find((s) => s.sessionId !== sessionId)
    expect(other?.processes).toEqual([])
    expect(host.close!({ cwd, sessionId })).toBe(true)
  }, 30_000)

  test('a program whose path holds a space runs with no other argument, and its dead pane is found as dead', async () => {
    const cwd = join(root, 'spaced dir')
    mkdirSync(cwd, { recursive: true })
    const program = join(cwd, 'my agent')
    const script = '#!/bin/sh\necho started > started.txt\nread -r line\necho "$line" > got.txt\n'
    writeFileSync(program, script, { mode: 0o755 })
    // tmux gives a command of one word to its shell.
    host.terminal!({ cwd, argv: [program], title: 'tmux-lone' })
    expect(await waitFor(join(cwd, 'started.txt'), 10_000, (t) => t !== '')).toBe('started\n')
    const [found] = host.find!({ cwd })
    expect(found).toMatchObject({ alive: true })
    // The program ends once it has its line, and the option keeps its pane.
    const keep = ['set-option', '-t', found!.handle!, 'remain-on-exit', 'on']
    expect(spawnRunner('tmux').run(keep, { cwd: root, timeoutMs: 10_000 }).exitCode).toBe(0)
    expect(host.send!({ cwd, text: 'end' })).toEqual({ accepted: true, ack: false })
    expect(await waitFor(join(cwd, 'got.txt'), 10_000, (t) => t !== '')).toBe('end\n')
    const deadline = Date.now() + 10_000
    while (host.find!({ cwd })[0]?.alive === true && Date.now() < deadline) await sleep(50)
    expect(host.find!({ cwd })).toMatchObject([{ handle: found!.handle, alive: false }])
    const listed = host.list!().sessions.find((s) => s.handle === found!.handle)
    expect(listed).toMatchObject({ alive: false })
    expect(host.close!({ cwd })).toBe(true)
  }, 40_000)

  test("a caller's name shows in tmux, and the session is reached by its id", async () => {
    const cwd = join(root, 'named')
    mkdirSync(cwd, { recursive: true })
    const open = (sessionId: string) =>
      host.terminal!({ cwd, argv: ['sleep', '60'], title: 't', name: 'PR 12.3: fix', sessionId })
    open('named-1')
    open('named-2')
    expect(host.find!({ cwd, sessionId: 'named-1' })).toMatchObject([{ handle: 'PR-12-3--fix' }])
    expect(host.find!({ cwd, sessionId: 'named-2' })).toMatchObject([{ handle: 'PR-12-3--fix-2' }])
    // The refused duplicate did not put its id on the session that had the name.
    const ids = host.list!().sessions.map((s) => s.sessionId)
    expect(ids.filter((id) => id?.startsWith('named-')).sort()).toEqual(['named-1', 'named-2'])
    expect(() => open('named-1')).toThrow(/'named-1' is open as PR-12-3--fix$/)
    // Also when the second launch has no name of its own.
    const unnamed = { cwd, argv: ['sleep', '60'], title: 't', sessionId: 'named-1' }
    expect(() => host.terminal!(unnamed)).toThrow(/'named-1' is open as PR-12-3--fix$/)

    expect(host.close!({ cwd, sessionId: 'named-1' })).toBe(true)
    expect(host.find!({ cwd, sessionId: 'named-1' })).toEqual([])
    // A name tmux could read as a window's index still gets its id.
    host.terminal!({ cwd, argv: ['sleep', '60'], title: 't', name: '0', sessionId: 'named-0' })
    expect(host.find!({ cwd, sessionId: 'named-0' })).toMatchObject([{ handle: '0' }])
    expect(host.close!({ cwd, sessionId: 'named-0' })).toBe(true)
    expect(host.close!({ cwd, sessionId: 'named-2' })).toBe(true)
  }, 30_000)

  test('retitle shows the title as text and runs nothing in it', async () => {
    const cwd = join(root, 'retitled')
    mkdirSync(cwd, { recursive: true })
    const query = { cwd, sessionId: 'retitled' }
    host.terminal!({ ...query, argv: ['sleep', '60'], title: 't' })
    const ran = join(cwd, 'ran')
    for (const title of [
      'review é',
      `#(touch '${ran}') now`,
      '#{pane_pid} #S',
      '-n 100% %H',
      'a; b;',
    ]) {
      expect(host.retitle!(query, title)).toBe(true)
      expect(host.find!(query)[0]?.title).toBe(title)
    }
    // tmux keeps both, and draws them as one.
    expect(host.retitle!(query, 'fix #[bug]')).toBe(true)
    expect(host.find!(query)[0]?.title).toBe('fix ##[bug]')
    await sleep(500)
    expect(existsSync(ran)).toBe(false)
    expect(host.retitle!({ cwd, sessionId: 'no such session' }, 'x')).toBe(false)
    expect(host.close!(query)).toBe(true)
  }, 30_000)

  test('a send to a cwd with no session is not accepted, so the Router falls through', () => {
    const receipt = host.send!({ cwd: join(root, 'nobody-here'), text: 'hello' })
    expect(receipt.accepted).toBe(false)
  })
})
