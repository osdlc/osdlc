/** Examples: the harness ids, their aliases, and which harness this process runs in. */

import { describe, expect, test } from 'vitest'

import {
  BUILTIN_HARNESSES,
  HARNESS_ALIASES,
  current,
  HARNESS_PROCESS_NAMES,
  harnessId,
  harnessOfCommand,
  type BuiltinHarnessId,
  type CurrentHarness,
} from '@osdlc/detect-harness'

describe('ids', () => {
  test('the built-in ids, in report order', () => {
    const first: BuiltinHarnessId = BUILTIN_HARNESSES[0]
    expect(first).toBe('claude')
    expect(BUILTIN_HARNESSES).toHaveLength(6)
  })

  test('harnessId takes an id or an alias', () => {
    expect(HARNESS_ALIASES['claude-code']).toBe('claude')
    expect(harnessId('codex-cli')).toBe('codex')
    expect(harnessId('cursor')).toBe('cursor')
    expect(harnessId('unknown')).toBeUndefined()
  })
})

describe('current', () => {
  test('the README example', () => {
    current(process.env) // { harness: 'claude', evidence: 'CLAUDECODE' } or null

    expect(current({ CLAUDECODE: '1' })).toEqual({ harness: 'claude', evidence: 'CLAUDECODE' })
  })

  test('no known variable gives null', () => {
    const none: CurrentHarness | null = current({})
    expect(none).toBeNull()
  })

  test('the cross-vendor AI_AGENT variable is mapped through harnessId', () => {
    expect(current({ AI_AGENT: 'codex-cli' })?.harness).toBe('codex')
  })
})

describe('harnessOfCommand', () => {
  test('the README example', () => {
    const id = '0b9f6c1e-2a4d-4c8e-9f3a-7d5e1b2c3a4f'
    harnessOfCommand(['/home/me/.local/bin/claude', '--resume', id]) // 'claude'
    harnessOfCommand(['codex', 'app-server', '--listen', 'unix://']) // null: a helper, not a session
    harnessOfCommand(['zsh']) // null

    expect(harnessOfCommand(['/home/me/.local/bin/claude', '--resume', id])).toBe('claude')
    // A helper that carries the name is not a session.
    expect(harnessOfCommand(['codex', 'app-server', '--listen', 'unix://'])).toBeNull()
    expect(harnessOfCommand(['zsh'])).toBeNull()
  })

  test('HARNESS_PROCESS_NAMES filters a process table before the full check', () => {
    const table = [['zsh'], ['claude'], ['agent', '--port', '80'], ['node', 'server.js']]
    const candidates = table.filter((argv) => HARNESS_PROCESS_NAMES.includes(argv[0]!))
    expect(candidates).toEqual([['claude'], ['agent', '--port', '80']])
    // `agent` is a common name: without Cursor's version folder it is not Cursor.
    expect(candidates.map((argv) => harnessOfCommand(argv))).toEqual(['claude', null])
  })
})
