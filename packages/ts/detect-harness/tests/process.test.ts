/**
 * `harnessOfCommand`: a process's command line to the harness it is. The command lines are
 * the ones the harness reference corpus records (method "Running process").
 */
import { describe, expect, test } from 'vitest'

import { harnessOfCommand, isSharedCommand, processRecordPath } from '../src/index.ts'

describe('harnessOfCommand', () => {
  test('a harness is recognised by the name its process runs under, with or without a folder', () => {
    expect(harnessOfCommand(['claude'])).toBe('claude')
    expect(harnessOfCommand(['/home/me/.local/bin/claude', '--resume', 'abc'])).toBe('claude')
    expect(harnessOfCommand(['codex'])).toBe('codex')
    expect(harnessOfCommand(['codex', 'resume', '--last'])).toBe('codex')
    expect(harnessOfCommand(['opencode'])).toBe('opencode')
    expect(harnessOfCommand(['pi', ''])).toBe('pi')
    expect(harnessOfCommand(['grok', '--resume'])).toBe('grok')
    expect(harnessOfCommand(['C:\\Users\\me\\bin\\claude.exe'])).toBe('claude')
  })

  test('Cursor needs its version folder among the arguments: `agent` alone could be anything', () => {
    const index = '/home/me/.local/share/cursor-agent/versions/2026.11.22-e9042b2/index.js'
    const flags = ['--disable-sigusr1', '--use-system-ca', index]
    expect(harnessOfCommand(['/home/me/.local/bin/agent', ...flags])).toBe('cursor')
    expect(harnessOfCommand(['/home/me/.local/bin/cursor-agent', ...flags])).toBe('cursor')
    expect(harnessOfCommand(['agent', '--port', '8080'])).toBeNull()
    expect(harnessOfCommand(['cursor-agent'])).toBeNull()
  })

  test('`agent` is a name more than one harness is installed under', () => {
    expect(isSharedCommand('/home/me/.local/bin/agent')).toBe(true)
    expect(isSharedCommand('cursor-agent')).toBe(false)
    expect(isSharedCommand('grok')).toBe(false)
  })

  test('a helper process that carries the name is not a session', () => {
    const daemon = '/home/me/.codex/packages/app-server-daemon/releases/0.174.0/bin/codex'
    expect(harnessOfCommand([daemon, 'app-server', '--listen', 'unix://'])).toBeNull()
    expect(harnessOfCommand([daemon, 'app-server', 'daemon', 'pid-update-loop'])).toBeNull()
  })

  test('anything else is null: a shell, an interpreter, a name that only contains one', () => {
    expect(harnessOfCommand([])).toBeNull()
    expect(harnessOfCommand([''])).toBeNull()
    expect(harnessOfCommand(['-zsh'])).toBeNull()
    expect(harnessOfCommand(['node', '/opt/tools/claude'])).toBeNull()
    expect(harnessOfCommand(['claude-squad'])).toBeNull()
    expect(harnessOfCommand(['/usr/bin/pip', 'install'])).toBeNull()
  })

  test('a subcommand that manages or serves is not a session', () => {
    expect(harnessOfCommand(['claude', 'mcp', 'serve'])).toBeNull()
    expect(harnessOfCommand(['claude', 'update'])).toBeNull()
    expect(harnessOfCommand(['opencode', 'serve', '--port', '4096'])).toBeNull()
    expect(harnessOfCommand(['pi', 'install', 'some-extension'])).toBeNull()
    expect(harnessOfCommand(['codex', 'login'])).toBeNull()
    expect(harnessOfCommand(['grok', 'agent', 'stdio'])).toBeNull()
    // These run a session.
    expect(harnessOfCommand(['codex', 'exec', 'fix the build'])).toBe('codex')
    expect(harnessOfCommand(['codex', 'fork', '--last'])).toBe('codex')
    expect(harnessOfCommand(['opencode', 'run', 'fix the build'])).toBe('opencode')
    expect(harnessOfCommand(['claude', '--model', 'sonnet', 'fix the build'])).toBe('claude')
  })
})

describe('processRecordPath', () => {
  test('Claude Code keeps one file per process, under its config folder', () => {
    const ctx = { home: '/home/me', env: {} }
    expect(processRecordPath('claude', 501, ctx)).toBe('/home/me/.claude/sessions/501.json')
    // The process's own environment decides: CLAUDE_CONFIG_DIR moves the folder.
    expect(
      processRecordPath('claude', 501, { home: '/home/me', env: { CLAUDE_CONFIG_DIR: '/cfg' } }),
    ).toBe('/cfg/sessions/501.json')
  })

  test('null for a harness that keeps none', () => {
    const ctx = { home: '/home/me', env: {} }
    for (const harness of ['codex', 'cursor', 'opencode', 'pi', 'antigravity', 'grok'] as const) {
      expect(processRecordPath(harness, 501, ctx)).toBeNull()
    }
  })
})
