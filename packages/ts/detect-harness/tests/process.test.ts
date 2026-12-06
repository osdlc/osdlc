/**
 * `harnessOfCommand`: a process's command line to the harness it is. The command lines are
 * the ones the harness reference corpus records (method "Running process").
 */
import { describe, expect, test } from 'vitest'

import { HARNESS_PROCESS_NAMES, harnessOfCommand } from '../src/index.ts'

describe('harnessOfCommand', () => {
  test('a harness is recognised by the name its process runs under, with or without a folder', () => {
    expect(harnessOfCommand(['claude'])).toBe('claude')
    expect(harnessOfCommand(['/home/me/.local/bin/claude', '--resume', 'abc'])).toBe('claude')
    expect(harnessOfCommand(['codex'])).toBe('codex')
    expect(harnessOfCommand(['codex', 'resume', '--last'])).toBe('codex')
    expect(harnessOfCommand(['opencode'])).toBe('opencode')
    expect(harnessOfCommand(['pi', ''])).toBe('pi')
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

  test('HARNESS_PROCESS_NAMES lists every name, for a filter over a whole process table', () => {
    expect([...HARNESS_PROCESS_NAMES].sort()).toEqual(
      ['agent', 'claude', 'codex', 'cursor-agent', 'opencode', 'pi'].sort(),
    )
  })
})
