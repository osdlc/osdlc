import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { runDevCli, type CliIo, type RunOptions } from '../../src/devlink/cli.ts'
import { devApp } from '../../src/devlink/dev-app.ts'
import type { ToolSpec } from '../../src/devlink/spec.ts'
import { readActive, readHistory } from '../../src/devlink/state.ts'
import { SHA_A, SPEC, sandbox, seedCheckout, seedGit, type Sandbox } from './support.ts'

let sb: Sandbox
beforeEach(() => {
  sb = sandbox()
})
afterEach(() => sb.dispose())

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: '',
    err: '',
    stdout(t: string) {
      io.out += t
    },
    stderr(t: string) {
      io.err += t
    },
  }
  return io
}

const base = () => ({
  dirs: sb.dirs,
  env: {} as Record<string, string | undefined>,
  cwd: sb.root,
})

describe('runDevCli words after --', () => {
  test.each(['install', 'link', 'use', 'off', 'status', 'history'])(
    'dev %s refuses them and writes nothing',
    async (verb) => {
      const self = seedCheckout(join(sb.root, 'self'))
      const other = seedCheckout(join(sb.root, 'other'))
      const io = capture()
      const target = verb === 'use' ? [other] : []
      const argv = [verb, ...target, '--', '--dry-run']
      expect(await runDevCli(SPEC, argv, { ...base(), self, io })).toBe(2)
      expect(io.err).toContain(`tooly dev: ${verb} takes no words after --`)
      expect(readActive(SPEC, base())).toBeNull()
      expect(readHistory(SPEC, base())).toEqual([])
    },
  )
})

describe('runDevCli option values', () => {
  test.each([
    [['install', '--bin-dir']],
    [['install', '--bin-dir=']],
    [['install', '--bin-dir', '--json']],
    [['link', '--label']],
    [['link', '--label=']],
    [['link', '--label', '--json']],
  ])('%p is a usage error, not a silent default', async (argv) => {
    const io = capture()
    expect(await runDevCli(SPEC, argv, { ...base(), io })).toBe(2)
    expect(io.err).toMatch(/argument missing|needs a value that is not empty/)
    expect(io.out).toBe('')
  })
})

