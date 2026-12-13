/**
 * The update check: `--version` names a newer published version, and a run
 * on a terminal ends with a notice at most once a day. Every lookup goes
 * through an injected fetcher and clock, so nothing here reaches the network.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { z } from 'zod'

import { defineApp, defineCommand } from '../src/command/index.ts'
import { captureContext, type Terminal } from '../src/io.ts'
import { runMain } from '../src/run-main.ts'
import {
  installKind,
  upgradeCommand,
  type InstallKind,
  type UpdateCheck,
} from '../src/update-check.ts'

const DAY = 24 * 60 * 60 * 1000
const T0 = Date.UTC(2026, 0, 1)
const PKG = '@acme/tooly'
/** A global npm install under a Node that mise manages. */
const NPM_SCRIPT =
  '/home/me/.local/share/mise/installs/node/22.12.0/lib/node_modules/@acme/tooly/bin/tooly.js'

const BOTH: Terminal = { stdin: true, stdout: true, stderr: true, columns: 80 }
const STDERR: Terminal = { stdin: false, stdout: false, stderr: true }

let cacheDir: string
let now: number
let calls: string[]
let latest: string | null

beforeEach(() => {
  cacheDir = mkdtempSync(join(tmpdir(), 'cli-tool-update-'))
  now = T0
  calls = []
  latest = '0.27.1'
})
afterEach(() => {
  rmSync(cacheDir, { recursive: true, force: true })
})

function check(overrides: Partial<UpdateCheck> = {}): UpdateCheck {
  return {
    package: PKG,
    cacheDir,
    now: () => now,
    script: NPM_SCRIPT,
    fetchLatest: async (pkg) => {
      calls.push(pkg)
      return latest
    },
    ...overrides,
  }
}

const status = defineCommand({
  summary: 'the status',
  output: z.object({ ok: z.boolean() }),
  run: () => ({ ok: true }),
  text: () => 'all good\n',
})

function app(update: UpdateCheck | undefined = check(), version = '0.20.5') {
  return defineApp({
    name: 'tooly',
    version,
    summary: 'a tool',
    commands: { status },
    ...(update !== undefined ? { update } : {}),
  })
}

function ctx(terminal?: Terminal, env: Record<string, string | undefined> = {}) {
  return captureContext({ cwd: '/work', env, ...(terminal !== undefined ? { terminal } : {}) })
}

describe('--version', () => {
  test('names the latest published version when it is newer', async () => {
    const c = ctx(BOTH)
    expect(await app().run(['--version'], c)).toBe(0)
    expect(c.io.out).toBe('tooly 0.20.5 (0.27.1 available: npm i -g @acme/tooly)\n')
    expect(c.io.err).toBe('')
    expect(calls).toEqual([PKG])
  })

  test('names a newer patch too', async () => {
    latest = '0.20.6'
    const c = ctx(BOTH)
    await app().run(['--version'], c)
    expect(c.io.out).toBe('tooly 0.20.5 (0.20.6 available: npm i -g @acme/tooly)\n')
  })

  test('is the plain line when the installed version is the latest, or newer', async () => {
    for (const published of ['0.20.5', '0.19.0', null]) {
      latest = published
      now += DAY
      const c = ctx(BOTH)
      await app().run(['--version'], c)
      expect(c.io.out).toBe('tooly 0.20.5\n')
    }
  })

  test('is the plain line, with no lookup, when stdout is not a terminal', async () => {
    const c = ctx(STDERR)
    await app().run(['--version'], c)
    expect(c.io.out).toBe('tooly 0.20.5\n')
    expect(calls).toEqual([])
  })

  test('--json prints the same version document, with no lookup', async () => {
    const plain = ctx(BOTH)
    await app(undefined).run(['--version', '--json'], plain)
    const c = ctx(BOTH)
    await app().run(['--version', '--json'], c)
    expect(c.io.out).toBe(plain.io.out)
    expect(calls).toEqual([])
  })

  test('reads the cache within a day, and asks again after it', async () => {
    await app().run(['--version'], ctx(BOTH))
    now += DAY - 1
    const c = ctx(BOTH)
    await app().run(['--version'], c)
    expect(c.io.out).toContain('0.27.1 available')
    expect(calls).toHaveLength(1)
    now += 1
    await app().run(['--version'], ctx(BOTH))
    expect(calls).toHaveLength(2)
  })
})

