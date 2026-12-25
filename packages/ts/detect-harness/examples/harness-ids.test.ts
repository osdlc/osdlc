/** Examples: the harness ids, their aliases, and which harness this process runs in. */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, onTestFinished, test } from 'vitest'

import {
  BUILTIN_HARNESSES,
  HARNESS_ALIASES,
  current,
  harnessId,
  harnessOfCommand,
  harnessOfProgram,
  isSharedCommand,
  processRecordPath,
  type BuiltinHarnessId,
  type CurrentHarness,
} from '@osdlc/detect-harness'

describe('ids', () => {
  test('the built-in ids, in report order', () => {
    const first: BuiltinHarnessId = BUILTIN_HARNESSES[0]
    expect(first).toBe('claude')
    expect(BUILTIN_HARNESSES).toHaveLength(7)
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

  test('a name that Cursor and Grok Build share', () => {
    const argv: [string, ...string[]] = ['agent', '--resume']
    const folder = mkdtempSync(join(tmpdir(), 'harness-ids-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const path = join(folder, 'agent')
    writeFileSync(path, '')
    // The file is not executable, so nothing runs here.
    if (isSharedCommand(argv[0])) harnessOfProgram(path) // 'grok'

    // What Grok Build prints.
    const runner = { run: () => ({ exitCode: 0, stdout: 'Grok Build TUI\n', stderr: '' }) }

    expect(isSharedCommand(argv[0])).toBe(true)
    expect(harnessOfProgram(path, { runner })).toBe('grok')
  })

  test('the file Claude Code keeps for a running process', () => {
    processRecordPath('claude', 501, { home: '/home/me', env: {} }) // '/home/me/.claude/sessions/501.json'

    expect(processRecordPath('claude', 501, { home: '/home/me', env: {} })).toBe(
      '/home/me/.claude/sessions/501.json',
    )
    expect(processRecordPath('codex', 501, { home: '/home/me', env: {} })).toBeNull()
  })
})