describe('runDevCli', () => {
  test('no verb prints the help on stderr and exits 2; --help exits 0', async () => {
    const io = capture()
    expect(await runDevCli(SPEC, [], { ...base(), io })).toBe(2)
    expect(io.err).toContain('usage: tooly dev <command> [options]')
    expect(io.out).toBe('')
    const io2 = capture()
    expect(await runDevCli(SPEC, ['--help'], { ...base(), io: io2 })).toBe(0)
    for (const verb of ['install', 'link', 'use', 'off', 'status', 'history']) {
      expect(io2.out).toMatch(new RegExp(`^  ${verb} `, 'm'))
    }
    expect(io2.out).toContain('--dry-run')
  })

  test('unknown verb / option exit 2', async () => {
    const io = capture()
    expect(await runDevCli(SPEC, ['bogus'], { ...base(), io })).toBe(2)
    expect(io.err).toContain("unknown command 'bogus'")
    expect(await runDevCli(SPEC, ['status', '--nope'], { ...base(), io: capture() })).toBe(2)
  })

  test('status shows the cwd line only for a spec with the cwd layer', async () => {
    let io = capture()
    expect(await runDevCli(SPEC, ['status'], { ...base(), io })).toBe(0)
    expect(io.out).toContain('  cwd:')
    io = capture()
    expect(await runDevCli({ ...SPEC, cwdLayer: false }, ['status'], { ...base(), io })).toBe(0)
    expect(io.out).not.toContain('cwd:')
  })

  test('link → status → history → use #2 → off, text and --json', async () => {
    const a = seedCheckout(join(sb.root, 'a'))
    const b = seedCheckout(join(sb.root, 'b'))
    let io = capture()
    expect(await runDevCli(SPEC, ['link', a], { ...base(), io })).toBe(0)
    expect(io.out).toContain(`tooly now runs ${a}/src/cli.ts`)

    io = capture()
    expect(await runDevCli(SPEC, ['link', b, '--label', 'second'], { ...base(), io })).toBe(0)

    io = capture()
    expect(await runDevCli(SPEC, ['status'], { ...base(), io })).toBe(0)
    expect(io.out).toContain(`active: link → ${b}/src/cli.ts`)

    io = capture()
    expect(await runDevCli(SPEC, ['history', '--json'], { ...base(), io })).toBe(0)
    const rows = JSON.parse(io.out).checkouts as Array<{ checkout: string; label: string | null }>
    expect(rows.map((r) => r.checkout)).toEqual([b, a])
    expect(rows[0]?.label).toBe('second')

    io = capture()
    expect(await runDevCli(SPEC, ['use', '#2'], { ...base(), io })).toBe(0)
    expect(readActive(SPEC, { dirs: sb.dirs })).toBe(a)

    io = capture()
    expect(await runDevCli(SPEC, ['off'], { ...base(), io })).toBe(0)
    expect(io.out).toContain(`unlinked ${a}`)
    expect(readActive(SPEC, { dirs: sb.dirs })).toBeNull()
  })

  test('history text: the active mark, branch and head, and missing and label flags', async () => {
    // A temp path may hold regex metacharacters.
    const re = (path: string) => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    let io = capture()
    expect(await runDevCli(SPEC, ['history'], { ...base(), io })).toBe(0)
    expect(io.out).toBe('no checkouts have been linked yet.\n')

    const a = seedCheckout(join(sb.root, 'a'))
    seedGit(a, 'main', SHA_A)
    const b = seedCheckout(join(sb.root, 'b'))
    const c = seedCheckout(join(sb.root, 'c'))
    expect(await runDevCli(SPEC, ['link', a], { ...base(), io: capture() })).toBe(0)
    expect(await runDevCli(SPEC, ['link', c], { ...base(), io: capture() })).toBe(0)
    expect(
      await runDevCli(SPEC, ['link', b, '--label', 'second'], { ...base(), io: capture() }),
    ).toBe(0)
    rmSync(c, { recursive: true, force: true })

    io = capture()
    expect(await runDevCli(SPEC, ['history'], { ...base(), io })).toBe(0)
    const lines = io.out.split('\n')
    expect(lines[0]).toMatch(new RegExp(`^\\* #1  ${re(b)}  link \\S+  \\(second\\)$`))
    expect(lines[1]).toMatch(new RegExp(`^  #2  ${re(c)}  link \\S+  \\(missing\\)$`))
    expect(lines[2]).toMatch(
      new RegExp(`^  #3  ${re(a)}  \\[main @ ${SHA_A.slice(0, 12)}\\]  link \\S+$`),
    )
    expect(io.out).toContain("\n\n* = active. 'dev use #N' switches;")
  })

  test('use with no target is a usage error; off with nothing linked says so', async () => {
    let io = capture()
    expect(await runDevCli(SPEC, ['use'], { ...base(), io })).toBe(2)
    expect(io.err).toContain("tooly dev: missing required argument 'target'")
    expect(io.out).toBe('')
    io = capture()
    expect(await runDevCli(SPEC, ['off'], { ...base(), io })).toBe(0)
    expect(io.out).toBe('no checkout was linked; tooly already runs the local install.\n')
  })

  test('a DevlinkError is exit 1 with the message on stderr', async () => {
    const io = capture()
    expect(await runDevCli(SPEC, ['use', '#9'], { ...base(), io })).toBe(1)
    expect(io.err).toContain('history is empty')
  })

  test('--dry-run reports and writes nothing', async () => {
    const a = seedCheckout(join(sb.root, 'a'))
    const io = capture()
    expect(await runDevCli(SPEC, ['link', a, '--dry-run'], { ...base(), io })).toBe(0)
    expect(io.out).toContain('dry-run')
    expect(readActive(SPEC, { dirs: sb.dirs })).toBeNull()
  })

  test('install needs a checkout: self, or a path', async () => {
    const a = seedCheckout(join(sb.root, 'a'))
    const bin = join(sb.root, 'bin')
    let io = capture()
    expect(await runDevCli(SPEC, ['install', '--bin-dir', bin], { ...base(), io })).toBe(2)
    io = capture()
    expect(await runDevCli(SPEC, ['install', '--bin-dir', bin], { ...base(), io, self: a })).toBe(0)
    expect(io.out).toContain(`${bin}/tooly →`)
    expect(io.out).toContain('not on your PATH')
  })
})