describe('the notice', () => {
  const NOTICE =
    'tooly: 0.27.1 is available; this is 0.20.5. Upgrade with: npm i -g @acme/tooly\n' +
    "tooly: 0.21.0 to 0.27.1 may change commands and flags; read those sections of the package's CHANGELOG.md.\n"

  test('follows the output on stderr, once a day', async () => {
    const first = ctx(STDERR)
    expect(await app().run(['status'], first)).toBe(0)
    expect(first.io.out).toBe('all good\n')
    expect(first.io.err).toBe(NOTICE)

    now += DAY - 1
    const second = ctx(STDERR)
    await app().run(['status'], second)
    expect(second.io.err).toBe('')

    now += 1
    const third = ctx(STDERR)
    await app().run(['status'], third)
    expect(third.io.err).toBe(NOTICE)
    expect(calls).toHaveLength(2)
  })

  test('is not printed for a patch behind', async () => {
    latest = '0.20.9'
    const c = ctx(STDERR)
    await app().run(['status'], c)
    expect(c.io.err).toBe('')
  })

  test('names the changelog from the next major, from 1.0 on', async () => {
    latest = '3.1.0'
    const c = ctx(STDERR)
    await app(check(), '2.4.0').run(['status'], c)
    expect(c.io.err).toBe(
      'tooly: 3.1.0 is available; this is 2.4.0. Upgrade with: npm i -g @acme/tooly\n' +
        "tooly: 3.0.0 to 3.1.0 may change commands and flags; read those sections of the package's CHANGELOG.md.\n",
    )
  })

  test('has no changelog line for a minor behind from 1.0 on', async () => {
    latest = '2.6.0'
    const c = ctx(STDERR)
    await app(check(), '2.4.0').run(['status'], c)
    expect(c.io.err).toBe(
      'tooly: 2.6.0 is available; this is 2.4.0. Upgrade with: npm i -g @acme/tooly\n',
    )
  })

  test.each<[string, string]>([
    ['stderr is not a terminal', ''],
    ['CI is set', 'CI'],
    ['OSDLC_NO_UPDATE_CHECK=1 is set', 'OSDLC_NO_UPDATE_CHECK'],
  ])('is off, with no lookup, when %s', async (_, variable) => {
    const c =
      variable === ''
        ? ctx({ stdin: true, stdout: true, stderr: false })
        : ctx(BOTH, { [variable]: variable === 'CI' ? 'true' : '1' })
    await app().run(['status'], c)
    expect(c.io.err).toBe('')
    expect(calls).toEqual([])
    const v = variable === '' ? ctx({ stdin: true, stdout: false, stderr: false }) : c
    await app().run(['--version'], v)
    expect(calls).toEqual([])
  })

  test('CI=false and OSDLC_NO_UPDATE_CHECK=0 leave it on', async () => {
    const c = ctx(STDERR, { CI: 'false', OSDLC_NO_UPDATE_CHECK: '0' })
    await app().run(['status'], c)
    expect(c.io.err).toBe(NOTICE)
  })

  test('leaves JSON output alone and prints nothing with it', async () => {
    for (const args of [['status', '--json'], ['status', '--output', 'json'], ['--json']]) {
      const plain = ctx(STDERR)
      await app(undefined).run(args, plain)
      const c = ctx(STDERR)
      await app().run(args, c)
      expect(c.io.out).toBe(plain.io.out)
      expect(c.io.err).toBe(plain.io.err)
    }
    expect(calls).toEqual([])
  })

  test('is never part of App.call', async () => {
    const result = await app().call(
      [],
      {},
      { cwd: '/work', env: {}, terminal: BOTH },
      {
        surface: 'mcp',
      },
    )
    expect(result.status).toBe('refused')
    const ok = await app().call(
      ['status'],
      {},
      { cwd: '/work', env: {}, terminal: BOTH },
      {
        surface: 'mcp',
      },
    )
    expect(ok).toMatchObject({ status: 'ok', stderr: '' })
    expect(calls).toEqual([])
  })

  test('a failed lookup is silent and is not retried the same day', async () => {
    const failing = check({
      fetchLatest: async () => {
        calls.push('x')
        throw new Error('offline')
      },
    })
    const c = ctx(BOTH)
    await app(failing).run(['status'], c)
    await app(failing).run(['--version'], c)
    expect(c.io.err).toBe('')
    expect(c.io.out).toBe('all good\ntooly 0.20.5\n')
    expect(calls).toHaveLength(1)
  })

  test('a lookup that does not answer is given up after the timeout', async () => {
    let aborted = false
    const hanging = check({
      timeoutMs: 20,
      fetchLatest: (_, signal) =>
        new Promise(() => {
          signal.addEventListener('abort', () => (aborted = true))
        }),
    })
    const c = ctx(STDERR)
    const started = Date.now()
    expect(await app(hanging).run(['status'], c)).toBe(0)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(aborted).toBe(true)
    expect(c.io.err).toBe('')
    const cached = JSON.parse(readFileSync(join(cacheDir, 'latest.json'), 'utf-8')) as object
    expect(cached).toMatchObject({ package: PKG, checkedAt: T0, latest: null })
  })

  test('names the changelog from the next minor when a 0.x tool is behind 1.0', async () => {
    latest = '1.2.0'
    const c = ctx(STDERR)
    await app().run(['status'], c)
    expect(c.io.err).toContain('tooly: 0.21.0 to 1.2.0 may change commands and flags;')
  })

  test('is not printed, and nothing is looked up, when the cache cannot be written', async () => {
    const blocker = join(cacheDir, 'a-file')
    writeFileSync(blocker, '')
    const c = ctx(STDERR)
    await app(check({ cacheDir: join(blocker, 'cache') })).run(['status'], c)
    await app(check({ cacheDir: join(blocker, 'cache') })).run(['status'], c)
    expect(c.io.err).toBe('')
    expect(calls).toEqual([])
  })

  test('reads flags only before --', async () => {
    const tool = defineApp({
      name: 'tooly',
      version: '0.20.5',
      summary: 'a tool',
      update: check(),
      commands: {
        exec: defineCommand({
          summary: 'run a command',
          positionals: [{ name: 'words', variadic: true }],
          output: z.object({ ran: z.boolean() }),
          run: () => ({ ran: true }),
          text: () => 'ran\n',
        }),
      },
    })
    const c = ctx(STDERR)
    await tool.run(['exec', '--', 'jq', '--json', '--version'], c)
    expect(c.io.out).toBe('ran\n')
    expect(c.io.err).toBe(NOTICE)
  })

  test('a prerelease or a checkout running its source does not check', async () => {
    const c = ctx(BOTH)
    await app(check(), '0.21.0-next.1').run(['status'], c)
    await app(check({ script: '/home/me/src/tooly/src/bin.ts' })).run(['status'], c)
    await app(check(), 'dev').run(['--version'], c)
    expect(c.io.err).toBe('')
    expect(calls).toEqual([])
  })
})

