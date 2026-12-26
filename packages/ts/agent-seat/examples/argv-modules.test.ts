/**
 * Usage examples for the sub-paths, such as `@osdlc/agent-seat/orca`: one host's
 * builders and reply parsers, loaded without the rest of the package, for a caller that runs
 * the app's CLI itself.
 */
import { describe, expect, test } from 'vitest'

import type { JsonValue, OrcaCreateRequest } from '@osdlc/agent-seat'
import { cmuxCloseArgv, parseCmuxWorkspaces } from '@osdlc/agent-seat/cmux'
import { herdrPaneRunArgv, parseHerdrPanes } from '@osdlc/agent-seat/herdr'
import { herdrAppDoArgv, parseHcRunAddress } from '@osdlc/agent-seat/herdr-app'
import {
  ORCA_SEND_WAIT_SUBMIT_SECS,
  orcaCloseArgv,
  orcaCreateArgv,
  orcaSendArgv,
  parseOrcaTerminalList,
  parseOrcaTruncatedTotal,
} from '@osdlc/agent-seat/orca'
import { ottyCloseArgv, parseOttyPanes } from '@osdlc/agent-seat/otty'
import { parseTmuxSessions, tmuxListAllArgv } from '@osdlc/agent-seat/tmux'
import { parseWeztermList, weztermKillPaneArgv } from '@osdlc/agent-seat/wezterm'
import { terminalAppArgv, windowShellCommand } from '@osdlc/agent-seat/window'

describe('@osdlc/agent-seat/orca', () => {
  test('an empty argv opens a plain shell, and no title lets Orca name the tab', () => {
    const shell: OrcaCreateRequest = { cwd: '/work/app', argv: [] }
    expect(orcaCreateArgv(shell)).toEqual([
      'terminal',
      'create',
      '--worktree',
      'path:/work/app',
      '--json',
    ])
  })

  test('a send can wait less than the default for the turn to start', () => {
    expect(ORCA_SEND_WAIT_SUBMIT_SECS).toBe(10)
    expect(orcaSendArgv('term_1', 'go on', { waitSubmitSecs: 5 })).toContain('5')
  })

  test('a wait that is not a whole number of seconds is refused', () => {
    for (const waitSubmitSecs of [2.5, -1, Number.NaN]) {
      expect(() => orcaSendArgv('term_1', 'go on', { waitSubmitSecs })).toThrow(RangeError)
    }
  })

  test('close can take the tab with the terminal', () => {
    expect(orcaCloseArgv('term_1', { tab: true })).toEqual([
      'terminal',
      'close',
      '--terminal',
      'term_1',
      '--tab',
      '--json',
    ])
  })

  test('a listing reads every field of each terminal', () => {
    const stdout = JSON.stringify({
      ok: true,
      result: {
        terminals: [
          {
            handle: 'term_1',
            worktreePath: '/work/app',
            tabId: 'tab_1',
            title: 'Fix the tests',
            agentIdentity: 'claude',
            connected: true,
            writable: true,
            preview: '> running',
          },
        ],
        truncated: true,
        totalCount: 4,
      },
    })
    const [terminal] = parseOrcaTerminalList(stdout) ?? []
    expect(terminal).toMatchObject({ tabId: 'tab_1', harness: 'claude', preview: '> running' })
    // A truncated first page: list again with `--limit 4` for the rest.
    expect(parseOrcaTruncatedTotal(stdout)).toBe(4)
  })
})

describe('@osdlc/agent-seat/herdr-app', () => {
  test('herdr-app do takes any JSON value as an argument', () => {
    const args: Record<string, JsonValue> = { folder: '/work/dir', argv: ['sh'], focus: false }
    expect(herdrAppDoArgv('space.new', args)).toEqual([
      'do',
      'space.new',
      '{"folder":"/work/dir","argv":["sh"],"focus":false}',
    ])
  })

  test('the address of a terminal hc run opened', () => {
    expect(parseHcRunAddress('{"address":"t7"}\n')).toBe('t7')
  })
})

describe('the other hosts', () => {
  test('tmux: list the sessions, and read the reply', () => {
    expect(tmuxListAllArgv()).toContain('list-sessions')
    const id = Buffer.from('todo-1').toString('base64url')
    const [session] = parseTmuxSessions(`sd-a\t0\t${id}\t500\t/dev/ttys004\tclaude\t/work/app\n`)
    expect(session).toMatchObject({ handle: 'sd-a', sessionId: 'todo-1', cwd: '/work/app' })
  })

  test('wezterm: find the panes in a folder, and close one', () => {
    const stdout = JSON.stringify([{ pane_id: 3, cwd: 'file:///work/app/' }])
    const [pane] = parseWeztermList(stdout, '/work/app', 'linux')
    expect(weztermKillPaneArgv(pane!.paneId)).toEqual(['cli', 'kill-pane', '--pane-id', '3'])
  })

  test('herdr: run a command in the first pane', () => {
    const pane = { pane_id: 'p1', tab_id: 't1', workspace_id: 'w1', cwd: '/work/app' }
    const [first] = parseHerdrPanes(JSON.stringify({ result: { panes: [pane] } }))
    expect(herdrPaneRunArgv(first!.paneId, ['make', 'test'])).toEqual([
      'pane',
      'run',
      'p1',
      'make test',
    ])
  })

  test('cmux: close the workspace on a folder', () => {
    const [found] = parseCmuxWorkspaces('[{"ref":"workspace:2","cwd":"/work/app"}]', '/work/app')
    expect(cmuxCloseArgv(found!.handle!)).toEqual(['workspace', 'close', 'workspace:2'])
  })

  test('otty: close the pane on a folder', () => {
    const [pane] = parseOttyPanes('[{"id":"7","cwd":"/work/app"}]', '/work/app')
    expect(ottyCloseArgv(pane!)).toEqual(['pane', 'close', '--pane', '7', '--yes'])
  })

  test('window: open a Terminal.app window on a command', () => {
    const line = windowShellCommand({ cwd: '/work/app', argv: ['make'], title: 'Build' })
    expect(line).toBe('cd /work/app && make')
    expect(terminalAppArgv(line)[0]).toBe('osascript')
  })
})
