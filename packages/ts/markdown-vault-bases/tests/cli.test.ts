/**
 * The `markdown-vault-bases` program as a user runs it: spawned as a process, so the
 * exit code is the one `runMain` sets and the output is what reaches the
 * terminal. It runs the source under Node's type stripping.
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, test } from 'vitest'

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const SCRATCH = mkdtempSync(join(tmpdir(), 'markdown-vault-bases-cli-'))
const BASIC_VAULT = fileURLToPath(new URL('./fixtures/basic-vault', import.meta.url))
const PLANNING_VAULT = fileURLToPath(new URL('./fixtures/planning-vault', import.meta.url))

/** Run the program; the output comes back without its trailing newline. */
function run(...argv: string[]): { code: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: 'utf8', timeout: 30_000 })
  return { code: r.status, out: r.stdout.trimEnd(), err: r.stderr.trimEnd() }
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
    expect(r.err).toContain('Usage:')
    expect(r.out).toBe('')
    expect(run().code).toBe(1)
    expect(run('bogus').code).toBe(1)
  })

  test('a thrown error prints the bare message and exits 1', () => {
    const r = run('views', join(SCRATCH, 'missing.base'))
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/^ENOENT: no such file or directory/)
  })

  test('query on a view with no order shows each file name in the fallback column', () => {
    const base = join(SCRATCH, 'no-order.base')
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

  test('check prints ok or FAIL for each file and exits 1 when any fails', () => {
    const good = join(SCRATCH, 'good.base')
    const bad = join(SCRATCH, 'bad.base')
    writeFileSync(good, 'views:\n  - type: table\n    name: One\n  - type: list\n    name: Two\n')
    writeFileSync(bad, 'formulas:\n  total: price *\n')

    const ok = run('check', good)
    expect(ok.code).toBe(0)
    expect(ok.out).toBe(`ok   ${good} (2 views)`)

    const mixed = run('check', good, bad)
    expect(mixed.code).toBe(1)
    expect(mixed.out).toContain(`ok   ${good}`)
    expect(mixed.err).toContain(`FAIL ${bad}: Invalid formula expression at formulas.total`)
  })

  test('views lists the type and name of each view', () => {
    const base = join(PLANNING_VAULT, 'planning/tasks/tasks.base')
    const r = run('views', base)
    expect(r.code).toBe(0)
    expect(r.out).toBe('table\tAll tasks')
  })

  test('views reports an invalid base like query does', () => {
    const base = join(SCRATCH, 'invalid-views.base')
    writeFileSync(base, 'views: nope\n')
    const r = run('views', base)
    expect(r.code).toBe(1)
    expect(r.err).toContain('Invalid base file: "views" must be a list at views')
  })

  test('--help prints usage on stdout', () => {
    const r = run('--help')
    expect(r.code).toBe(0)
    expect(r.out).toContain('Usage:')
    expect(r.err).toBe('')
  })

  test('filter prints the matching paths, or JSON with --json', () => {
    const plain = run('filter', 'status == "closed/done"', '--vault', PLANNING_VAULT)
    expect(plain.code).toBe(0)
    expect(plain.out).toContain('planning/tasks/task-1-fix-lexer.md')
    expect(plain.err).toMatch(/\d+ of \d+ files matched/)

    const json = run('filter', 'status == "closed/done"', '--vault', PLANNING_VAULT, '--json')
    expect(json.code).toBe(0)
    expect(JSON.parse(json.out)).toContain('planning/tasks/task-1-fix-lexer.md')
  })

  test('filter sets `this` from --this', () => {
    const vault = join(SCRATCH, 'filter-this-vault')
    mkdirSync(vault, { recursive: true })
    writeFileSync(join(vault, 'a.md'), '# A\n')
    writeFileSync(join(vault, 'b.md'), '# B\n')
    const expression = 'file.path == this.file.path'

    const withThis = run('filter', expression, '--vault', vault, '--this', 'a.md', '--json')
    expect(withThis.code).toBe(0)
    expect(JSON.parse(withThis.out)).toEqual(['a.md'])

    // Without --this, `this` is unset and no note matches.
    const without = run('filter', expression, '--vault', vault, '--json')
    expect(without.code).toBe(0)
    expect(JSON.parse(without.out)).toEqual([])
  })

  test('filter without an expression prints usage and exits 1', () => {
    const r = run('filter')
    expect(r.code).toBe(1)
    expect(r.err).toContain('Usage:')
  })

  test('an unknown option exits 1 with one line on stderr', () => {
    const base = join(SCRATCH, 'known.base')
    writeFileSync(base, 'views:\n  - type: table\n    name: All\n')
    const r = run('query', base, '--bogus', '--vault', BASIC_VAULT)
    expect(r.code).toBe(1)
    expect(r.err).toBe('Unknown option --bogus. Put an argument that starts with "-" after "--".')
    expect(r.out).toBe('')
    expect(run('filter', 'true', '--vualt', BASIC_VAULT).err).toMatch(/^Unknown option --vualt\./)
  })

  test('an expression that starts with - is read after --', () => {
    const refused = run('filter', '-1 < 0', '--vault', BASIC_VAULT)
    expect(refused.code).toBe(1)
    expect(refused.err).toMatch(/^Unknown option -1 < 0\./)

    const read = run('filter', '--vault', BASIC_VAULT, '--json', '--', '-1 < 0')
    expect(read.code).toBe(0)
    expect((JSON.parse(read.out) as string[]).length).toBeGreaterThan(0)
  })

  test.each(['--vault', '--view', '--this'])('%s with no value exits 1', (flag) => {
    const base = join(SCRATCH, 'known.base')
    writeFileSync(base, 'views:\n  - type: table\n    name: All\n')
    const last = run('query', base, flag)
    expect(last.code).toBe(1)
    expect(last.err).toBe(`${flag} needs a value`)
    expect(run('query', base, flag, '--json').err).toBe(`${flag} needs a value`)
  })

  test('a value can follow its option after =', () => {
    const r = run('filter', 'true', `--vault=${BASIC_VAULT}`, '--json')
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out)).toContain('note-1.md')
    expect(run('filter', 'true', '--json=yes').err).toBe('--json takes no value')
  })

  test('an empty value is refused', () => {
    expect(run('filter', 'true', '--vault', '')).toMatchObject({
      code: 1,
      err: '--vault needs a value',
    })
    expect(run('filter', 'true', '--vault=').err).toBe('--vault needs a value')
  })

  test('an option the command does not take is refused', () => {
    expect(run('views', 'a.base', '--json')).toMatchObject({
      code: 1,
      err: 'views does not take --json',
    })
    expect(run('check', 'a.base', '--view', 'nope').err).toBe('check does not take --view')
    expect(run('filter', 'true', '--view', 'nope').err).toBe('filter does not take --view')
  })

  test('an option in place of the command is named', () => {
    const r = run('--bogus')
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/^Unknown option --bogus\./)
    expect(r.err).not.toContain('Usage:')
    expect(run('--json', 'filter', 'true').err).toBe('--json goes after the command')
    expect(run('--vault=.', 'filter', 'true').err).toBe('--vault goes after the command')
  })

  test('--help wins over a bad option, and a single - or an argument after -- is positional', () => {
    expect(run('check', '--bogus', '--help').code).toBe(0)
    const missing = join(SCRATCH, 'missing-after-separator.base')
    const r = run('check', '--', missing)
    expect(r.code).toBe(1)
    expect(r.err).toContain(`FAIL ${missing}`)
    expect(run('check', '-').err).toContain('FAIL -')
  })

  test('query prints a table with the view columns and a row count', () => {
    const base = join(PLANNING_VAULT, 'planning/tasks/tasks.base')
    const r = run('query', base, '--vault', PLANNING_VAULT)
    expect(r.code).toBe(0)
    expect(r.out).toContain('status')
    expect(r.out).toContain('task-1-fix-lexer.md')
    expect(r.err).toMatch(/3 rows \(of 3 matched/)
  })

  test('query --json lists the rows with their columns', () => {
    const base = join(PLANNING_VAULT, 'planning/tasks/tasks.base')
    const r = run('query', base, '--vault', PLANNING_VAULT, '--json')
    expect(r.code).toBe(0)
    const result = JSON.parse(r.out) as {
      view: string
      total: number
      rows: Array<{ path: string; columns: Record<string, unknown> }>
    }
    expect(result.view).toBe('All tasks')
    expect(result.total).toBe(3)
    const first = result.rows.find((row) => row.path.endsWith('task-1-fix-lexer.md'))
    expect(first?.columns['status']).toBe('closed/done')
  })

  test('query prints groups and summaries', () => {
    const base = join(SCRATCH, 'grouped.base')
    writeFileSync(
      base,
      [
        'filters: file.inFolder("planning/tasks")',
        'views:',
        '  - type: table',
        '    name: By impact',
        '    order: [file.name, impact]',
        '    groupBy: impact',
        '    summaries:',
        '      impact: Filled',
      ].join('\n'),
    )
    const table = run('query', base, '--vault', PLANNING_VAULT)
    expect(table.code).toBe(0)
    expect(table.out).toMatch(/== high \(\d+\) ==/)
    expect(table.out).toContain('Summaries:')
    expect(table.out).toMatch(/impact: \d+/)

    const json = run('query', base, '--vault', PLANNING_VAULT, '--json')
    const result = JSON.parse(json.out) as {
      groups: Array<{ key: string; count: number }>
      summaries: Record<string, unknown>
    }
    expect(result.groups.map((g) => g.key)).toContain('high')
    expect(result.summaries['impact']).toBeGreaterThan(0)
  })

  test('query --view picks a view by name and an unknown name is an error', () => {
    const base = join(SCRATCH, 'two-views.base')
    writeFileSync(
      base,
      'views:\n  - type: table\n    name: First\n  - type: table\n    name: Second\n',
    )
    const second = run('query', base, '--vault', BASIC_VAULT, '--view', 'Second', '--json')
    expect((JSON.parse(second.out) as { view: string }).view).toBe('Second')

    const missing = run('query', base, '--vault', BASIC_VAULT, '--view', 'Third')
    expect(missing.code).toBe(1)
    expect(missing.err).toContain('View "Third" not found; available: First, Second')
  })

  test('query reports an invalid base file and exits 1', () => {
    const base = join(SCRATCH, 'invalid.base')
    writeFileSync(base, 'views: nope\n')
    const r = run('query', base, '--vault', BASIC_VAULT)
    expect(r.code).toBe(1)
    expect(r.err).toContain('Invalid base file: "views" must be a list at views')
  })

  test('`this` defaults to the base file inside the vault, and --this overrides it', () => {
    const vault = join(SCRATCH, 'this-vault')
    mkdirSync(vault, { recursive: true })
    writeFileSync(join(vault, 'a.md'), '# A\n')
    const base = join(vault, 'me.base')
    writeFileSync(base, 'views:\n  - type: table\n    name: Me\n    order: [this.file.path]\n')
    const thisPath = (...args: string[]): unknown => {
      const r = run('query', base, '--vault', vault, '--json', ...args)
      expect(r.code).toBe(0)
      const rows = (JSON.parse(r.out) as { rows: Array<{ columns: Record<string, unknown> }> }).rows
      return rows[0]?.columns['this.file.path']
    }

    // The base file is a note of the vault, so `this` is that note.
    expect(thisPath()).toBe('me.base')
    expect(thisPath('--this', 'a.md')).toBe('a.md')

    // A base file outside the vault leaves `this` unset.
    const outside = join(SCRATCH, 'outside.base')
    writeFileSync(outside, 'views:\n  - type: table\n    name: Me\n    order: [this.file.path]\n')
    const r = run('query', outside, '--vault', vault, '--json')
    const rows = (JSON.parse(r.out) as { rows: Array<{ columns: Record<string, unknown> }> }).rows
    expect(rows[0]?.columns['this.file.path']).toBe(null)
  })

  test('query fills the fallback file.name column for a view without order', () => {
    const vault = fileURLToPath(new URL('./fixtures/basic-vault', import.meta.url))
    const basePath = join(SCRATCH, 'no-order.base')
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