describe('the upgrade command', () => {
  test.each<[string, InstallKind, string]>([
    [NPM_SCRIPT, 'npm', 'npm i -g @acme/tooly'],
    ['/usr/local/lib/node_modules/@acme/tooly/bin/tooly.js', 'npm', 'npm i -g @acme/tooly'],
    [
      '/home/me/.local/share/mise/installs/npm-acme-tooly/0.20.5/lib/node_modules/@acme/tooly/bin/tooly.js',
      'mise',
      'mise use -g npm:@acme/tooly@latest',
    ],
    [
      '/home/me/.local/share/pnpm/global/5/.pnpm/@acme+tooly@0.20.5/node_modules/@acme/tooly/bin/tooly.js',
      'pnpm',
      'pnpm add -g @acme/tooly',
    ],
    [
      '/home/me/.bun/install/global/node_modules/@acme/tooly/bin/tooly.js',
      'bun',
      'bun add -g @acme/tooly',
    ],
    [
      '/home/me/.npm/_npx/1a2b3c/node_modules/@acme/tooly/bin/tooly.js',
      'npx',
      'npx @acme/tooly@latest',
    ],
    [
      'C:\\Users\\me\\AppData\\Local\\pnpm\\global\\5\\node_modules\\@acme\\tooly\\bin\\tooly.js',
      'pnpm',
      'pnpm add -g @acme/tooly',
    ],
    [
      'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@acme\\tooly\\bin\\tooly.js',
      'npm',
      'npm i -g @acme/tooly',
    ],
    [
      '/home/me/.config/yarn/global/node_modules/@acme/tooly/bin/tooly.js',
      'yarn',
      'yarn global add @acme/tooly',
    ],
    [
      'C:\\Users\\me\\AppData\\Local\\Yarn\\Data\\global\\node_modules\\@acme\\tooly\\bin\\tooly.js',
      'yarn',
      'yarn global add @acme/tooly',
    ],
    [
      '/home/me/.volta/tools/image/packages/@acme/tooly/lib/node_modules/@acme/tooly/bin/tooly.js',
      'volta',
      'volta install @acme/tooly',
    ],
  ])('%s is %s', async (script, kind, command) => {
    expect(installKind(script)).toBe(kind)
    expect(upgradeCommand(kind, PKG)).toBe(command)
    const c = ctx(STDERR)
    await app(check({ script })).run(['status'], c)
    expect(c.io.err).toContain(`Upgrade with: ${command}\n`)
  })

  test.each([
    '/home/me/project/node_modules/@acme/tooly/bin/tooly.js',
    '/home/me/project/node_modules/.pnpm/@acme+tooly@0.20.5/node_modules/@acme/tooly/bin/tooly.js',
    '/opt/tools/tooly/bin/tooly.js',
  ])('%s, not a global install, gets no command', async (script) => {
    expect(installKind(script)).toBeNull()
    const v = ctx(BOTH)
    await app(check({ script })).run(['--version'], v)
    expect(v.io.out).toBe('tooly 0.20.5 (0.27.1 available)\n')
    now += DAY
    const c = ctx(STDERR)
    await app(check({ script })).run(['status'], c)
    expect(c.io.err).toMatch(/^tooly: 0\.27\.1 is available; this is 0\.20\.5\.\n/)
  })

  test('install overrides what the path says', async () => {
    const c = ctx(BOTH)
    await app(check({ install: 'pnpm' })).run(['--version'], c)
    expect(c.io.out).toBe('tooly 0.20.5 (0.27.1 available: pnpm add -g @acme/tooly)\n')
  })
})