describe('the JSON documents', () => {
  /** Run with `--json`, check the document against its published schema, and return it. */
  const doc = async (argv: string[], opts: RunOptions = {}) => {
    const io = capture()
    expect(await runDevCli(SPEC, [...argv, '--json'], { ...base(), ...opts, io })).toBe(0)
    const parsed = JSON.parse(io.out)
    devApp(SPEC).documentContract([argv[0]!]).strict().parse(parsed)
    return parsed
  }

  test('each verb prints its own kind, and the output matches its schema', async () => {
    const a = seedCheckout(join(sb.root, 'a'))
    const bin = join(sb.root, 'bin')
    expect(await doc(['install', a, '--bin-dir', bin])).toMatchObject({
      schemaVersion: 1,
      kind: 'dev-install',
      binDir: bin,
      links: [{ name: 'tooly', status: 'created' }, ...SPEC.aliases!.map((name) => ({ name }))],
    })
    expect(await doc(['link', a])).toMatchObject({ kind: 'dev-link', checkout: a, wrote: true })
    expect(await doc(['status'])).toMatchObject({
      kind: 'dev-status',
      selection: { source: 'link', checkout: a },
    })
    expect(await doc(['use', 'canonical'])).toMatchObject({
      kind: 'dev-use',
      selected: 'canonical',
      previous: a,
    })
    expect(await doc(['use', '#1'])).toMatchObject({ selected: 'checkout', checkout: a })
    expect(await doc(['off'])).toMatchObject({ kind: 'dev-off', previous: a })
    expect(await doc(['status'])).toMatchObject({ selection: { source: 'local' } })
    expect(await doc(['history'])).toMatchObject({
      kind: 'dev-history',
      checkouts: [{ index: 1, checkout: a, times: 2 }],
    })
  })

  test('--output json is --json, and --output jsonl prints history one checkout per line', async () => {
    for (const name of ['a', 'b']) {
      const checkout = seedCheckout(join(sb.root, name))
      expect(await runDevCli(SPEC, ['link', checkout], { ...base(), io: capture() })).toBe(0)
    }
    const io = capture()
    expect(await runDevCli(SPEC, ['history', '--output', 'json'], { ...base(), io })).toBe(0)
    expect(JSON.parse(io.out)).toEqual(await doc(['history']))
    const lines = capture()
    expect(await runDevCli(SPEC, ['history', '--output', 'jsonl'], { ...base(), io: lines })).toBe(
      0,
    )
    const rows = lines.out.trimEnd().split('\n')
    expect(rows.map((l) => JSON.parse(l).kind)).toEqual(['dev-checkout', 'dev-checkout'])
  })

  test('a failure prints an error document', async () => {
    const io = capture()
    expect(await runDevCli(SPEC, ['use', '#9', '--json'], { ...base(), io })).toBe(1)
    expect(JSON.parse(io.out)).toMatchObject({ kind: 'error', exit: 1 })
  })
})

test('--dry-run is taken by every verb and writes nothing', async () => {
  const a = seedCheckout(join(sb.root, 'a'))
  const b = seedCheckout(join(sb.root, 'b'))
  const bin = join(sb.root, 'bin')
  expect(await runDevCli(SPEC, ['link', a], { ...base(), io: capture() })).toBe(0)
  const before = readHistory(SPEC, { dirs: sb.dirs })
  for (const argv of [
    ['install', a, '--bin-dir', bin],
    ['link', b],
    ['use', b],
    ['use', 'canonical'],
    ['off'],
    ['status'],
    ['history'],
  ]) {
    for (const words of [
      [...argv, '--dry-run'],
      ['--dry-run', ...argv],
    ]) {
      expect(await runDevCli(SPEC, words, { ...base(), io: capture() })).toBe(0)
    }
  }
  expect(existsSync(bin)).toBe(false)
  expect(readActive(SPEC, { dirs: sb.dirs })).toBe(a)
  expect(readHistory(SPEC, { dirs: sb.dirs })).toEqual(before)
})

test('--version prints the version it was given', async () => {
  const io = capture()
  expect(await runDevCli(SPEC, ['--version'], { ...base(), io, version: '1.2.3' })).toBe(0)
  expect(io.out).toBe('tooly dev 1.2.3\n')
})

describe('runDevCli on Windows', () => {
  test('reports itself unavailable and exits 1, writing nothing', async () => {
    const io = capture()
    expect(await runDevCli(SPEC, ['status'], { ...base(), io, platform: 'win32' })).toBe(1)
    expect(io.out).toBe('')
    expect(io.err).toBe(
      'tooly dev: not available on Windows; the launcher is a POSIX shell script\n',
    )
  })

  test('runs elsewhere', async () => {
    const io = capture()
    expect(await runDevCli(SPEC, ['status', '--json'], { ...base(), io, platform: 'linux' })).toBe(
      0,
    )
  })
})

describe('the full help names each layer the spec has on, in order', () => {
  const order = async (spec: ToolSpec) => {
    const io = capture()
    await runDevCli(spec, ['--help', '--all'], { ...base(), io })
    const start = io.out.indexOf('Resolution order')
    return io.out.slice(start, io.out.indexOf('\n\n', start)).replaceAll('\n', ' ')
  }
  const project = "a copy in the project's node_modules ($TOOLY_PROJECT=0 turns that off)"
  const { packageName: _name, cwdLayer: _cwd, ...bare } = SPEC

  test.each<[string, Partial<ToolSpec>, string]>([
    ['neither', {}, '$TOOLY_HOME, the linked checkout, the local install.'],
    [
      'project',
      { packageName: '@x/tooly', projectLayer: true },
      `$TOOLY_HOME, the linked checkout, ${project}, the local install.`,
    ],
    [
      'project left off',
      { packageName: '@x/tooly' },
      '$TOOLY_HOME, the linked checkout, the local install.',
    ],
    [
      'cwd and project',
      { cwdLayer: true, packageName: '@x/tooly', projectLayer: true },
      `$TOOLY_HOME, a checkout above the cwd ($TOOLY_CWD_DEV=0 turns that off), the linked checkout, ${project}, the local install.`,
    ],
  ])('%s', async (_what, extra, want) => {
    expect(await order({ ...bare, ...extra })).toBe(`Resolution order, first hit wins: ${want}`)
  })
})
