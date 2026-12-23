/**
 * The `markdown-vault-bases` program as a user runs it: spawned as a process, so the
 * exit code is the one `runMain` sets and the output is what reaches the
 * terminal. It runs the source under Node's type stripping.
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, test } from 'vitest'

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const CONFIG = mkdtempSync(join(tmpdir(), 'markdown-vault-bases-cli-'))
const BASIC_VAULT = fileURLToPath(new URL('./fixtures/basic-vault', import.meta.url))

function run(...argv: string[]): { code: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: 'utf8', timeout: 30_000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

describe('markdown-vault-bases cli', () => {
  test('--help after a command prints usage and exits 0', () => {
    const r = run('check', 'a.base', '--help')
    expect(r.code).toBe(0)
    expect(r.out).toContain('Usage:')
  })

  test('a command missing its argument prints usage and exits 1', () => {
    const r = run('check')
    expect(r.code).toBe(1)
    expect(r.out).toContain('Usage:')
    expect(run().code).toBe(1)
    expect(run('bogus').code).toBe(1)
  })

  test('a thrown error prints the bare message and exits 1', () => {
    const r = run('views', join(CONFIG, 'missing.base'))
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/^ENOENT: no such file or directory/)
  })

  test('query on a view with no order shows each file name in the fallback column', () => {
    const base = join(CONFIG, 'no-order.base')
    writeFileSync(base, 'views:\n  - type: table\n    name: All\n')
    const table = run('query', base, '--vault', BASIC_VAULT)
    expect(table.code).toBe(0)
    expect(table.out).toContain('note-1.md')

    const json = run('query', base, '--vault', BASIC_VAULT, '--json')
    expect(json.code).toBe(0)
    const rows = (JSON.parse(json.out) as { rows: Array<{ columns: Record<string, unknown> }> })
      .rows
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.map((r) => r.columns['file.name'])).toContain('note-1.md')
    expect(rows.every((r) => typeof r.columns['file.name'] === 'string')).toBe(true)
  })

  test('query fills the fallback file.name column for a view without order', () => {
    const vault = fileURLToPath(new URL('./fixtures/basic-vault', import.meta.url))
    const basePath = join(CONFIG, 'no-order.base')
    writeFileSync(basePath, 'views:\n  - type: table\n    name: All\n')
    const json = run('query', basePath, '--vault', vault, '--json')
    expect(json.code).toBe(0)
    const rows = JSON.parse(json.out).rows as Array<{ path: string; columns: unknown }>
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row.columns).toEqual({ 'file.name': row.path.split('/').pop() })
    }
    const table = run('query', basePath, '--vault', vault)
    expect(table.code).toBe(0)
    expect(table.out).toContain('note-1.md')
  })
})