describe('runMain', () => {
  async function exitOf(run: () => Promise<void>): Promise<number | string | null | undefined> {
    const before = process.exitCode
    try {
      await run()
      return process.exitCode
    } finally {
      process.exitCode = before ?? 0
    }
  }

  test('with update, answers --version and prints the notice after main', async () => {
    const v = ctx(BOTH)
    await exitOf(() =>
      runMain(() => 0, {
        name: 'tooly',
        version: '0.20.5',
        update: check(),
        context: v,
        argv: ['--version'],
      }),
    )
    expect(v.io.out).toBe('tooly 0.20.5 (0.27.1 available: npm i -g @acme/tooly)\n')

    const c = ctx(STDERR)
    const code = await exitOf(() =>
      runMain(
        (_, mainCtx) => {
          mainCtx.io.stdout('done\n')
          return 3
        },
        { name: 'tooly', version: '0.20.5', update: check(), context: c, argv: ['go'] },
      ),
    )
    expect(code).toBe(3)
    expect(c.io.out).toBe('done\n')
    expect(c.io.err).toMatch(/^tooly: 0\.27\.1 is available; this is 0\.20\.5\./)
  })

  test('prints the notice after a thrown error too', async () => {
    const c = ctx(STDERR)
    await exitOf(() =>
      runMain(
        () => {
          throw new Error('boom')
        },
        { name: 'tooly', version: '0.20.5', update: check(), context: c, argv: [] },
      ),
    )
    expect(c.io.err).toMatch(/^tooly: boom\ntooly: 0\.27\.1 is available/)
  })

  test('leaves --version and the notice to an app given update', async () => {
    const a = app()
    const v = ctx(BOTH)
    await exitOf(() =>
      runMain(a.main, { name: 'tooly', version: '0.20.5', context: v, argv: ['--version'] }),
    )
    expect(v.io.out).toBe('tooly 0.20.5 (0.27.1 available: npm i -g @acme/tooly)\n')

    now += DAY
    const c = ctx(STDERR)
    await exitOf(() =>
      runMain(a.main, {
        name: 'tooly',
        version: '0.20.5',
        update: check(),
        context: c,
        argv: ['status'],
      }),
    )
    expect(c.io.err.match(/is available/g)).toHaveLength(1)
  })

  test('without update, --version is the plain line', async () => {
    const c = ctx(BOTH)
    await exitOf(() =>
      runMain(() => 0, { name: 'tooly', version: '0.20.5', context: c, argv: ['--version'] }),
    )
    expect(c.io.out).toBe('tooly 0.20.5\n')
    expect(calls).toEqual([])
  })
})
