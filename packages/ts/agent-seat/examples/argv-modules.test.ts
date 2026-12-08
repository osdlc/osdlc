/**
 * Usage examples for `@osdlc/agent-seat/orca` and `@osdlc/agent-seat/herdr-app`: one host's
 * builders and reply parsers, loaded without the rest of the package, for a caller that runs
 * the app's CLI itself.
 */
import { describe, expect, test } from 'vitest'

import type { JsonValue, OrcaCreateRequest } from '@osdlc/agent-seat'
import { herdrAppDoArgv, parseHcRunAddress } from '@osdlc/agent-seat/herdr-app'
import {
  ORCA_SEND_WAIT_SUBMIT_SECS,
  orcaCloseArgv,
  orcaCreateArgv,
  orcaSendArgv,
  parseOrcaTerminalList,
  parseOrcaTruncatedTotal,
} from '@osdlc/agent-seat/orca'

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
