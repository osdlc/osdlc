/** The `workstation-cleaner` CLI driven in process: exit codes, refusals, and plan to receipt through fake plugins and the real git plugin. */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'
import { fakeNeverExited, fakeRunner } from '@osdlc/command-seam/testing'
import { Git } from '@osdlc/typed-git'
import { IDENTITY, makeBareAndWorker, makeGitFixture } from '@osdlc/typed-git/testing'

import { main, tildeId, untildeId, untildeSpare, type MainDeps } from '../src/cli.ts'
import { configFile, hostDirs, unreadConfigs } from '../src/config.ts'
import { PLAN_VERSION, parsePlan } from '../src/plan.ts'
import {
  BUILT_IN_PLUGINS,
  cargoPlugin,
  descriptorPlugin,
  orcaPlugin,
  parseDescriptor,
  pluginKit,
  type Candidate,
  type Objection,
  type Plugin,
  type Receipt,
  type RefCandidate,
} from '../src/index.ts'
import { fakeRunner as kitRunner, tempHome } from '../src/testing.ts'
import {
  CLASS_PLUGIN,
  FIXTURE,
  FIXTURE_PLUGIN,
  exporting,
  nodeModules,
} from './fixtures/packages.ts'
import { plain } from './plain.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
  vi.unstubAllEnvs()
})

// These tests run `clean --yes` with the shipped plugins. One that read this process's environment
// in place of the run's would find no one's own home: it is a temporary folder here, not a test's.
const HOME_VARS = [
  'HOME',
  'USERPROFILE',
  'VSCODE_APPDATA',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'CLAUDE_CONFIG_DIR',
  'npm_config_prefix',
]
let nobody = ''
beforeEach(() => {
  nobody = tempDir()
  for (const name of HOME_VARS) vi.stubEnv(name, nobody)
})

test('a run whose env lacks a home folder variable finds only the empty decoy', () => {
  expect([HOME_VARS.map((name) => process.env[name]), readdirSync(nobody)]).toEqual([
    HOME_VARS.map(() => nobody),
    [],
  ])
})

/**
 * The variables beside HOME that a shipped plugin or descriptor finds one of this machine's
 * folders through. A run these tests start gets each as the empty decoy, whatever this process
 * holds, and no other `npm_config_*` (npm reads its prefix from one).
 */
const RUN_HOME_VARS = [
  ...HOME_VARS.filter((name) => name !== 'HOME'),
  'APPDATA',
  'LOCALAPPDATA',
  'PREFIX',
  'CARGO_HOME',
  'RUSTUP_HOME',
  'NVM_DIR',
  'VOLTA_HOME',
  'GOPATH',
  'GOMODCACHE',
  'GOCACHE',
  'GRADLE_USER_HOME',
  'HF_HOME',
  'HF_HUB_CACHE',
  'HUGGINGFACE_HUB_CACHE',
  'PIP_CACHE_DIR',
  'PNPM_HOME',
  'UV_CACHE_DIR',
  'YARN_CACHE_FOLDER',
]

test("a run's env holds no home folder variable of this process's", () => {
  for (const name of RUN_HOME_VARS) vi.stubEnv(name, '/machine')
  vi.stubEnv('npm_config_userconfig', '/machine/.npmrc')
  vi.stubEnv('NPM_CONFIG_CACHE', '/machine/.npm')
  const { env, home } = setup()
  expect(env.HOME).toBe(home)
  expect(RUN_HOME_VARS.filter((name) => env[name] !== nobody)).toEqual([])
  expect(Object.keys(env).filter((name) => /^npm_config_/i.test(name))).toEqual([
    'npm_config_prefix',
  ])
  expect(Object.values(env).filter((value) => value.startsWith('/machine'))).toEqual([])
})

/** The sha256 of `file`'s bytes, in hex, as a plan records a descriptor's. */
const sha256Of = (file: string): string =>
  createHash('sha256').update(readFileSync(file)).digest('hex')

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'workstation-cleaner-cli-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Runs git in `cwd`, throwing on failure; returns its trimmed stdout. */
const git = (cwd: string, args: string[]): string =>
  new Git(cwd, { env: { ...IDENTITY } }).rawChecked(args).stdout.trim()

const sh = (cwd: string, args: string[]): void => void git(cwd, args)

/** A repository with a merged branch and an unmerged one. */
function repo(): string {
  const dir = tempDir()
  makeGitFixture({ dir, initialBranch: 'main' })
  sh(dir, ['commit', '--allow-empty', '-m', 'initial'])
  sh(dir, ['branch', 'merged-a'])
  sh(dir, ['checkout', '-q', '-b', 'topic'])
  sh(dir, ['commit', '--allow-empty', '-m', 'wip'])
  sh(dir, ['checkout', '-q', 'main'])
  return dir
}

/** A repository whose `main` is pushed to a bare remote, plus an unmerged branch `topic`. */
function pushedRepo(): { dir: string; bare: string } {
  const pair = makeBareAndWorker({ parent: tempDir() })
  const dir = pair.worker.dir
  sh(dir, ['commit', '--allow-empty', '-m', 'initial'])
  sh(dir, ['push', '-q', '-u', 'origin', 'main'])
  sh(dir, ['checkout', '-q', '-b', 'topic'])
  sh(dir, ['commit', '--allow-empty', '-m', 'wip'])
  sh(dir, ['checkout', '-q', 'main'])
  return { dir, bare: pair.bare.dir }
}

/** The archive branches on the remote `bare`. */
const archives = (bare: string): string[] =>
  git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/archive/'])
    .split('\n')
    .filter((l) => l !== '')

function setup(): { home: string; cwd: string; env: Record<string, string> } {
  const home = tempDir()
  return {
    home,
    cwd: tempDir(),
    env: {
      ...Object.fromEntries(
        Object.entries(process.env as Record<string, string>).filter(
          ([name]) => !/^npm_config_/i.test(name),
        ),
      ),
      ...Object.fromEntries(RUN_HOME_VARS.map((name) => [name, nobody])),
      // HOME puts the cursor plugin's agent worktrees in the test's home.
      HOME: home,
      WORKSTATION_CLEANER_ROOT: home,
    },
  }
}

/**
 * The shipped plugins these tests run, which look only inside the decoy home (cursor for its
 * agents' worktrees under HOME). Every other one is skipped: orca talks to this machine's Orca
 * and sweeps every repository it lists, cargo runs its rustup, which on a macOS runner took half
 * a minute a run, and docker talks to its Docker.
 */
const TESTED_PLUGINS = ['git', 'node', 'cursor']

async function run(argv: string[], cwd: string, env: Record<string, string>, deps: MainDeps = {}) {
  const ctx = captureContext({ cwd, env })
  const phase = ['status', 'plan', 'clean'].includes(argv[0] ?? '')
  const skip = BUILT_IN_PLUGINS.map((d) => d.name)
    .filter((n) => !TESTED_PLUGINS.includes(n))
    .flatMap((n) => ['--skip-plugin', n])
  const args = phase && deps.plugins === undefined ? [...argv, ...skip] : argv
  // The shipped descriptors would make each run depend on this machine: their detection looks for
  // tools on its PATH, and their in-use checks read its process table.
  const shippedDescriptors = deps.shippedDescriptors ?? tempDir()
  const code = await main(args, ctx, { confirm: () => null, ...deps, shippedDescriptors })
  return { code, out: ctx.io.out, err: ctx.io.err }
}

/** `clean --yes` of `dir`'s unmerged branch `topic`, with `flags` such as `--archive`. */
const cleanTopic = (dir: string, env: Record<string, string>, ...flags: string[]) =>
  run(
    ['clean', ...flags, '--pick', `branch:${dir}:topic`, '--allow', 'abandon-unmerged', '--yes'],
    dir,
    env,
  )

/** A plugin that owns one candidate, `artifact:cache`, and records what it is asked to delete. */
function fake(
  name = 'fake',
  extra: { objections?: Objection[]; candidate?: Partial<RefCandidate> } = {},
): Plugin & { removed: string[] } {
  const removed: string[] = []
  return {
    name,
    detect: () => true,
    discover: () => [
      {
        id: `artifact:${name}`,
        kind: 'artifact',
        ref: name,
        owner: name,
        why: 'idle for a week',
        evidence: { bytes: 10 },
        ...extra.candidate,
      },
    ],
    object: () => extra.objections ?? [],
    delete: (c) => {
      removed.push(c.id)
      return `removed ${c.ref}`
    },
    removed,
  }
}

describe('phases', () => {
  test('the bare command explains the phases and exits 2; nothing runs', async () => {
    const { env, cwd } = setup()
    const plugin = fake()
    const r = await run([], cwd, env, { plugins: [plugin] })
    expect(r.code).toBe(2)
    expect(r.err).toContain('Nothing ran. Name a phase')
    expect(r.out).toBe('')
    expect((await run(['--help'], cwd, env)).code).toBe(0)
  })

  test('a word that is no phase is refused with exit 2', async () => {
    const { env, cwd } = setup()
    const r = await run([cwd], cwd, env)
    expect(r.code).toBe(2)
    expect(r.err).toContain('is not a phase')
  })

  test('as root status, plan, clean and plugins are refused with exit 1 and nothing runs; config and --help still answer', async () => {
    const { env, cwd } = setup()
    const plugin = fake()
    for (const phase of ['status', 'plan', 'clean', 'plugins']) {
      const r = await run([phase, '--yes'], cwd, env, { plugins: [plugin], uid: 0 })
      expect(r.code).toBe(1)
      expect(r.err).toContain('refusing to run as root')
    }
    expect(plugin.removed).toEqual([])
    const config = await run(['config'], cwd, env, { uid: 0 })
    expect([config.code, config.err]).toEqual([0, ''])
    expect((await run(['--help'], cwd, env, { uid: 0 })).code).toBe(0)
  })
})

describe('status', () => {
  test("the config's targets may be one folder of checkouts, and an empty one is said to be", async () => {
    const { env, home } = setup()
    const app = join(home, 'dev', 'owner', 'app')
    mkdirSync(app, { recursive: true })
    makeGitFixture({ dir: app, initialBranch: 'main' })
    const target = join(app, 'packages', 'rust', 'target')
    mkdirSync(join(target, 'debug', '.fingerprint'), { recursive: true })
    writeFileSync(join(app, 'packages', 'rust', 'Cargo.toml'), '[package]\n')
    for (const file of ['CACHEDIR.TAG', 'debug/.fingerprint/a']) {
      writeFileSync(join(target, file), '')
    }
    mkdirSync(join(home, 'empty'))
    const file = join(home, 'config.json')
    const status = (targets: string[]) => {
      writeFileSync(file, JSON.stringify({ targets }))
      const plugins = [cargoPlugin({ idleHours: 0, which: () => undefined })]
      return run(['status', '--config', file], home, env, { plugins })
    }
    const found = await status(['~/dev'])
    expect(found.code).toBe(0)
    expect(found.out).toContain('artifact:~/dev/owner/app/packages/rust/target')
    expect(found.err).toBe('')
    const none = await status(['~/empty'])
    expect(none.code).toBe(10)
    expect(none.err).toContain(
      `cargo: no git checkout was found under the target ${join(home, 'empty')}`,
    )
  })

  test('the real git plugin lists the merged branch as delete and the unmerged one as review', async () => {
    const { env } = setup()
    const r = await run(['status'], repo(), env)
    expect(r.code).toBe(0)
    expect(r.out).toContain('plugins: git')
    expect(r.out).toMatch(/delete\s+-\s+branch:.*:merged-a/)
    // Its commits are on no remote and no other branch: lost.
    expect(r.out).toMatch(/review\s+lost\s+branch:.*:topic/)
    expect(r.out).toContain('protest abandon-unmerged (git)')
  })

  test("git's worktree in Cursor's agent worktrees under HOME is refused, and the cursor plugin is detected by them", async () => {
    const { env, home } = setup()
    const dir = repo()
    const wt = join(home, '.cursor', 'worktrees', 'repo', 'wt')
    sh(dir, ['worktree', 'add', '-q', wt, 'merged-a'])
    const r = await run(['status', '--all-rows', '--format', 'json'], dir, env)
    const doc = JSON.parse(r.out)
    expect(doc.plugins).toContain('cursor')
    expect(doc.candidates.map((c: Candidate) => c.id)).toContain(`worktree:${wt}`)
    expect(doc.objections).toContainEqual(
      expect.objectContaining({
        by: 'workstation-cleaner',
        candidate: `worktree:${wt}`,
        code: 'agent-worktree',
      }),
    )
  })

  test("the config's agentFolders, with `~` for HOME, refuse git's worktree in them and leave one beside them", async () => {
    const { env, home } = setup()
    const dir = repo()
    sh(dir, ['branch', 'merged-b'])
    const inside = join(home, 'agents', 'repo', 'wt')
    const beside = join(home, 'agents-old', 'wt')
    sh(dir, ['worktree', 'add', '-q', inside, 'merged-a'])
    sh(dir, ['worktree', 'add', '-q', beside, 'merged-b'])
    const file = join(home, 'config.json')
    writeFileSync(file, JSON.stringify({ agentFolders: ['~/agents'] }))
    const r = await run(['status', '--all-rows', '--format', 'json', '--config', file], dir, env)
    const doc = JSON.parse(r.out)
    const refusals = (id: string) =>
      doc.objections.filter((o: Objection) => o.candidate === id && o.code === 'agent-worktree')
    expect(plain(refusals(`worktree:${inside}`))).toEqual([
      {
        by: 'workstation-cleaner',
        candidate: `worktree:${inside}`,
        level: 'refuse',
        code: 'agent-worktree',
        reason: `it is in ${join(home, 'agents')}, where a coding agent keeps its worktrees`,
      },
    ])
    expect(doc.candidates.map((c: Candidate) => c.id)).toContain(`worktree:${beside}`)
    expect(refusals(`worktree:${beside}`)).toEqual([])
    // The plan shows it skipped, with the reason.
    const text = await run(['plan', '--config', file], dir, env)
    expect(text.out).toMatch(/where a coding agent keeps its worktrees/)
  })

  test('json carries the candidates and objections', async () => {
    const { env, cwd } = setup()
    const r = await run(['status', '--format', 'json'], cwd, env, { plugins: [fake()] })
    const doc = JSON.parse(r.out)
    expect(doc.plugins).toEqual(['fake'])
    expect(doc.candidates.map((c: Candidate) => c.id)).toEqual(['artifact:fake'])
  })

  test("a plugin's detect note is a warning line naming it, and the json carries it under notes", async () => {
    const { env, cwd } = setup()
    const degraded: Plugin = {
      ...fake('orcish'),
      detect: () => ({
        active: true,
        note: 'installed but not running; its worktrees are refused',
      }),
    }
    const asleep: Plugin = {
      ...fake('sleepy'),
      detect: () => ({ active: false, note: 'not set up' }),
    }
    const plugins = [degraded, asleep]
    const text = await run(['status'], cwd, env, { plugins })
    expect(text.err).toContain('orcish: installed but not running; its worktrees are refused')
    expect(text.err).toContain('sleepy: not set up')
    expect(text.out).toContain('plugins: orcish\n')
    const doc = JSON.parse((await run(['status', '--format', 'json'], cwd, env, { plugins })).out)
    expect(doc.notes).toEqual({
      orcish: 'installed but not running; its worktrees are refused',
      sleepy: 'not set up',
    })
  })

  describe('a plugin that reads state outside home, in a HOME that is not the account’s', () => {
    const HINT =
      '; set plugins.daemon.outsideHome: true in the config to run it, or name it in --plugin with every other plugin to run (--plugin runs only those)'
    const NOTE = `skipped: HOME is not your real home, and this plugin reads state outside it${HINT}`
    const daemon = (asked: string[]): Plugin => ({
      ...fake('daemon'),
      readsOutsideHome: true,
      detect: () => (asked.push('detect'), true),
    })

    test('status leaves it out with the note as a warning, and never asks its detect', async () => {
      const { env, cwd } = setup()
      const asked: string[] = []
      const plugins = [fake(), daemon(asked)]
      const text = await run(['status'], cwd, env, { plugins })
      expect(text.code).toBe(0)
      expect(text.err).toContain(`daemon: ${NOTE}`)
      expect(text.out).toContain('plugins: fake\n')
      const doc = JSON.parse((await run(['status', '--format', 'json'], cwd, env, { plugins })).out)
      expect(doc.plugins).toEqual(['fake'])
      expect(doc.notes).toEqual({ daemon: NOTE })
      expect(doc.candidates.map((c: Candidate) => c.id)).toEqual(['artifact:fake'])
      expect(asked).toEqual([])
    })

    test('--plugin runs it', async () => {
      const { env, cwd } = setup()
      const asked: string[] = []
      const r = await run(['status', '--plugin', 'daemon', '--format', 'json'], cwd, env, {
        plugins: [fake(), daemon(asked)],
      })
      const doc = JSON.parse(r.out)
      expect(doc.plugins).toEqual(['daemon'])
      expect(doc.notes).toEqual({})
      expect(asked).toEqual(['detect'])
    })

    test('outsideHome: true in the config runs it beside the others, in status and plugins', async () => {
      const { env, cwd, home } = setup()
      const file = join(home, 'c.json')
      writeFileSync(file, JSON.stringify({ plugins: { daemon: { outsideHome: true } } }))
      const asked: string[] = []
      const plugins = [fake(), daemon(asked)]
      const r = await run(['status', '--config', file, '--format', 'json'], cwd, env, { plugins })
      expect(JSON.parse(r.out).plugins).toEqual(['fake', 'daemon'])
      const listed = await run(['plugins', '--config', file, '--format', 'json'], cwd, env, {
        plugins,
      })
      const row = JSON.parse(listed.out).plugins.find((x: { name: string }) => x.name === 'daemon')
      expect(row).toMatchObject({ enabled: true, detected: true, note: null })
      expect(asked).toEqual(['detect', 'detect'])
    })

    test('enabled: true, as config --format json prints it, does not run it', async () => {
      const { env, cwd, home } = setup()
      const file = join(home, 'c.json')
      writeFileSync(file, JSON.stringify({ plugins: { daemon: { enabled: true } } }))
      const asked: string[] = []
      const r = await run(['status', '--config', file, '--format', 'json'], cwd, env, {
        plugins: [fake(), daemon(asked)],
      })
      expect(JSON.parse(r.out).plugins).toEqual(['fake'])
      expect(asked).toEqual([])
    })

    test('the plugins settings config --format json prints, written back as the config, keep orca out', async () => {
      const { env, cwd, home } = setup()
      const printed = JSON.parse((await run(['config', '--format', 'json'], cwd, env)).out)
      expect(printed.plugins.orca).toEqual({ enabled: true, outsideHome: false, repos: true })
      expect(printed.plugins.git).toEqual({ enabled: true })
      const file = join(home, 'c.json')
      writeFileSync(file, JSON.stringify({ plugins: printed.plugins }))
      const cli = fakeRunner(() => ({ stdout: '{"ok":true,"result":{}}' }))
      const r = await run(['status', '--config', file, '--format', 'json'], cwd, env, {
        plugins: [fake(), orcaPlugin({ orca: cli.runner })],
      })
      expect(JSON.parse(r.out).plugins).toEqual(['fake'])
      expect(cli.calls).toEqual([])
    })

    test('plugins says to set outsideHome in the config, since it takes no --plugin', async () => {
      const { env, cwd } = setup()
      const r = await run(['plugins'], cwd, env, { plugins: [daemon([])] })
      expect(r.out).toContain(
        '  daemon  given  not detected; note: skipped: HOME is not your real home, and this plugin reads state outside it; set plugins.daemon.outsideHome: true in the config to run it\n',
      )
    })

    test('it runs when the account’s home is the run’s', async () => {
      const { env, cwd, home } = setup()
      const asked: string[] = []
      const r = await run(['status', '--format', 'json'], cwd, env, {
        plugins: [fake(), daemon(asked)],
        accountHome: home,
      })
      expect(JSON.parse(r.out).plugins).toEqual(['fake', 'daemon'])
      expect(asked).toEqual(['detect'])
    })

    test('an account home that cannot be read counts as another one', async () => {
      const { env, cwd } = setup()
      const asked: string[] = []
      const r = await run(['status', '--format', 'json'], cwd, env, {
        plugins: [daemon(asked)],
        accountHome: null,
      })
      expect(JSON.parse(r.out).notes).toEqual({
        daemon: `skipped: your real home could not be found, and this plugin reads state outside it${HINT}`,
      })
      expect(asked).toEqual([])
    })
  })

  test('targetsGiven: true for targets on the command line or in the config, false for the folder it runs in', async () => {
    const { env, home, cwd } = setup()
    const seen: boolean[] = []
    const plugin: Plugin = {
      ...fake(),
      detect: (c) => {
        seen.push(c.targetsGiven)
        return true
      },
    }
    const config = join(home, 'c.json')
    writeFileSync(config, JSON.stringify({ targets: [cwd] }))
    await run(['status'], cwd, env, { plugins: [plugin] })
    await run(['status', cwd], cwd, env, { plugins: [plugin] })
    await run(['status', '--config', config], cwd, env, { plugins: [plugin] })
    expect(seen).toEqual([false, true, true])

    // A plan keeps it, so clean --plan tells the plugins the same.
    seen.length = 0
    const planFile = join(home, 'plan.json')
    await run(['plan', '-o', planFile], cwd, env, { plugins: [plugin] })
    expect(JSON.parse(readFileSync(planFile, 'utf8')).targetsGiven).toBe(false)
    await run(['clean', '--plan', planFile, '--dry-run'], cwd, env, { plugins: [plugin] })
    await run(['plan', cwd, '-o', planFile], cwd, env, { plugins: [plugin] })
    await run(['clean', '--plan', planFile, '--dry-run'], cwd, env, { plugins: [plugin] })
    expect(seen).toEqual([false, false, true, true])
  })

  test('a refused candidate is hidden unless --all-rows', async () => {
    const { env, cwd } = setup()
    const objections: Objection[] = [
      { by: 'fake', candidate: 'artifact:fake', level: 'refuse', code: 'busy', reason: 'in use' },
    ]
    const plugins = [fake('fake', { objections })]
    expect((await run(['status'], cwd, env, { plugins })).out).not.toContain('artifact:fake')
    expect((await run(['status', '--all-rows'], cwd, env, { plugins })).out).toMatch(
      /refused\s+-\s+artifact:fake/,
    )
  })

  test('with nothing found it exits 10', async () => {
    const { env, cwd } = setup()
    expect(
      (await run(['status'], cwd, env, { plugins: [{ name: 'empty', detect: () => true }] })).code,
    ).toBe(10)
  })

  test('--plugin and --skip-plugin choose among plugins', async () => {
    const { env, cwd } = setup()
    const plugins = [fake('a'), fake('b')]
    const ids = async (argv: string[]) =>
      JSON.parse((await run(['status', ...argv, '--format', 'json'], cwd, env, { plugins })).out)
        .plugins
    expect(await ids(['--plugin', 'a'])).toEqual(['a'])
    expect(await ids(['--skip-plugin', 'a'])).toEqual(['b'])
  })

  test('--adapter, the old name of --plugin, is an unknown option', async () => {
    const { env, cwd } = setup()
    for (const phase of ['status', 'plan', 'clean']) {
      const r = await run([phase, '--adapter', 'a'], cwd, env, { plugins: [fake('a')] })
      expect(r.code).toBe(2)
      expect(r.err).toContain("unknown option '--adapter'")
    }
  })

  test('--worktrees and --branches narrow the git candidates, as in repo-cleaner', async () => {
    const { env } = setup()
    const dir = repo()
    const ids = async (argv: string[]) =>
      JSON.parse(
        (await run(['status', '--plugin', 'git', ...argv, '--format', 'json'], dir, env)).out,
      ).candidates.map((c: Candidate) => c.kind)
    expect(new Set(await ids([]))).toEqual(new Set(['branch']))
    expect(await ids(['--worktrees'])).toEqual([])
    expect(new Set(await ids(['--branches']))).toEqual(new Set(['branch']))
  })

  test('targets come from the config file when none is named', async () => {
    const { env, home } = setup()
    const config = join(home, 'c.json')
    writeFileSync(config, JSON.stringify({ targets: [repo()] }))
    const r = await run(['status', '--config', config], tempDir(), env)
    expect(r.out).toContain('merged-a')
  })

  test('a bad config and an unknown plugin are refused with exit 2', async () => {
    const { env, home, cwd } = setup()
    const config = join(home, 'c.json')
    writeFileSync(config, '{"targets": 3}')
    expect((await run(['status', '--config', config], cwd, env)).code).toBe(2)
    expect((await run(['status', '--plugin', 'nope'], cwd, env)).code).toBe(2)
    expect((await run(['status', '--skip-plugin', 'nope'], cwd, env)).code).toBe(2)
    writeFileSync(config, JSON.stringify({ plugins: { cargo: { idleHours: 'soon' } } }))
    const bad = await run(['status', '--config', config], cwd, env)
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('plugins.cargo.idleHours')
    // A name no plugin has may be a descriptor this run does not load: status warns, clean stops.
    writeFileSync(config, JSON.stringify({ plugins: { ghost: {} } }))
    const r = await run(['status', '--config', config], cwd, env)
    expect(r.code).not.toBe(2)
    expect(r.err).toContain('config names no plugin ghost')
    const clean = await run(['clean', '--config', config, '--yes'], cwd, env)
    expect(clean.code).toBe(2)
    expect(clean.err).toContain('config names no plugin ghost')
  })

  test('a config entry for a plugin nobody has is a warning, and the run goes on', async () => {
    const { env, home, cwd } = setup()
    const config = join(home, 'c.json')
    writeFileSync(config, JSON.stringify({ plugins: { gti: {} } }))
    const r = await run(['status', '--config', config], cwd, env, { plugins: [fake()] })
    expect(r.code).toBe(0)
    expect(r.err).toContain('config names no plugin gti')
    expect(r.out).toContain('artifact:fake')
  })

  test('a plan records the config warning; config knows injected plugins', async () => {
    const { env, home, cwd } = setup()
    const config = join(home, 'c.json')
    writeFileSync(config, JSON.stringify({ plugins: { gti: {}, fake: {} } }))
    const planFile = join(home, 'plan.json')
    const plugin = fake()
    const plugins = [plugin]
    const planned = await run(['plan', '--config', config, '-o', planFile], cwd, env, { plugins })
    expect(planned.code).toBe(0)
    expect(planned.err).toContain(
      'config names no plugin gti; a descriptor of that name is not loaded',
    )
    const said = 'config plugins.gti: no plugin had this name when this plan was made'
    expect(JSON.parse(readFileSync(planFile, 'utf8')).warnings).toEqual([said])
    const r = await run(['config', '--config', config], cwd, env, { plugins })
    // Only gti: the injected fake is known.
    expect(r.err).toContain('config names no plugin gti;')
    expect(r.err).not.toMatch(/no plugin[^;\n]*fake/)
    // Fixed as told, the plan runs, and its receipt does not say clean refused.
    writeFileSync(config, JSON.stringify({ plugins: { fake: {} } }))
    const receipt = join(home, 'receipt.json')
    const argv = ['clean', '--config', config, '--plan', planFile, '--yes', '--receipt', receipt]
    expect((await run(argv, cwd, env, { plugins })).code).toBe(0)
    expect(plugin.removed).toEqual(['artifact:fake'])
    expect(JSON.parse(readFileSync(receipt, 'utf8')).warnings).toEqual([said])
  })

  test('with the shipped plugins, only an unknown name warns, and --format json carries it', async () => {
    const { env, home, cwd } = setup()
    const config = join(home, 'c.json')
    writeFileSync(config, JSON.stringify({ plugins: { node: { enabled: false }, gti: {} } }))
    const r = await run(['status', '--config', config, '--format', 'json'], cwd, env)
    // 10: the shipped plugins may find nothing in a fresh directory.
    expect([0, 10]).toContain(r.code)
    const warnings: string[] = JSON.parse(r.out).warnings
    expect(warnings).toContain(
      'config names no plugin gti; a descriptor of that name is not loaded',
    )
    expect(warnings.some((w) => /no plugin[^;]*node/.test(w) || w.includes('plugins.node'))).toBe(
      false,
    )
  })

  test('clean refuses a config naming a plugin nobody has, before it deletes anything', async () => {
    const { env, home, cwd } = setup()
    const config = join(home, 'c.json')
    writeFileSync(config, JSON.stringify({ plugins: { fkae: { enabled: false } } }))
    const plugin = fake()
    const planFile = join(home, 'plan.json')
    const planned = await run(['plan', '--config', config, '-o', planFile], cwd, env, {
      plugins: [plugin],
    })
    expect(planned.code).toBe(0)
    for (const argv of [
      ['clean', '--config', config, '--yes'],
      ['clean', '--config', config, '--plan', planFile, '--yes'],
      ['clean', '--config', config, '--dry-run'],
    ]) {
      const r = await run(argv, cwd, env, { plugins: [plugin] })
      expect(r.code).toBe(2)
      expect(r.err).toContain('config names no plugin fkae')
    }
    expect(plugin.removed).toEqual([])
  })

  test('a package key names a package: config warns of one not installed, clean refuses to run without it, and a shipped plugin refuses the key', async () => {
    const { env, home, cwd } = setup()
    const config = join(home, 'c.json')
    writeFileSync(config, JSON.stringify({ plugins: { podman: { package: '@x/podman' } } }))
    const r = await run(['config', '--config', config], cwd, env)
    expect(r.code).toBe(0)
    expect(r.err).toContain('plugins.podman.package: @x/podman is not installed')
    const argv = ['clean', '--config', config, '--yes']
    const refused = await run(argv, cwd, env)
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('clean runs only with every plugin it would use')
    writeFileSync(config, JSON.stringify({ plugins: { git: { package: '@x/git' } } }))
    expect((await run(['config', '--config', config], cwd, env)).code).toBe(2)
  })

  test('config shows only the plugins a run would build', async () => {
    const { env, home, cwd } = setup()
    const config = join(home, 'c.json')
    writeFileSync(config, JSON.stringify({ plugins: { git: { enabled: false } } }))
    const r = await run(['config', '--config', config], cwd, env, { plugins: [fake()] })
    expect(r.code).toBe(0)
    expect(r.err).toContain('config names no plugin git')
    expect(r.out).not.toContain('plugins.git')
    const json = await run(['config', '--config', config, '--format', 'json'], cwd, env, {
      plugins: [fake()],
    })
    expect(JSON.parse(json.out).plugins).toEqual({})
  })

  test('there are no profiles: --profile is an unknown option and a profiles key is refused', async () => {
    const { env, home, cwd } = setup()
    const flag = await run(['status', '--profile', 'x'], cwd, env)
    expect(flag.code).toBe(2)
    expect(flag.err).toContain("unknown option '--profile'")
    const config = join(home, 'c.json')
    writeFileSync(config, JSON.stringify({ profiles: { deep: { idleHours: 0 } } }))
    const r = await run(['status', '--config', config], cwd, env)
    expect(r.code).toBe(2)
    expect(r.err).toContain('profiles')
  })
})

describe('plugins', () => {
  /** The real orca plugin over a fake `orca` CLI whose `status` says the app is not reachable. */
  const orcaDown = () => {
    const ok = (result: unknown) => ({ stdout: JSON.stringify({ id: 'x', ok: true, result }) })
    const cli = fakeRunner((argv) =>
      argv[0] === 'status' ? ok({ runtime: { reachable: false } }) : undefined,
    )
    return orcaPlugin({ orca: cli.runner })
  }

  const plugins = (): Plugin[] => [
    { ...fake('git'), roots: () => ['/cache/git'] },
    fake('cargo'),
    { ...fake('node'), detect: () => false },
    orcaDown(),
  ]

  /** A config that runs orca although the test's HOME is not the account's. */
  const orcaOn = (home: string, plugins: Record<string, unknown> = {}): string => {
    const file = join(home, 'orca-on.json')
    writeFileSync(file, JSON.stringify({ plugins: { orca: { outsideHome: true }, ...plugins } }))
    return file
  }

  test('in a HOME that is not the account’s, orca is not detected, with the note saying how to run it, and Orca is not asked', async () => {
    const { env, cwd } = setup()
    const ok = (result: unknown) => ({ stdout: JSON.stringify({ id: 'x', ok: true, result }) })
    const cli = fakeRunner(() => ok({ runtime: { reachable: true } }))
    const r = await run(['plugins'], cwd, env, { plugins: [orcaPlugin({ orca: cli.runner })] })
    expect(r.code).toBe(0)
    expect(r.out).toBe(
      [
        `targets: ${cwd}`,
        '  orca  built-in  not detected; note: skipped: HOME is not your real home, and this plugin reads state outside it; it still refuses what it can tell without reading outside it; set plugins.orca.outsideHome: true in the config to run it',
        '',
      ].join('\n'),
    )
    expect(cli.calls).toEqual([])
  })

  test('Orca not running shows as detected with its note, beside each plugin’s own source (orca built in, though main was handed it), detection and roots', async () => {
    const { env, cwd, home } = setup()
    const r = await run(['plugins', '--config', orcaOn(home)], cwd, env, { plugins: plugins() })
    expect(r.code).toBe(0)
    expect(r.err).toBe('')
    expect(r.out).toBe(
      [
        `targets: ${cwd}`,
        '  git    given     detected; roots: /cache/git',
        '  cargo  given     detected; roots: none, the targets alone',
        '  node   given     not detected',
        '  orca   built-in  detected; roots: none, the targets alone; note: Orca is installed but not running',
        '',
      ].join('\n'),
    )
  })

  test('json carries every plugin, and one the config disables is listed without running detect', async () => {
    const { env, cwd, home } = setup()
    const file = orcaOn(home, { cargo: { enabled: false } })
    const all = plugins()
    let asked = false
    all[1] = { ...all[1]!, detect: () => (asked = true) }
    const r = await run(['plugins', '--config', file, '--format', 'json'], cwd, env, {
      plugins: all,
    })
    expect(r.code).toBe(0)
    expect(asked).toBe(false)
    expect(JSON.parse(r.out)).toEqual({
      targets: [cwd],
      ignore: [],
      warnings: [],
      plugins: [
        {
          name: 'git',
          source: 'given',
          enabled: true,
          detected: true,
          reason: null,
          roots: ['/cache/git'],
          rootsFailed: null,
          selfRoots: [],
          note: null,
          vars: [],
        },
        {
          name: 'cargo',
          source: 'given',
          enabled: false,
          detected: false,
          reason: 'plugins.cargo.enabled is false',
          roots: [],
          rootsFailed: null,
          selfRoots: [],
          note: null,
          vars: [],
        },
        {
          name: 'node',
          source: 'given',
          enabled: true,
          detected: false,
          reason: null,
          roots: [],
          rootsFailed: null,
          selfRoots: [],
          note: null,
          vars: [],
        },
        {
          name: 'orca',
          source: 'built-in',
          enabled: true,
          detected: true,
          reason: null,
          roots: [],
          rootsFailed: null,
          selfRoots: [],
          note: 'Orca is installed but not running',
          vars: [],
        },
      ],
    })
  })

  /** Go's module cache: GOMODCACHE, then `go env`, then under GOPATH; a build cache under XDG_CACHE_HOME; and a folder with no value. */
  const GO = `descriptor: 1
detect:
  any: [{ onPath: go }]
vars:
  GOPATH:
    - env: GOPATH
    - value: ~/go
  GOMODCACHE:
    - env: GOMODCACHE
    - command: [go, env, GOMODCACHE]
    - value: '\${GOPATH}/pkg/mod'
  TOOLDIR:
    - env: GO_TOOL_DIR
paths:
  modcache: { all: '\${GOMODCACHE}' }
  buildcache: { all: '\${XDG_CACHE_HOME}/go-build' }
  tools: { all: '\${TOOLDIR}' }
candidates:
  - { path: modcache, costDescription: re-download }
  - { path: buildcache, costDescription: rebuild }
  - { path: tools, costDescription: rebuild }
`

  /**
   * The go descriptor, shipped, and a plugin built from it over a fixture home
   * whose `go env GOMODCACHE` never answers, for a program to pass to `main`.
   */
  function goHungEnv() {
    const h = tempHome()
    cleanups.push(h.cleanup)
    const shipped = tempDir()
    writeFileSync(join(shipped, 'go.yaml'), GO)
    const fake = kitRunner({ go: { 'env GOMODCACHE': fakeNeverExited('timeout') } })
    const go = descriptorPlugin('go', parseDescriptor(GO, 'go.yaml'), { ownDirs: [] }).create({
      settings: { idleHours: 0 },
      env: h.env,
      kit: pluginKit('go', { env: h.env, ...fake }),
    })
    return { home: h.home, shipped, go }
  }

  test('a timed-out command shows as such, with the source used after it: one line per variable', async () => {
    const { env, cwd } = setup()
    const { home, shipped, go } = goHungEnv()
    // A given plugin is `given`, though a shipped descriptor has its name.
    const r = await run(
      ['plugins'],
      cwd,
      { ...env, HOME: home },
      {
        plugins: [fake('git'), go],
        shippedDescriptors: shipped,
      },
    )
    expect(r.code).toBe(0)
    expect(r.err).toBe('')
    expect(r.out).toBe(
      [
        `targets: ${cwd}`,
        '  git  given  detected; roots: none, the targets alone',
        `  go   given  detected; roots: ${join(home, 'go/pkg/mod')} (itself too), ${join(home, '.cache/go-build')} (itself too); note: tools is left out: \${TOOLDIR} has no value (env GO_TOOL_DIR: not set)`,
        `    \${XDG_CACHE_HOME}  = ${join(home, '.cache')}  from default (tried env XDG_CACHE_HOME: not set)`,
        `    \${GOPATH}          = ${join(home, 'go')}  from value (tried env GOPATH: not set)`,
        `    \${GOMODCACHE}      = ${join(home, 'go/pkg/mod')}  from value (tried env GOMODCACHE: not set; command go env GOMODCACHE: timed out after 5 s)`,
        '    ${TOOLDIR}         has no value (tried env GO_TOOL_DIR: not set)',
        '',
      ].join('\n'),
    )
  })

  test('json gives each variable its value, the source that gave it and every source that failed', async () => {
    const { env, cwd } = setup()
    const { home, shipped, go } = goHungEnv()
    const r = await run(
      ['plugins', '--format', 'json'],
      cwd,
      { ...env, HOME: home },
      {
        plugins: [go],
        shippedDescriptors: shipped,
      },
    )
    expect(r.code).toBe(0)
    const [row] = JSON.parse(r.out).plugins
    expect(row.source).toBe('given')
    expect(row.replaces).toBeUndefined()
    expect(row.vars).toEqual([
      {
        name: 'XDG_CACHE_HOME',
        value: join(home, '.cache'),
        from: 'default',
        trusted: false,
        tried: [{ source: 'env XDG_CACHE_HOME', failed: 'not set' }],
      },
      {
        name: 'GOPATH',
        value: join(home, 'go'),
        from: 'value',
        trusted: false,
        tried: [{ source: 'env GOPATH', failed: 'not set' }],
      },
      {
        name: 'GOMODCACHE',
        value: join(home, 'go/pkg/mod'),
        from: 'value',
        trusted: false,
        tried: [
          { source: 'env GOMODCACHE', failed: 'not set' },
          { source: 'command go env GOMODCACHE', failed: 'timed out after 5 s' },
        ],
      },
      {
        name: 'TOOLDIR',
        value: null,
        from: null,
        trusted: false,
        tried: [{ source: 'env GO_TOOL_DIR', failed: 'not set' }],
      },
    ])
  })

  test('it proposes and deletes nothing, and a config naming no plugin is a warning', async () => {
    const { env, cwd, home } = setup()
    let discovered = false
    const plugin = { ...fake(), discover: () => ((discovered = true), []) }
    expect((await run(['plugins'], cwd, env, { plugins: [plugin] })).code).toBe(0)
    expect(discovered).toBe(false)
    expect(plugin.removed).toEqual([])
    const file = join(home, 'c.json')
    writeFileSync(file, JSON.stringify({ plugins: { ghost: {} } }))
    const r = await run(['plugins', '--config', file], cwd, env, { plugins: [plugin] })
    expect(r.code).toBe(0)
    expect(r.err).toContain('config names no plugin ghost')
  })

  test('a second plugin of one name gets no row of its own, and the warning says it was left out', async () => {
    const { env, cwd } = setup()
    const twice = [
      { ...fake('x'), roots: () => ['/cache/first'] },
      { ...fake('x'), roots: () => ['/cache/second'] },
    ]
    const r = await run(['plugins'], cwd, env, { plugins: twice })
    expect(r.code).toBe(0)
    expect(r.out).toBe(
      [`targets: ${cwd}`, '  x  given  detected; roots: /cache/first', ''].join('\n'),
    )
    expect(r.err).toContain('x: a second plugin of that name was left out')
  })

  test('a roots hook that failed, or whose every root was refused, says so: its candidates outside the targets are refused', async () => {
    const { env, cwd } = setup()
    const plugins = (): Plugin[] => [
      fake('none'),
      {
        ...fake('broke'),
        roots: () => {
          throw new Error('no\nfolder')
        },
      },
      { ...fake('wide'), roots: () => ['/'] },
    ]
    const r = await run(['plugins'], cwd, env, { plugins: plugins() })
    expect(r.code).toBe(0)
    const lines = r.out.split('\n')
    expect(lines.slice(1, 3)).toEqual([
      '  none   given  detected; roots: none, the targets alone',
      '  broke  given  detected; roots: none, the targets alone (roots failed: no folder)',
    ])
    expect(lines[3]).toMatch(
      /^ {2}wide {3}given {2}detected; roots: none, the targets alone \(roots: left out the root \/: .+\)$/,
    )
    const json = await run(['plugins', '--format', 'json'], cwd, env, { plugins: plugins() })
    const rows = JSON.parse(json.out).plugins
    expect(rows.map((row: { rootsFailed: string | null }) => row.rootsFailed)).toEqual([
      null,
      'roots failed: no\nfolder',
      expect.stringMatching(/^roots: left out the root \/: /),
    ])
  })

  test("a variable's value, source or failure keeps to its own line", async () => {
    const { env, cwd } = setup()
    const h = tempHome()
    cleanups.push(h.cleanup)
    const text = `descriptor: 1
detect:
  any: [{ onPath: mine }, { exists: store }]
vars:
  DIR:
    - env: MINE_DIR
paths:
  store: { all: '\${DIR}' }
candidates:
  - { path: store, costDescription: re-download }
`
    const mineEnv = { ...h.env, MINE_DIR: '/x\n  ${OTHER} = /y' }
    const mine = descriptorPlugin('mine', parseDescriptor(text, 'mine.yaml'), {
      ownDirs: [],
    }).create({
      settings: { idleHours: 0 },
      env: mineEnv,
      kit: pluginKit('mine', { env: mineEnv }),
    })
    const r = await run(['plugins'], cwd, { ...env, HOME: h.home }, { plugins: [mine] })
    expect(r.code).toBe(0)
    expect(r.out).toBe(
      [
        `targets: ${cwd}`,
        '  mine  given  not detected',
        '    ${DIR}  = /x   ${OTHER} = /y  from env MINE_DIR',
        '',
      ].join('\n'),
    )
  })

  test('a degraded plugin shows as detected with its note, in text and json, and a self root is marked', async () => {
    const { env, cwd } = setup()
    const cache = tempDir()
    const noted = (): Plugin[] => [
      {
        ...fake('git'),
        detect: () => ({ active: true, note: 'one note' }),
        roots: () => [{ path: cache, self: true }],
      },
      { ...fake('cargo'), detect: () => ({ active: false, note: 'no cargo' }) },
    ]
    const r = await run(['plugins'], cwd, env, { plugins: noted() })
    expect(r.code).toBe(0)
    expect(r.out).toBe(
      [
        `targets: ${cwd}`,
        `  git    given  detected; roots: ${cache} (itself too); note: one note`,
        '  cargo  given  not detected; note: no cargo',
        '',
      ].join('\n'),
    )
    const json = await run(['plugins', '--format', 'json'], cwd, env, { plugins: noted() })
    expect(json.code).toBe(0)
    expect(JSON.parse(json.out).plugins).toEqual([
      {
        name: 'git',
        source: 'given',
        enabled: true,
        detected: true,
        reason: null,
        roots: [cache],
        rootsFailed: null,
        selfRoots: [cache],
        note: 'one note',
        vars: [],
      },
      {
        name: 'cargo',
        source: 'given',
        enabled: true,
        detected: false,
        reason: null,
        roots: [],
        rootsFailed: null,
        selfRoots: [],
        note: 'no cargo',
        vars: [],
      },
    ])
  })

  test('a second plugin of a name is one row with a warning, and a multi-line detect error stays on its row', async () => {
    const { env, cwd } = setup()
    const r = await run(['plugins'], cwd, env, {
      plugins: [
        {
          ...fake('a'),
          detect: () => {
            throw new Error('stderr line one\nstderr line two')
          },
        },
        { ...fake('a'), detect: () => true },
      ],
    })
    expect(r.code).toBe(0)
    expect(r.err).toContain('a: a second plugin of that name was left out')
    expect(r.out).toBe(
      [`targets: ${cwd}`, '  a  given  not detected: stderr line one stderr line two', ''].join(
        '\n',
      ),
    )
  })

  test('the shipped plugins are built in, a disabled one too', async () => {
    const { env, cwd, home } = setup()
    const file = join(home, 'c.json')
    // Orca's detect would talk to this machine's Orca.
    writeFileSync(file, JSON.stringify({ plugins: { orca: { enabled: false } } }))
    const r = await run(['plugins', '--config', file, '--format', 'json'], cwd, env)
    expect(r.code).toBe(0)
    const rows = JSON.parse(r.out).plugins as Array<{ name: string; source: string }>
    expect(rows.map((p) => [p.name, p.source])).toEqual(
      BUILT_IN_PLUGINS.map((d) => [d.name, 'built-in']),
    )
  })

  test('a line break in a root, or in a target a plugin adds, does not split its line', async () => {
    const { env, cwd } = setup()
    const r = await run(['plugins'], cwd, env, {
      plugins: [{ ...fake('a'), scope: () => ['/s\nt'], roots: () => ['/cache\none  two'] }],
    })
    expect(r.out).toBe(
      [`targets: ${cwd}, /s t`, '  a  given  detected; roots: /cache one  two', ''].join('\n'),
    )
  })

  test('a variable whose plugin names no source ends at its value', async () => {
    const { env, cwd } = setup()
    const vars = { X: { value: '/a', trusted: false, tried: [] } }
    const r = await run(['plugins'], cwd, env, {
      plugins: [{ ...fake('a'), detect: () => ({ active: true, vars }) }],
    })
    expect(r.out).toBe(
      [
        `targets: ${cwd}`,
        '  a  given  detected; roots: none, the targets alone',
        '    ${X}  = /a',
        '',
      ].join('\n'),
    )
  })

  test('a line break in a plugin name does not split its row or widen the column', async () => {
    const { env, cwd } = setup()
    const r = await run(['plugins'], cwd, env, {
      plugins: [{ ...fake('a\nb'), detect: () => false }, fake('cc')],
    })
    expect(r.out).toBe(
      [
        `targets: ${cwd}`,
        '  a b  given  not detected',
        '  cc   given  detected; roots: none, the targets alone',
        '',
      ].join('\n'),
    )
  })

  test('a failed roots says why the plugin has none, in text and json', async () => {
    const { env, cwd } = setup()
    const failing = (): Plugin[] => [
      {
        ...fake('a'),
        roots: () => {
          throw new Error('timed\nout')
        },
      },
    ]
    const r = await run(['plugins'], cwd, env, { plugins: failing() })
    expect(r.out).toBe(
      [
        `targets: ${cwd}`,
        '  a  given  detected; roots: none, the targets alone (roots failed: timed out)',
        '',
      ].join('\n'),
    )
    // Said once, on the row, not again as a warning.
    expect(r.err).toBe('')
    const json = await run(['plugins', '--format', 'json'], cwd, env, { plugins: failing() })
    expect(JSON.parse(json.out).plugins[0].rootsFailed).toBe('roots failed: timed\nout')
    expect(JSON.parse(json.out).warnings).toEqual([])
  })

  test('a multi-line note stays on its row', async () => {
    const { env, cwd } = setup()
    const r = await run(['plugins'], cwd, env, {
      plugins: [
        { ...fake('a'), detect: () => ({ active: false, note: 'installed\nbut not running' }) },
      ],
    })
    expect(r.out).toBe(
      [`targets: ${cwd}`, '  a  given  not detected; note: installed but not running', ''].join(
        '\n',
      ),
    )
  })

  test('a second plugin of a name is warned of whether the config disables it or not', async () => {
    const { env, cwd, home } = setup()
    const file = join(home, 'c.json')
    writeFileSync(file, JSON.stringify({ plugins: { x: { enabled: false } } }))
    const r = await run(['plugins', '--config', file], cwd, env, {
      plugins: [fake('x'), fake('x')],
    })
    expect(r.code).toBe(0)
    expect(r.err).toContain('x: a second plugin of that name was left out')
    expect(r.out).toBe(
      [
        `targets: ${cwd}`,
        '  x  given  disabled: plugins.x.enabled is false; status, plan or clean with --plugin x runs it anyway (--plugin runs only the plugins it names)',
        '',
      ].join('\n'),
    )
  })

  test('an ignored target is shown as ignored, in text and json', async () => {
    const { env, cwd } = setup()
    const plugins = [fake('a')]
    const args = ['plugins', cwd, '--ignore', cwd]
    const r = await run(args, cwd, env, { plugins })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/^targets: \(none\)\nignoring: \S/)
    const json = JSON.parse((await run([...args, '--format', 'json'], cwd, env, { plugins })).out)
    expect(json.targets).toEqual([])
    expect(json.ignore).toHaveLength(1)
  })
})

describe('plugin settings', () => {
  const withConfig = (config: unknown) => {
    const { env, cwd, home } = setup()
    const file = join(home, 'config.json')
    writeFileSync(file, JSON.stringify(config))
    return { env, cwd, file }
  }

  test('a misspelt key and a wrong type are refused, each naming the plugin and the key', async () => {
    const { env, cwd, file } = withConfig({
      plugins: { cargo: { idlehours: 3 }, node: { idleHours: -1, enabled: 'yes' } },
    })
    const r = await run(['status', '--config', file], cwd, env)
    expect(r.code).toBe(2)
    expect(r.err).toContain('plugins.cargo')
    expect(r.err).toContain('idlehours')
    expect(r.err).toContain('plugins.node.idleHours')
    expect(r.err).toContain('plugins.node.enabled')
  })

  test('enabled: false leaves a plugin out, and --plugin runs it anyway', async () => {
    const { env, cwd, file } = withConfig({ plugins: { fake: { enabled: false } } })
    const plugins = [fake('fake'), fake('other')]
    const status = async (...extra: string[]) =>
      (await run(['status', '--config', file, ...extra], cwd, env, { plugins })).out
    expect(await status()).not.toContain('artifact:fake')
    expect(await status()).toContain('artifact:other')
    expect(await status('--plugin', 'fake')).toContain('artifact:fake')
  })

  test('config prints each plugin’s settings with defaults and what the file set', async () => {
    const { env, cwd, file } = withConfig({
      targets: ['~/dev'],
      agentFolders: ['~/agents'],
      plugins: { cargo: { idleHours: 48 }, node: { enabled: false } },
    })
    const text = await run(['config', '--config', file], cwd, env)
    expect(text.code).toBe(0)
    expect(text.out).toContain(`file: ${file}\n`)
    expect(text.out).toContain('targets: ~/dev')
    expect(text.out).toContain(
      'agentFolders: ~/agents  (always also ~/.cursor/worktrees, ~/.codex/worktrees)',
    )
    expect(text.out).toMatch(/plugins\.cargo\n {2}enabled = true {2}\(default\)/)
    expect(text.out).toMatch(/idleHours = 48 {2}\(config\)/)
    expect(text.out).toMatch(/plugins\.node\n {2}enabled = false {2}\(config\)/)
    expect(text.out).toMatch(/idleHours = 24 {2}\(default\)/)
    const json = JSON.parse(
      (await run(['config', '--config', file, '--format', 'json'], cwd, env)).out,
    )
    expect(json.plugins.cargo).toEqual({ enabled: true, idleHours: 48 })
    expect(json.plugins.git).toEqual({ enabled: true })
    expect(json.agentFolders).toEqual(['~/agents'])
    expect(json.defaultAgentFolders).toEqual(['~/.cursor/worktrees', '~/.codex/worktrees'])
  })

  test('config refuses a bad config and warns of a plugin nobody has', async () => {
    const bad = withConfig({ plugins: { cargo: { nope: 1 } } })
    expect((await run(['config', '--config', bad.file], bad.cwd, bad.env)).code).toBe(2)
    const ghost = withConfig({ plugins: { ghost: {} } })
    const r = await run(['config', '--config', ghost.file], ghost.cwd, ghost.env)
    expect(r.code).toBe(0)
    expect(r.err).toContain('config names no plugin ghost')
    expect(r.out).toContain('plugins.git')
  })
})

describe('descriptors', () => {
  /** A descriptor whose one folder is `~/<folder>`. */
  const store = (folder: string, extra = ''): string => `descriptor: 1
paths:
  store: { all: ~/${folder} }
candidates:
  - { path: store, costDescription: re-download }
${extra}`

  /**
   * A fixture home, its `.cache/<name>` folders made with a file in each, an
   * empty shipped folder by default, and the user's descriptor folder.
   */
  function withHome(made: string[] = []) {
    const { env, cwd, home } = setup()
    for (const name of made) {
      mkdirSync(join(home, '.cache', name), { recursive: true })
      writeFileSync(join(home, '.cache', name, 'blob'), 'x')
    }
    const user = join(hostDirs(env).config, 'descriptors')
    mkdirSync(user, { recursive: true })
    const shipped = join(tempDir(), 'shipped')
    mkdirSync(shipped)
    return { env: { ...env, HOME: home }, cwd, home, user, shipped }
  }

  test('status --descriptor <file> --plugin <name> shows what that one descriptor would propose', async () => {
    const h = withHome(['mine'])
    const file = join(h.cwd, 'mine.yaml')
    writeFileSync(file, store('.cache/mine'))
    const r = await run(['status', '--descriptor', file, '--plugin', 'mine'], h.cwd, h.env, {
      shippedDescriptors: h.shipped,
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain('plugins: mine\n')
    expect(r.out).toMatch(/review\s+re-download mine:~\/\.cache\/mine\n/)
    expect(r.out).toContain('(threshold 24)')
  })

  test('status shows none in the cost column, padded as the other labels are', async () => {
    const h = withHome(['mine'])
    const file = join(h.cwd, 'mine.yaml')
    // `none` is a prune's alone, so this one prunes, with a tool that is not on PATH.
    const prune = "none, command: [mine, prune, '{path}'], removes: unused }"
    writeFileSync(file, store('.cache/mine').replace('re-download }', prune))
    const r = await run(['status', '--descriptor', file, '--plugin', 'mine'], h.cwd, h.env, {
      shippedDescriptors: h.shipped,
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain('  review  none        mine:~/.cache/mine\n')
  })

  test('a descriptor named git is an error, from the user folder or --descriptor', async () => {
    const h = withHome()
    writeFileSync(join(h.user, 'git.yaml'), store('.cache/git'))
    const r = await run(['status'], h.cwd, h.env, { shippedDescriptors: h.shipped })
    expect(r.code).toBe(2)
    expect(r.err).toContain(`descriptor ${join(h.user, 'git.yaml')} is named git`)
    rmSync(join(h.user, 'git.yaml'))
    const file = join(h.cwd, 'git.yaml')
    writeFileSync(file, store('.cache/git'))
    const flag = await run(['status', '--descriptor', file], h.cwd, h.env, {
      shippedDescriptors: h.shipped,
    })
    expect(flag.code).toBe(2)
    expect(flag.err).toContain('is named git, as the built-in plugin')
  })

  test('a user pnpm.yaml replaces the shipped one; --descriptor replaces both for one run', async () => {
    const h = withHome(['shipped-pnpm', 'user-pnpm', 'flag-pnpm'])
    writeFileSync(join(h.shipped, 'pnpm.yaml'), store('.cache/shipped-pnpm'))
    const status = async (...extra: string[]) =>
      (
        await run(['status', '--plugin', 'pnpm', ...extra], h.cwd, h.env, {
          shippedDescriptors: h.shipped,
        })
      ).out
    expect(await status()).toContain('pnpm:~/.cache/shipped-pnpm')
    writeFileSync(join(h.user, 'pnpm.yaml'), store('.cache/user-pnpm'))
    const replaced = await status()
    expect(replaced).toContain('pnpm:~/.cache/user-pnpm')
    expect(replaced).not.toContain('shipped-pnpm')
    const file = join(h.cwd, 'pnpm.yaml')
    writeFileSync(file, store('.cache/flag-pnpm'))
    const once = await status('--descriptor', file)
    expect(once).toContain('pnpm:~/.cache/flag-pnpm')
    expect(once).not.toContain('user-pnpm')
    const listed = async (...extra: string[]) =>
      (
        await run(['plugins', '--format', 'json', ...extra], h.cwd, h.env, {
          shippedDescriptors: h.shipped,
        })
      ).out
    const pnpm = (out: string) =>
      JSON.parse(out).plugins.find((p: { name: string }) => p.name === 'pnpm')
    expect(pnpm(await listed())).toMatchObject({
      source: 'user',
      replaces: { source: 'shipped', path: join(h.shipped, 'pnpm.yaml') },
    })
    expect(pnpm(await listed('--descriptor', file))).toMatchObject({
      source: 'flag',
      replaces: { source: 'user', path: join(h.user, 'pnpm.yaml') },
    })
    const text = (await run(['plugins'], h.cwd, h.env, { shippedDescriptors: h.shipped })).out
    expect(text.split('\n').find((l) => l.startsWith('  pnpm '))).toMatch(
      `; replaces the shipped ${join(h.shipped, 'pnpm.yaml')}`,
    )
  })

  test('descriptors run after the built-ins, by name', async () => {
    const h = withHome(['b', 'a'])
    writeFileSync(join(h.user, 'zeta.yaml'), store('.cache/b'))
    writeFileSync(join(h.shipped, 'alpha.yaml'), store('.cache/a'))
    const r = await run(['status', '--skip-plugin', 'cargo,node'], h.cwd, h.env, {
      shippedDescriptors: h.shipped,
    })
    expect(r.out).toContain('plugins: git, alpha, zeta\n')
  })

  test('plugins.<name>.enabled and idleHours apply to a descriptor', async () => {
    const h = withHome(['mine'])
    writeFileSync(join(h.user, 'mine.yaml'), store('.cache/mine'))
    const file = join(h.home, 'config.json')
    const status = async (config: unknown, ...extra: string[]) => {
      writeFileSync(file, JSON.stringify(config))
      return run(
        ['status', '--config', file, '--skip-plugin', 'cargo,node', ...extra],
        h.cwd,
        h.env,
        {
          shippedDescriptors: h.shipped,
        },
      )
    }
    const off = { plugins: { mine: { enabled: false } } }
    expect((await status(off)).out).not.toContain('mine:')
    expect((await status(off, '--plugin', 'mine')).out).toContain('mine:~/.cache/mine')
    expect((await status({ idleHours: 5 })).out).toContain('(threshold 5)')
    const own = (await status({ idleHours: 5, plugins: { mine: { idleHours: 0 } } })).out
    expect(own).toContain('(threshold 0)')
    expect(own).toMatch(/delete\s+re-download mine:~\/\.cache\/mine/)
    const bad = await status({ plugins: { mine: { idleHours: -1, nope: 1 } } })
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('plugins.mine.idleHours')
    expect(bad.err).toContain('nope')
  })

  test("an entry's own idleHours: plugins.<name>.idleHours wins, the top-level one raises it, and config says what the run uses", async () => {
    const h = withHome(['mine'])
    writeFileSync(
      join(h.shipped, 'mine.yaml'),
      store('.cache/mine').replace('re-download }', 're-download, idleHours: 720 }') +
        "project:\n  - { dir: out, marker: '*.x', costDescription: rebuild, idleHours: 168 }\n",
    )
    const file = join(h.home, 'config.json')
    const deps = { shippedDescriptors: h.shipped }
    for (const [config, setting, own, project] of [
      [{}, 24, 720, 168],
      [{ idleHours: 0 }, 0, 720, 168],
      [{ idleHours: 200 }, 200, 720, 200],
      [{ idleHours: 4000 }, 4000, 4000, 4000],
      [{ plugins: { mine: { idleHours: 4000 } } }, 4000, 4000, 4000],
      [{ plugins: { mine: { idleHours: 1 } } }, 1, 1, 1],
      [{ idleHours: 4000, plugins: { mine: { idleHours: 1 } } }, 1, 1, 1],
    ] as const) {
      writeFileSync(file, JSON.stringify(config))
      const what = JSON.stringify(config)
      const common = ['--config', file]
      const status = await run(['status', '--plugin', 'mine', ...common], h.cwd, h.env, deps)
      expect(status.out, what).toContain(`(threshold ${own})`)
      // Only the parts whose threshold is not the setting's are listed.
      const parts = [
        { part: 'store', idleHours: own },
        { part: 'out beside *.x', idleHours: project },
      ].filter((p) => p.idleHours !== setting)
      const text = await run(['config', ...common], h.cwd, h.env, deps)
      const lines = parts.map(
        (p) => ` {4}${p.part.replace('*.', '\\*\\.')}: idleHours = ${p.idleHours}\\n`,
      )
      expect(text.out, what).toMatch(
        new RegExp(
          `plugins\\.mine\\n.*\\n {2}idleHours = ${setting} .*\\n${lines.join('')}(?! {4})`,
        ),
      )
      const json = JSON.parse(
        (await run(['config', '--format', 'json', ...common], h.cwd, h.env, deps)).out,
      )
      expect(json, what).toMatchObject({ plugins: { mine: { idleHours: setting } } })
      expect(json.partIdleHours.mine, what).toEqual(parts.length === 0 ? undefined : parts)
    }
  })

  test('config prints a descriptor’s settings; --descriptor adds one for that run', async () => {
    const h = withHome()
    writeFileSync(join(h.user, 'mine.yaml'), store('.cache/mine'))
    const file = join(h.home, 'config.json')
    writeFileSync(file, JSON.stringify({ plugins: { mine: { idleHours: 48 } } }))
    const deps = { shippedDescriptors: h.shipped }
    const r = await run(['config', '--config', file], h.cwd, h.env, deps)
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/plugins\.mine\n {2}enabled = true {2}\(default\)/)
    expect(r.out).toMatch(/idleHours = 48 {2}\(config\)/)
    const extra = join(h.cwd, 'extra.yaml')
    writeFileSync(extra, store('.cache/extra'))
    const json = JSON.parse(
      (await run(['config', '--descriptor', extra, '--format', 'json'], h.cwd, h.env, deps)).out,
    )
    expect(json.plugins.extra).toEqual({ enabled: true, idleHours: 24 })
  })

  test('plugins says where each descriptor came from and shows its variables, even when it is not detected', async () => {
    const h = withHome()
    writeFileSync(
      join(h.user, 'mine.yaml'),
      `descriptor: 1
vars:
  DIR:
    - env: MINE_DIR
    - value: ~/.cache/mine
paths:
  store: { all: '\${DIR}' }
candidates:
  - { path: store, costDescription: re-download }
`,
    )
    const extra = join(h.cwd, 'extra.yaml')
    writeFileSync(extra, store('.cache/extra'))
    const file = join(h.home, 'config.json')
    const config = { orca: { enabled: false }, mine: { vars: { DIR: '~/elsewhere' } } }
    writeFileSync(file, JSON.stringify({ plugins: config }))
    const r = await run(
      ['plugins', '--config', file, '--descriptor', extra, '--format', 'json'],
      h.cwd,
      h.env,
      { shippedDescriptors: h.shipped },
    )
    expect(r.code).toBe(0)
    const rows = Object.fromEntries(
      JSON.parse(r.out).plugins.map((p: { name: string }) => [p.name, p]),
    )
    expect(rows.git).toMatchObject({ source: 'built-in', vars: [] })
    expect(rows.orca).toMatchObject({ enabled: false, vars: [] })
    expect(rows.mine).toMatchObject({
      source: 'user',
      detected: false,
      vars: [
        { name: 'DIR', value: join(h.home, 'elsewhere'), from: 'config', trusted: true, tried: [] },
      ],
    })
    expect(rows.extra).toMatchObject({ source: 'flag', vars: [] })
  })

  test('a descriptor file that is not valid is refused with exit 2, naming the file and the line', async () => {
    const h = withHome()
    writeFileSync(join(h.user, 'mine.yaml'), 'descriptor: 1\npaths: {}\ncandidates: []\n')
    const r = await run(['status'], h.cwd, h.env, { shippedDescriptors: h.shipped })
    expect(r.code).toBe(2)
    expect(r.err).toContain(`bad descriptor ${join(h.user, 'mine.yaml')}: line 2: paths`)
  })

  test('a bad descriptor stops only a run that uses it; config reports it and goes on', async () => {
    const h = withHome()
    writeFileSync(join(h.user, 'mine.yaml'), 'descriptor: 1\npaths: {}\ncandidates: []\n')
    writeFileSync(join(h.user, 'My_tool.yaml'), store('.cache/x'))
    const deps = { shippedDescriptors: h.shipped }
    const bad = `bad descriptor ${join(h.user, 'mine.yaml')}`
    for (const argv of [
      ['status', '--plugin', 'git'],
      ['status', '--skip-plugin', 'mine,My_tool'],
      ['plan', '--plugin', 'git', '-o', '-'],
    ]) {
      const r = await run(argv, h.cwd, h.env, deps)
      expect(r.code, argv.join(' ')).not.toBe(2)
      expect(r.err).toContain(bad)
    }
    expect((await run(['status', '--skip-plugin', 'mine'], h.cwd, h.env, deps)).code).toBe(2)
    const file = join(h.home, 'config.json')
    writeFileSync(file, JSON.stringify({ plugins: { mine: { enabled: false } } }))
    const off = await run(
      ['status', '--config', file, '--skip-plugin', 'My_tool'],
      h.cwd,
      h.env,
      deps,
    )
    expect(off.code).not.toBe(2)
    for (const argv of [
      ['status'],
      ['plan', '-o', '-'],
      ['clean', '--yes'],
      ['clean', '--plugin', 'mine', '--yes'],
    ]) {
      const r = await run(argv, h.cwd, h.env, deps)
      expect(r.code, argv.join(' ')).toBe(2)
    }
    const named = await run(['status', '--config', file, '--plugin', 'mine'], h.cwd, h.env, deps)
    expect(named.code).toBe(2)
    expect(named.err).toContain(bad)
    const config = await run(['config'], h.cwd, h.env, deps)
    expect(config.code).toBe(0)
    expect(config.err).toContain(bad)
    expect(config.err).toContain('"My_tool" is not a plugin name')
  })

  test("plugins lists a descriptor that can't be used as a row with its error; a disabled one, or one named as a built-in, is a warning, and --plugin of its name stops on it", async () => {
    const h = withHome()
    const bad = (name: string) => `bad descriptor ${join(h.user, `${name}.yaml`)}`
    for (const name of ['mine', 'off']) {
      writeFileSync(join(h.user, `${name}.yaml`), 'descriptor: 1\npaths: {}\ncandidates: []\n')
    }
    writeFileSync(join(h.user, 'git.yaml'), store('.cache/git'))
    const file = join(h.home, 'config.json')
    writeFileSync(file, JSON.stringify({ plugins: { off: { enabled: false } } }))
    const deps = { shippedDescriptors: h.shipped }
    const r = await run(['plugins', '--config', file, '--format', 'json'], h.cwd, h.env, deps)
    expect(r.code).toBe(0)
    const out = JSON.parse(r.out) as {
      warnings: string[]
      plugins: Array<{ name: string; reason: string | null }>
    }
    expect(out.plugins.filter((p) => p.name === 'git')).toMatchObject([{ source: 'built-in' }])
    const rows = Object.fromEntries(out.plugins.map((p) => [p.name, p]))
    expect(rows.mine).toMatchObject({ source: 'user', enabled: true, detected: false, roots: [] })
    expect(rows.mine!.reason).toContain(bad('mine'))
    expect(rows.off).toMatchObject({
      source: 'user',
      enabled: false,
      reason: 'plugins.off.enabled is false',
    })
    expect(out.warnings.some((w) => w.includes(bad('mine')))).toBe(false)
    expect(out.warnings.some((w) => w.includes(bad('off')))).toBe(true)
    expect(out.warnings.some((w) => w.includes(join(h.user, 'git.yaml')))).toBe(true)
    const text = await run(['plugins', '--config', file], h.cwd, h.env, deps)
    expect(text.out).toMatch(/^ {2}mine +user +not detected: bad descriptor /m)
    expect(text.out).toMatch(
      /^ {2}off +user +disabled: plugins\.off\.enabled is false; status, plan or clean with --plugin off stops on its descriptor's error$/m,
    )
    const named = await run(['status', '--config', file, '--plugin', 'off'], h.cwd, h.env, deps)
    expect(named.code).toBe(2)
    expect(named.err).toContain(bad('off'))
    writeFileSync(file, JSON.stringify({ plugins: { git: { enabled: false } } }))
    const git = await run(['plugins', '--config', file], h.cwd, h.env, deps)
    expect(git.out).toMatch(
      /^ {2}git +built-in +disabled: plugins\.git\.enabled is false; status, plan or clean with --plugin git stops on its descriptor's error$/m,
    )
    const gitNamed = await run(['status', '--config', file, '--plugin', 'git'], h.cwd, h.env, deps)
    expect(gitNamed.code).toBe(2)
    expect(gitNamed.err).toContain(join(h.user, 'git.yaml'))
  })

  test('--skip-plugin of a built-in leaves it out although a descriptor has its name', async () => {
    const h = withHome()
    writeFileSync(join(h.user, 'git.yaml'), store('.cache/git'))
    const deps = { shippedDescriptors: h.shipped }
    const r = await run(['status', '--skip-plugin', 'git,cargo,node'], h.cwd, h.env, deps)
    expect(r.out).toContain('plugins: (none)\n')
    expect(r.err).toContain('is named git, as the built-in plugin')
    const ghost = await run(['status', '--skip-plugin', 'git,ghost'], h.cwd, h.env, deps)
    expect(ghost.code).toBe(2)
    expect(ghost.err).toContain('no plugin named ghost')
  })

  test('a config entry for a descriptor given by --descriptor: a warning without it, and clean stops', async () => {
    const h = withHome(['mine'])
    const desc = join(h.cwd, 'mine.yaml')
    writeFileSync(desc, store('.cache/mine'))
    const file = join(h.home, 'config.json')
    writeFileSync(file, JSON.stringify({ plugins: { mine: { idleHours: 0 } } }))
    const deps = { shippedDescriptors: h.shipped }
    const common = ['--config', file]
    const warning = 'config names no plugin mine; a descriptor of that name is not loaded'
    for (const argv of [['status', '--plugin', 'git'], ['plan', '-o', '-'], ['config']]) {
      const r = await run([...argv, ...common], h.cwd, h.env, deps)
      expect(r.code, argv.join(' ')).not.toBe(2)
      expect(r.err).toContain(warning)
    }
    const json = await run(['status', '--format', 'json', ...common], h.cwd, h.env, deps)
    expect(JSON.parse(json.out).warnings).toContain(warning)
    for (const argv of [['--yes'], ['--dry-run']]) {
      const r = await run(['clean', ...argv, ...common], h.cwd, h.env, deps)
      expect(r.code).toBe(2)
      expect(r.err).toContain(warning)
    }
    expect(existsSync(join(h.home, '.cache', 'mine'))).toBe(true)
    const given = await run(['status', '--descriptor', desc, ...common], h.cwd, h.env, deps)
    expect(given.err).not.toContain('names no plugin')
  })

  test('--config goes on without a config directory, with no user descriptors and a warning', async () => {
    const h = withHome(['mine'])
    writeFileSync(join(h.shipped, 'mine.yaml'), store('.cache/mine'))
    const file = join(h.home, 'config.json')
    writeFileSync(file, JSON.stringify({}))
    // No home to place the folders in: a relative WORKSTATION_CLEANER_ROOT is a usage error now.
    const placing = /^(HOME|USERPROFILE|XDG_\w+|WORKSTATION_CLEANER_\w+)$/
    const env = Object.fromEntries(Object.entries(h.env).filter(([name]) => !placing.test(name)))
    const deps = { shippedDescriptors: h.shipped }
    for (const argv of [['status', '--plugin', 'git'], ['config']]) {
      const r = await run([...argv, '--config', file], h.cwd, env, deps)
      expect(r.code, argv.join(' ')).not.toBe(1)
      expect(r.err).toContain('no user descriptors: ')
      expect((await run(argv, h.cwd, env, deps)).code).toBe(1)
    }
  })

  test('with deps.plugins no descriptor is loaded, so a bad one does not matter', async () => {
    const h = withHome()
    writeFileSync(join(h.user, 'mine.yaml'), 'not: a descriptor\n')
    const r = await run(['status'], h.cwd, h.env, {
      shippedDescriptors: h.shipped,
      plugins: [fake('only')],
    })
    expect(r.code).not.toBe(2)
    expect(r.err).not.toContain('mine.yaml')
  })

  test('a plan records its --descriptor files, and clean --plan stops without them', async () => {
    const h = withHome(['mine'])
    const desc = join(h.cwd, 'mine.yaml')
    writeFileSync(desc, store('.cache/mine'))
    const deps = { shippedDescriptors: h.shipped }
    const planFile = join(h.cwd, 'p.json')
    const made = await run(
      ['plan', '--descriptor', desc, '--plugin', 'mine', '-o', planFile],
      h.cwd,
      h.env,
      deps,
    )
    expect(made.code).toBe(0)
    expect(parsePlan(readFileSync(planFile, 'utf8'), planFile).descriptors).toEqual([
      { name: 'mine', source: 'flag', path: desc, sha256: sha256Of(desc) },
    ])
    const without = await run(['clean', '--plan', planFile, '--yes'], h.cwd, h.env, deps)
    expect(without.code).toBe(2)
    expect(without.err).toContain(`add --descriptor ${desc}`)
    const other = join(tempDir(), 'mine.yaml')
    writeFileSync(other, store('.cache/mine'))
    const wrong = ['clean', '--plan', planFile, '--descriptor', other, '--yes']
    expect((await run(wrong, h.cwd, h.env, deps)).code).toBe(2)
    // The plan's descriptors are named even where the config's entry for one would stop it too.
    const file = join(h.home, 'config.json')
    writeFileSync(file, JSON.stringify({ plugins: { mine: { idleHours: 0 } } }))
    const configured = ['clean', '--plan', planFile, '--config', file, '--yes']
    const both = await run(configured, h.cwd, h.env, deps)
    expect(both.code).toBe(2)
    expect(both.err).toContain(`add --descriptor ${desc}`)
    expect(existsSync(join(h.home, '.cache', 'mine'))).toBe(true)
    const dry = await run(
      ['clean', '--plan', planFile, '--descriptor', desc, '--dry-run'],
      h.cwd,
      h.env,
      deps,
    )
    expect(dry.code).not.toBe(2)
    expect(dry.err).not.toContain('add --descriptor')
  })

  test('clean --plan refuses a plan whose descriptor was replaced, edited, removed or added', async () => {
    const h = withHome(['mine'])
    const shipped = join(h.shipped, 'mine.yaml')
    writeFileSync(shipped, store('.cache/mine'))
    const deps = { shippedDescriptors: h.shipped }
    const planFile = join(h.cwd, 'p.json')
    const made = await run(['plan', '--plugin', 'mine', '-o', planFile], h.cwd, h.env, deps)
    expect(made.code).toBe(0)
    const planned = readFileSync(planFile, 'utf8')
    expect(parsePlan(planned, planFile).descriptors).toEqual([
      { name: 'mine', source: 'shipped', path: shipped, sha256: sha256Of(shipped) },
    ])
    // Every built-in left out: only the descriptor runs, and with it gone, no plugin.
    const skip = BUILT_IN_PLUGINS.map((d) => d.name).join(',')
    const clean = () =>
      run(['clean', '--plan', planFile, '--skip-plugin', skip, '--yes'], h.cwd, h.env, deps)
    const refused = async (why: string) => {
      const r = await clean()
      expect(r.code, why).toBe(2)
      expect(r.err, why).toContain("the plan's descriptors changed since it was made: ")
      expect(r.err, why).toContain(why)
      expect(existsSync(join(h.home, '.cache', 'mine', 'blob'))).toBe(true)
    }
    // A user file of the name stands in for the shipped one.
    const user = join(h.user, 'mine.yaml')
    writeFileSync(user, store('.cache/mine'))
    await refused(`mine is now user ${user}, not shipped ${shipped}`)
    rmSync(user)
    // The same file, edited.
    writeFileSync(shipped, store('.cache/mine', '# edited\n'))
    await refused(`mine: ${shipped} changed`)
    rmSync(shipped)
    await refused(`mine (shipped ${shipped}) is not loaded now`)
    // A plugin the candidates belong to that is a descriptor the plan does not record.
    writeFileSync(shipped, store('.cache/mine'))
    writeFileSync(planFile, JSON.stringify({ ...JSON.parse(planned), descriptors: [] }))
    await refused(`mine is now the descriptor shipped ${shipped}, which the plan did not run`)
    // As it was planned, it runs.
    writeFileSync(planFile, planned)
    const r = await clean()
    expect(r.err).not.toContain('descriptors changed')
    expect(r.code).toBe(0)
  })

  test('clean --plan quotes a --descriptor it asks for whose path a shell would split', async () => {
    const h = withHome(['mine'])
    mkdirSync(join(h.cwd, 'my descriptors'))
    const desc = join(h.cwd, 'my descriptors', 'mine.yaml')
    writeFileSync(desc, store('.cache/mine'))
    const deps = { shippedDescriptors: h.shipped }
    const planFile = join(h.cwd, 'p.json')
    const argv = ['plan', '--descriptor', desc, '--plugin', 'mine', '-o', planFile]
    expect((await run(argv, h.cwd, h.env, deps)).code).toBe(0)
    const without = await run(['clean', '--plan', planFile, '--yes'], h.cwd, h.env, deps)
    expect(without.code).toBe(2)
    expect(without.err).toContain(`add --descriptor '${desc}'`)
  })

  test('a plan records the descriptors behind the plugins it ran, and only those', async () => {
    const h = withHome(['mine', 'other'])
    const desc = join(h.cwd, 'mine.yaml')
    writeFileSync(desc, store('.cache/mine'))
    writeFileSync(join(h.user, 'other.yaml'), store('.cache/other'))
    const bad = join(h.cwd, 'bad.yaml')
    writeFileSync(bad, 'not: a descriptor\n')
    const deps = { shippedDescriptors: h.shipped }
    const planFile = join(h.cwd, 'p.json')
    const descriptorsOf = async (...argv: string[]) => {
      const r = await run(['plan', ...argv, '-o', planFile], h.cwd, h.env, deps)
      expect(r.code, argv.join(' ')).toBe(0)
      return parsePlan(readFileSync(planFile, 'utf8'), planFile).descriptors
    }
    const common = ['--descriptor', desc, '--descriptor', bad, '--skip-plugin', 'bad']
    expect(await descriptorsOf(...common, '--plugin', 'mine')).toEqual([
      { name: 'mine', source: 'flag', path: desc, sha256: sha256Of(desc) },
    ])
    const other = join(h.user, 'other.yaml')
    expect(await descriptorsOf(...common, '--plugin', 'other')).toEqual([
      { name: 'other', source: 'user', path: other, sha256: sha256Of(other) },
    ])
    const left = await run(['clean', '--plan', planFile, '--dry-run'], h.cwd, h.env, deps)
    expect(left.err).not.toContain('add --descriptor')
  })

  test('clean refuses a config entry that names no plugin, as for a misspelt built-in', async () => {
    const h = withHome()
    const file = join(h.home, 'config.json')
    writeFileSync(file, JSON.stringify({ plugins: { crago: { enabled: false } } }))
    const r = await run(['clean', '--config', file, '--yes'], h.cwd, h.env, {
      shippedDescriptors: h.shipped,
    })
    expect(r.code).toBe(2)
    expect(r.err).toContain('config names no plugin crago')
    expect(r.err).toContain(
      'correct the name (have git, cargo, node, vscode, cursor, orca, docker, ollama, agent-history, jetbrains, toolchains)',
    )
  })

  test('supersededBy: left out while that plugin runs, used when it is skipped', async () => {
    const h = withHome(['mine'])
    writeFileSync(join(h.user, 'mine.yaml'), store('.cache/mine', 'supersededBy: git\n'))
    const deps = { shippedDescriptors: h.shipped }
    const on = await run(['status', '--skip-plugin', 'cargo,node'], h.cwd, h.env, deps)
    expect(on.out).toContain('plugins: git\n')
    const off = await run(['status', '--skip-plugin', 'git,cargo,node'], h.cwd, h.env, deps)
    expect(off.out).toContain('plugins: mine\n')
  })

  test('plugins says why a superseded or system: true descriptor does not apply', async () => {
    const h = withHome(['mine', 'root'])
    writeFileSync(join(h.user, 'mine.yaml'), store('.cache/mine', 'supersededBy: git\n'))
    writeFileSync(join(h.user, 'root.yaml'), store('.cache/root', 'system: true\n'))
    const r = await run(['plugins', '--format', 'json'], h.cwd, h.env, {
      shippedDescriptors: h.shipped,
    })
    expect(r.code).toBe(0)
    const rows = Object.fromEntries(
      JSON.parse(r.out).plugins.map((p: { name: string }) => [p.name, p]),
    )
    expect(rows.mine).toMatchObject({
      detected: false,
      reason: null,
      note: 'skipped: the plugin git runs instead',
      vars: [],
    })
    expect(rows.root).toMatchObject({ detected: false, reason: null, vars: [] })
    expect(rows.root.note).toMatch(/^skipped: .*system: true/)
    const text = (await run(['plugins'], h.cwd, h.env, { shippedDescriptors: h.shipped })).out
    expect(text).toMatch(
      / {2}mine +user +not detected; note: skipped: the plugin git runs instead\n/,
    )
  })

  test('clean deletes a descriptor’s folder through the kit', async () => {
    const h = withHome(['mine'])
    writeFileSync(join(h.user, 'mine.yaml'), store('.cache/mine'))
    const file = join(h.home, 'config.json')
    writeFileSync(file, JSON.stringify({ plugins: { mine: { idleHours: 0 } } }))
    const r = await run(
      ['clean', '--config', file, '--plugin', 'mine', '--yes', '--receipt', join(h.cwd, 'r.json')],
      h.cwd,
      h.env,
      { shippedDescriptors: h.shipped },
    )
    expect(r.code).toBe(0)
    expect(r.out).toMatch(
      /^Done: 1 deleted, [\d.]+ KB freed\n\nDeleted \(1\)\n  - ~\/\.cache\/mine/,
    )
    expect(existsSync(join(h.home, '.cache', 'mine'))).toBe(false)
  })
})

describe('packages', () => {
  /**
   * A fixture home with `~/.fixture/old` and `~/.fixture/kept`, a config file
   * holding `plugins`, and the fixture package installed in a `node_modules`
   * the run looks in alone.
   */
  function withPackage(plugins: Record<string, unknown>, source = FIXTURE_PLUGIN) {
    const { env, cwd, home } = setup()
    for (const name of ['old', 'kept']) {
      mkdirSync(join(home, '.fixture', name), { recursive: true })
      writeFileSync(join(home, '.fixture', name, 'blob'), 'x')
    }
    const config = join(home, 'config.json')
    writeFileSync(config, JSON.stringify({ targets: [], plugins }))
    const nm = nodeModules(tempDir())
    const path = nm.add(FIXTURE, source)
    const shipped = tempDir()
    const deps: MainDeps = { packageRoots: [nm.root], shippedDescriptors: shipped }
    const go = (argv: string[]) =>
      run([...argv, '--config', config], cwd, { ...env, HOME: home }, deps)
    return { home, cwd, path, shipped, go }
  }

  const fixture = { fixture: { package: FIXTURE, keep: ['kept'] } }

  test('a package the config names loads, runs, is listed with its version, and cleans through the kit', async () => {
    const h = withPackage(fixture)
    const status = await h.go(['status', '--skip-plugin', 'cargo,node'])
    expect(status.err).toBe('')
    expect(status.out).toContain('plugins: git, fixture\n')
    expect(status.out).toContain('scratch:~/.fixture/old')
    expect(status.out).not.toContain('kept')

    const config = await h.go(['config'])
    expect(config.code).toBe(0)
    expect(config.out).toContain(`plugins.fixture  from ${FIXTURE} 1.0.0 at ${h.path}\n`)
    expect(config.out).toContain(`  package = "${FIXTURE}"  (config)`)
    expect(config.out).toContain('  keep = ["kept"]  (config)')
    const json = JSON.parse((await h.go(['config', '--format', 'json'])).out)
    expect(json.packages).toEqual([
      { name: 'fixture', package: FIXTURE, version: '1.0.0', path: h.path },
    ])
    expect(json.plugins.fixture).toEqual({ enabled: true, keep: ['kept'], package: FIXTURE })

    // A package whose package.json has no version is printed without one.
    const bare = withPackage(fixture)
    writeFileSync(
      join(bare.path, 'package.json'),
      JSON.stringify({ name: FIXTURE, type: 'module', exports: './index.js' }),
    )
    expect((await bare.go(['config'])).out).toContain(
      `plugins.fixture  from ${FIXTURE} at ${bare.path}\n`,
    )

    // A disabled package is still loaded, printed and checked by config.
    const off = withPackage({ fixture: { ...fixture.fixture, enabled: false } })
    expect((await off.go(['config'])).out).toContain('  enabled = false  (config)')
    const typo = withPackage({ fixture: { ...fixture.fixture, enabled: false, kep: [] } })
    const bad = await typo.go(['config'])
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('plugins.fixture')

    const clean = await h.go([
      'clean',
      '--plugin',
      'fixture',
      '--yes',
      '--receipt',
      join(h.cwd, 'r.json'),
    ])
    expect(clean.code).toBe(0)
    expect(clean.out).toMatch(/Deleted \(1\)\n  - ~\/\.fixture\/old/)
    expect(existsSync(join(h.home, '.fixture', 'old'))).toBe(false)
    expect(existsSync(join(h.home, '.fixture', 'kept'))).toBe(true)
  })

  test('plugins lists a package plugin as package, and one disabled or not loaded with why', async () => {
    // Orca's detect would talk to this machine's Orca.
    const orca = { orca: { enabled: false } }
    const rowOf = async (h: ReturnType<typeof withPackage>) => {
      const r = await h.go(['plugins', '--format', 'json'])
      expect(r.code).toBe(0)
      const rows = JSON.parse(r.out).plugins as Array<Record<string, unknown>>
      return rows.find((p) => p.name === 'fixture')
    }
    const h = withPackage({ ...fixture, ...orca })
    expect(await rowOf(h)).toMatchObject({ source: 'package', enabled: true, detected: true })
    expect((await h.go(['plugins'])).out).toMatch(/\n {2}fixture +package +detected; roots: /)

    const off = withPackage({ fixture: { ...fixture.fixture, enabled: false }, ...orca })
    expect(await rowOf(off)).toMatchObject({
      source: 'package',
      enabled: false,
      reason: 'plugins.fixture.enabled is false',
    })

    const broken = withPackage(
      { fixture: { package: FIXTURE }, ...orca },
      exporting(
        "definePlugin({ name: 'fixture', api: 2, settings: z.object({}), create: () => ({ name: 'fixture', detect: () => true }) })",
      ),
    )
    expect(await rowOf(broken)).toMatchObject({
      source: 'package',
      enabled: true,
      detected: false,
      reason: `plugins.fixture.package: ${FIXTURE} 1.0.0 is written for plugin api 2, and this workstation-cleaner supports plugin api 1; install versions of the two that match`,
    })
  })

  test('a package replaces a shipped descriptor of its name, one that can be used or not', async () => {
    const store = 'descriptor: 1\npaths:\n  store: { all: ~/.fixture/kept }\ncandidates:\n'
    for (const candidate of ['  - { path: store, costDescription: re-download }\n', '  - nope\n']) {
      const h = withPackage(fixture)
      writeFileSync(join(h.shipped, 'fixture.yaml'), store + candidate)
      const status = await h.go(['status', '--skip-plugin', 'cargo,node'])
      expect(status.err).toBe('')
      expect(status.code).toBe(0)
      expect(status.out).toContain('plugins: git, fixture\n')
      expect(status.out).toContain('scratch:~/.fixture/old')
      expect(status.out).not.toContain('kept')
    }
  })

  test("a plan and its receipt keep the setup's warnings, and the unknown name once", async () => {
    const api2 = exporting(
      "definePlugin({ name: 'fixture', api: 2, settings: z.object({}), create: () => ({ name: 'fixture', detect: () => true }) })",
    )
    const h = withPackage({ fixture: { package: FIXTURE }, gti: {} }, api2)
    const old = join(h.home, '.fixture', 'old')
    const when = new Date(Date.now() - 48 * 3_600_000)
    utimesSync(join(old, 'blob'), when, when)
    writeFileSync(
      join(h.shipped, 'other.yaml'),
      'descriptor: 1\npaths:\n  store: { all: ~/.fixture/old }\ncandidates:\n  - { path: store, costDescription: re-download }\n',
    )
    writeFileSync(join(h.shipped, 'bad.yaml'), 'descriptor: 1\nnope: 1\n')
    // Only the descriptor runs: the built-ins would read this machine.
    const skip = [...BUILT_IN_PLUGINS.map((d) => d.name), 'bad'].join(',')
    const planFile = join(h.cwd, 'p.json')
    const planned = await h.go(['plan', '--skip-plugin', skip, '-o', planFile])
    expect(planned.code).toBe(0)
    const notLoaded = `plugins.fixture.package: ${FIXTURE} 1.0.0 is written for plugin api 2`
    const warnings: string[] = JSON.parse(readFileSync(planFile, 'utf8')).warnings
    expect(warnings).toEqual([
      expect.stringMatching(/^bad descriptor .*bad\.yaml: .*; this run leaves bad out$/),
      expect.stringMatching(new RegExp(`^${notLoaded}.*; going on without fixture$`)),
      'config plugins.gti: no plugin had this name when this plan was made',
    ])
    expect(planned.err).toContain('config names no plugin gti')

    writeFileSync(join(h.home, 'config.json'), JSON.stringify({ plugins: {} }))
    const receipt = join(h.cwd, 'r.json')
    const argv = ['clean', '--plan', planFile, '--skip-plugin', skip, '--yes', '--receipt', receipt]
    expect((await h.go(argv)).code).toBe(0)
    expect(existsSync(old)).toBe(false)
    expect(JSON.parse(readFileSync(receipt, 'utf8')).warnings).toEqual(
      expect.arrayContaining(warnings),
    )
  })

  test('a wrong api: status and plan warn and go on, clean exits 2 unless --skip-plugin', async () => {
    const h = withPackage(
      { fixture: { package: FIXTURE } },
      exporting(
        "definePlugin({ name: 'fixture', api: 2, settings: z.object({}), create: () => ({ name: 'fixture', detect: () => true }) })",
      ),
    )
    const why = `plugins.fixture.package: ${FIXTURE} 1.0.0 is written for plugin api 2, and this workstation-cleaner supports plugin api 1`
    const status = await h.go(['status', '--skip-plugin', 'cargo,node'])
    expect(status.code).toBe(10)
    expect(status.err).toContain(why)
    expect(status.err).toContain('going on without fixture')
    expect(status.out).toContain('plugins: git\n')
    const json = JSON.parse((await h.go(['status', '--format', 'json'])).out)
    expect(json.warnings[0]).toContain(why)
    expect((await h.go(['plan', '-o', join(h.cwd, 'p.json')])).err).toContain(why)

    const clean = await h.go(['clean', '--yes'])
    expect(clean.code).toBe(2)
    expect(clean.err).toContain(why)
    expect(clean.err).toContain('pass --skip-plugin fixture')
    const skipped = await h.go(['clean', '--yes', '--skip-plugin', 'fixture'])
    expect(skipped.code).toBe(10)
    expect(skipped.err).toBe('')
    // --plugin leaving the package out does not load it, so nothing is refused or warned.
    const other = await h.go(['clean', '--yes', '--plugin', 'git'])
    expect(other.code).toBe(10)
    expect(other.err).toBe('')

    const named = await h.go(['status', '--plugin', 'fixture'])
    expect(named.code).toBe(2)
    expect(named.err).toContain(why)
  })

  test('a create that returns a plugin of another name warns in status and stops clean', async () => {
    const h = withPackage(
      { fixture: { package: FIXTURE } },
      exporting(
        "definePlugin({ name: 'fixture', api: PLUGIN_API, settings: z.object({}), create: () => ({ name: 'other', detect: () => true }) })",
      ),
    )
    const why = `plugins.fixture.package: ${FIXTURE} 1.0.0 returned a plugin named "other" from create, not fixture`
    const status = await h.go(['status', '--skip-plugin', 'cargo,node'])
    expect(status.err).toContain(why)
    expect(status.out).toContain('plugins: git\n')
    const clean = await h.go(['clean', '--yes'])
    expect(clean.code).toBe(2)
    expect(clean.err).toContain(why)
  })

  test('a package the config disables is not loaded, unless --plugin names it', async () => {
    const h = withPackage({
      ghost: { package: 'workstation-cleaner-fixture-ghost', enabled: false },
    })
    const status = await h.go(['status', '--skip-plugin', 'cargo,node'])
    expect(status.err).toBe('')
    expect(status.out).toContain('plugins: git\n')
    const named = await h.go(['status', '--plugin', 'ghost'])
    expect(named.code).toBe(2)
    expect(named.err).toContain(
      'plugins.ghost.package: workstation-cleaner-fixture-ghost is not installed; looked in',
    )
  })

  test('a package entry that is a path, under a built-in name or with an unknown key exits 2', async () => {
    const path = withPackage({ fixture: { package: './fixture' } })
    const r = await path.go(['status'])
    expect(r.code).toBe(2)
    expect(r.err).toContain('plugins.fixture.package: "./fixture" is not an npm package name')
    const git = await withPackage({ git: { package: FIXTURE } }).go(['status'])
    expect(git.code).toBe(2)
    expect(git.err).toContain('plugins.git.package: git is the built-in plugin')
    const key = await withPackage({ fixture: { package: FIXTURE, nope: 1 } }).go(['status'])
    expect(key.code).toBe(2)
    expect(key.err).toContain('nope')
  })

  test('a plugin made as a class, with private fields and a getter-only name, runs as it is and supersedes a descriptor', async () => {
    const h = withPackage({ fixture: { package: FIXTURE } }, CLASS_PLUGIN)
    const file = join(tempDir(), 'scratch.yaml')
    writeFileSync(
      file,
      'descriptor: 1\nsupersededBy: fixture\npaths: { s: { all: ~/.fixture } }\ncandidates: [{ path: s, costDescription: re-download, idleHours: 0 }]\n',
    )
    const only = ['--descriptor', file, '--plugin', 'fixture,scratch']
    const status = await h.go(['status', ...only])
    expect(status.out).toContain('plugins: fixture\n')
    expect(status.out).toContain('scratch:~/.fixture/old')
    expect(status.out).not.toContain('scratch:~/.fixture\n')
    expect(status.err).toContain('scratch: skipped: the plugin fixture runs instead')
    const clean = await h.go(['clean', ...only, '--yes', '--receipt', join(h.cwd, 'r.json')])
    expect(clean.code).toBe(0)
    expect(existsSync(join(h.home, '.fixture', 'old'))).toBe(false)
    expect(existsSync(join(h.home, '.fixture'))).toBe(true)
  })

  test('what the config and the descriptors make a run refuse is refused before any package is imported', async () => {
    const marker = join(tempDir(), 'imported')
    const plugin = `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, '')\n${FIXTURE_PLUGIN}`
    const refused = async (
      argv: string[],
      why: string,
      over: Record<string, unknown> = {},
      descriptor = 'uv.yaml',
    ) => {
      const h = withPackage({ ...fixture, ...over }, plugin)
      const file = join(tempDir(), descriptor)
      writeFileSync(
        file,
        'descriptor: 1\npaths: { s: { all: ~/.s } }\ncandidates: [{ path: s, costDescription: re-download }]\n',
      )
      const r = await h.go([...argv, '--descriptor', file])
      expect(r.code).toBe(2)
      expect(r.err).toContain(why)
      expect(existsSync(marker)).toBe(false)
    }
    await refused(['status'], 'plugins.git.enabled', { git: { enabled: 'no' } })
    await refused(['config'], 'plugins.uv.idleHours', { uv: { idleHours: 'x' } })
    const clash = 'is named fixture, as the package plugins.fixture.package names'
    for (const argv of [['status'], ['plan', '-o', '-'], ['clean', '--yes']]) {
      await refused(argv, clash, {}, 'fixture.yaml')
    }
    await refused(['clean', '--yes'], 'config names no plugin ghost', { ghost: {} })

    // Without any of these, the package is imported.
    await withPackage(fixture, plugin).go(['status'])
    expect(existsSync(marker)).toBe(true)
  })
})

describe('folders', () => {
  /** `hostDirs` with `/` separators, so the expectations hold on any host. */
  const posixDirs = (...args: Parameters<typeof hostDirs>): Record<string, string> =>
    Object.fromEntries(
      Object.entries(hostDirs(...args)).map(([k, p]) => [k, p.replaceAll('\\', '/')]),
    )

  /** A home, a directory and a `--config` file, on a machine `main` takes for a Mac. */
  const macHome = (): { home: string; cwd: string; file: string } => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!
    cleanups.push(() => Object.defineProperty(process, 'platform', real))
    Object.defineProperty(process, 'platform', { ...real, value: 'darwin' })
    const home = tempDir()
    const file = join(home, 'config.json')
    writeFileSync(file, '{}')
    return { home, cwd: tempDir(), file }
  }

  test('macOS uses the xdg folders, as Linux does', () => {
    for (const platform of ['darwin', 'linux']) {
      expect(posixDirs({}, { platform, home: '/home/me' })).toEqual({
        config: '/home/me/.config/workstation-cleaner',
        state: '/home/me/.local/state/workstation-cleaner',
        logs: '/home/me/.local/state/workstation-cleaner',
      })
    }
  })

  test('the XDG and WORKSTATION_CLEANER variables move them on macOS too', () => {
    const opts = { platform: 'darwin', home: '/home/me' }
    expect(posixDirs({ XDG_CONFIG_HOME: '/x/cfg', XDG_STATE_HOME: '/x/st' }, opts)).toEqual({
      config: '/x/cfg/workstation-cleaner',
      state: '/x/st/workstation-cleaner',
      logs: '/x/st/workstation-cleaner',
    })
    expect(posixDirs({ WORKSTATION_CLEANER_ROOT: '/r' }, opts).config).toBe(
      '/r/config/workstation-cleaner',
    )
    expect(posixDirs({ WORKSTATION_CLEANER_CONFIG_DIR: '/c' }, opts).config).toBe(
      '/c/workstation-cleaner',
    )
  })

  test('config strips control characters from the file path it prints', async () => {
    const { env, cwd } = setup()
    const dir = join(cwd, 'a\u001b]0;x\u0007b')
    const r = await run(['config'], cwd, { ...env, WORKSTATION_CLEANER_CONFIG_DIR: dir })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/^file: .*workstation-cleaner/m)
    expect(r.out).not.toContain('\u001b')
    expect(r.out).not.toContain('\u0007')
  })

  test('config names the default config file and says it is missing', async () => {
    const { env, cwd } = setup()
    const file = configFile(hostDirs(env))
    const r = await run(['config'], cwd, env)
    expect(r.code).toBe(0)
    expect(r.out).toContain(`file: ${file}  (not found: defaults)\n`)
    const json = JSON.parse((await run(['config', '--format', 'json'], cwd, env)).out)
    expect(json).toMatchObject({ file, fileExists: false })
  })

  test('WORKSTATION_CLEANER_CONVENTION=native gives back the macOS folders', () => {
    const dirs = posixDirs(
      { WORKSTATION_CLEANER_CONVENTION: 'native' },
      { platform: 'darwin', home: '/Users/me' },
    )
    expect(dirs).toEqual({
      config: '/Users/me/Library/Application Support/workstation-cleaner',
      state: '/Users/me/Library/Application Support/workstation-cleaner',
      logs: '/Users/me/Library/Logs/workstation-cleaner',
    })
  })

  test('Windows keeps its own folders under xdg', () => {
    const env = { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }
    const opts = { platform: 'win32', home: 'C:\\Users\\me' }
    expect(hostDirs(env, opts).config).toBe(
      hostDirs({ ...env, WORKSTATION_CLEANER_CONVENTION: 'native' }, opts).config,
    )
    expect(posixDirs(env, opts).config).toBe('C:/Users/me/AppData/Roaming/workstation-cleaner')
  })

  /** `unreadConfigs` beside the config file `hostDirs` names. */
  const unread = (env: Record<string, string>, opts: Parameters<typeof hostDirs>[1]): string[] =>
    unreadConfigs(env, configFile(hostDirs(env, opts)), opts)

  test('a config left in the macOS native folders is named, never read', () => {
    const home = tempDir()
    const mac = { platform: 'darwin', home }
    expect(unread({}, mac)).toEqual([])
    const old = join(home, 'Library', 'Application Support', 'workstation-cleaner', 'config.json')
    mkdirSync(dirname(old), { recursive: true })
    writeFileSync(old, 'not json')
    expect(unread({}, mac).map((f) => f.replaceAll('\\', '/'))).toEqual([old.replaceAll('\\', '/')])
    // Where the native and xdg folders are the same, there is nothing left behind.
    expect(unread({ WORKSTATION_CLEANER_ROOT: '/r' }, mac)).toEqual([])
    expect(unread({ WORKSTATION_CLEANER_CONVENTION: 'native' }, mac)).toEqual([])
    const linuxOld = join(home, '.config', 'workstation-cleaner', 'config.json')
    mkdirSync(dirname(linuxOld), { recursive: true })
    writeFileSync(linuxOld, '{}')
    expect(unread({}, { platform: 'linux', home })).toEqual([])
  })

  test.skipIf(process.platform === 'win32')(
    'every command warns about a config left in the macOS folders, and does not read it',
    async () => {
      const { home, cwd, file: named } = macHome()
      const old = join(home, 'Library', 'Application Support', 'workstation-cleaner', 'config.json')
      const env = { PATH: process.env.PATH ?? '', HOME: home }
      const commands = [['config'], ['status', cwd], ['plan', cwd], ['clean', '--dry-run', cwd]]
      for (const args of commands) {
        expect((await run(args, cwd, env, { plugins: [fake()] })).err).not.toContain('is not read')
      }
      mkdirSync(dirname(old), { recursive: true })
      writeFileSync(old, 'not json')
      for (const args of commands) {
        const r = await run(args, cwd, env, { plugins: [fake()] })
        expect(r.code, args.join(' ')).toBe(0)
        const lines = r.err.split('\n').filter((l) => l.includes('is not read'))
        expect(lines, args.join(' ')).toEqual([
          `workstation-cleaner ${args[0]}: ${old} is not read; the config is now ${configFile(hostDirs(env))}`,
        ])
        // A config the person named is read whatever the folders hold.
        const given = await run([...args, '--config', named], cwd, env, { plugins: [fake()] })
        expect(given.err).not.toContain('is not read')
      }
      // As JSON, status reports it with its other warnings.
      const r = await run(['status', '--format', 'json', cwd], cwd, env, { plugins: [fake()] })
      expect(r.err).toBe('')
      expect(JSON.parse(r.out).warnings).toEqual([
        `${old} is not read; the config is now ${configFile(hostDirs(env))}`,
      ])
    },
  )

  test.skipIf(process.platform === 'win32')(
    'with only the config left in the macOS folders, a clean that deletes refuses and names both files',
    async () => {
      const { home, cwd, file: named } = macHome()
      const old = join(home, 'Library', 'Application Support', 'workstation-cleaner', 'config.json')
      mkdirSync(dirname(old), { recursive: true })
      writeFileSync(old, JSON.stringify({ ignore: [cwd] }))
      const env = { PATH: process.env.PATH ?? '', HOME: home }
      const file = configFile(hostDirs(env))
      for (const args of [
        ['clean', '--yes', cwd],
        ['clean', '--plan', join(home, 'p.json'), '--yes'],
      ]) {
        const plugin = fake()
        const r = await run(args, cwd, env, { plugins: [plugin] })
        expect(r.code, args.join(' ')).toBe(2)
        expect(r.err).toBe(
          `workstation-cleaner clean: ${old} is not read, and there is no config at ${file}: move the file there, or pass --config; clean deletes nothing until then\n`,
        )
        expect(plugin.removed).toEqual([])
      }
      // A config the person named, or one in the new folder, is read and the clean runs.
      const plugin = fake()
      expect(
        (await run(['clean', '--yes', '--config', named, cwd], cwd, env, { plugins: [plugin] }))
          .code,
      ).toBe(0)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, '{}')
      const r = await run(['clean', '--yes', cwd], cwd, env, { plugins: [plugin] })
      expect(r.code).toBe(0)
      expect(r.err).toContain(`${old} is not read; the config is now ${file}`)
      expect(plugin.removed).toEqual(['artifact:fake', 'artifact:fake'])
    },
  )

  test.skipIf(process.platform === 'win32')(
    'folders placed by XDG_CONFIG_HOME and XDG_STATE_HOME alone need no home',
    async () => {
      const { home, cwd } = macHome()
      const xdg = { XDG_CONFIG_HOME: join(home, 'cfg'), XDG_STATE_HOME: join(home, 'st') }
      expect(hostDirs(xdg, { platform: 'darwin' }).config).toBe(
        join(home, 'cfg', 'workstation-cleaner'),
      )
      expect(unread(xdg, { platform: 'darwin' })).toEqual([])
      const env = { PATH: process.env.PATH ?? '', ...xdg }
      for (const args of [['config'], ['status', cwd], ['plan', '-o', '-', cwd]]) {
        const r = await run(args, cwd, env, { plugins: [fake()] })
        expect(r.err, args.join(' ')).toBe('')
        expect(r.code, args.join(' ')).toBe(0)
      }
    },
  )

  test('with process.env and no HOME, the folders are still placed', () => {
    for (const name of ['HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'WORKSTATION_CLEANER_ROOT']) {
      vi.stubEnv(name, undefined)
    }
    for (const key of ['CONFIG', 'STATE', 'LOGS'])
      vi.stubEnv(`WORKSTATION_CLEANER_${key}_DIR`, undefined)
    // tiered-dirs' own rules apply: in a test process, its temporary test root;
    // elsewhere, the OS account's home.
    expect(hostDirs(process.env).config.startsWith(tmpdir())).toBe(true)
  })

  test('with no home, --config still works and clean exits 1', async () => {
    const { cwd, home } = setup()
    const file = join(home, 'config.json')
    writeFileSync(file, '{}')
    const env = { PATH: process.env.PATH ?? '' }
    for (const args of [
      ['config', '--config', file],
      ['status', '--config', file, cwd],
      ['plan', '--config', file, cwd],
      ['clean', '--dry-run', '--config', file, cwd],
    ]) {
      const r = await run(args, cwd, env, { plugins: [fake()] })
      expect(r.err, args.join(' ')).toBe('')
      expect(r.code, args.join(' ')).toBe(0)
    }
    const plugin = fake()
    const r = await run(['clean', '--yes', '--config', file, cwd], cwd, env, { plugins: [plugin] })
    expect(r.code).toBe(1)
    expect(r.err).toContain('no home directory')
    // It names what would place the folders.
    expect(r.err).toContain(process.platform === 'win32' ? 'set USERPROFILE' : 'XDG_STATE_HOME')
    expect(plugin.removed).toEqual([])
    expect((await run(['config'], cwd, env)).code).toBe(1)
  })

  // Windows keeps its own folders and reads no XDG_* variable.
  test.skipIf(process.platform === 'win32')(
    'with XDG_CONFIG_HOME and no home, the config there is read; clean still needs a home to delete',
    async () => {
      const { cwd } = setup()
      const xdg = tempDir()
      mkdirSync(join(xdg, 'workstation-cleaner'), { recursive: true })
      const file = join(xdg, 'workstation-cleaner', 'config.json')
      writeFileSync(file, JSON.stringify({ targets: [cwd] }))
      const env = { PATH: process.env.PATH ?? '', XDG_CONFIG_HOME: xdg }
      const shown = await run(['config', '--format', 'json'], cwd, env, { plugins: [fake()] })
      expect(shown.err).toBe('')
      expect(shown.code).toBe(0)
      expect(JSON.parse(shown.out)).toMatchObject({ file, fileExists: true, targets: [cwd] })
      const status = await run(['status'], cwd, env, { plugins: [fake()] })
      expect(status.err).toBe('')
      expect(status.code).toBe(0)
      const plugin = fake()
      const r = await run(['clean', '--yes'], cwd, env, { plugins: [plugin] })
      expect(r.code).toBe(1)
      expect(r.err).toContain('no home directory')
      expect(plugin.removed).toEqual([])
    },
  )

  test('with no home, clean -i refuses before it shows the checklist', async () => {
    const { cwd, home } = setup()
    const file = join(home, 'config.json')
    writeFileSync(file, '{}')
    const env = { PATH: process.env.PATH ?? '' }
    const plugin = fake()
    const asked: string[] = []
    const r = await run(['clean', '-i', '--config', file, cwd], cwd, env, {
      plugins: [plugin],
      checklist: (q) => {
        asked.push(q)
        return [0]
      },
      confirm: () => true,
    })
    expect(r.code).toBe(1)
    expect(r.err).toContain('no home directory')
    expect(asked).toEqual([])
    expect(plugin.removed).toEqual([])
  })

  test('`~` is the home the folders are built on, and with none a `~` path is refused', async () => {
    const { cwd, home } = setup()
    const file = join(home, 'config.json')
    writeFileSync(file, JSON.stringify({ ignore: ['~/keep'] }))
    const path = join(home, 'keep', 'cache')
    const base = { PATH: process.env.PATH ?? '', WORKSTATION_CLEANER_ROOT: home }
    const clean = async (env: Record<string, string>) => {
      const plugin = fake('fake')
      const at: Plugin = {
        ...plugin,
        discover: () => [
          { id: 'artifact:fake', kind: 'artifact', path, owner: 'fake', why: 'idle', evidence: {} },
        ],
      }
      return {
        ...(await run(['clean', '--yes', '--config', file, cwd], cwd, env, { plugins: [at] })),
        removed: plugin.removed,
      }
    }
    const kept = await clean({ ...base, HOME: home, USERPROFILE: home })
    expect(kept.err).toContain('left out 1 candidate(s)')
    expect(kept.removed).toEqual([])
    // An empty or relative HOME is no home, as for the folders; `~/keep` is
    // then refused, not read as `/keep` or `<cwd>/rel/keep`, which cover nothing.
    const noHome: Array<Record<string, string>> = [
      { ...base, HOME: '' },
      { ...base, HOME: 'rel' },
      base,
    ]
    for (const env of noHome) {
      const r = await clean(env)
      expect(r.code, JSON.stringify(env['HOME'])).toBe(1)
      expect(r.err).toContain('cannot expand `~`')
      expect(r.removed).toEqual([])
    }
    // A `~` target is refused the same way, by a command that deletes nothing too.
    writeFileSync(file, JSON.stringify({ targets: ['~/dev'] }))
    const r = await run(['status', '--config', file], cwd, base, { plugins: [fake()] })
    expect(r.code).toBe(1)
    expect(r.err).toContain('cannot expand `~`')
  })

  test('with process.env, an empty or relative HOME gives `~` the OS account home', async () => {
    const { cwd, home } = setup()
    const file = join(home, 'config.json')
    writeFileSync(file, JSON.stringify({ ignore: ['~/keep'] }))
    for (const value of ['', 'rel']) {
      vi.stubEnv('HOME', value)
      vi.stubEnv('USERPROFILE', value)
      // Only `status`: it deletes nothing, and the only plugin is a fake.
      const env = process.env as Record<string, string>
      const r = await run(['status', '--format', 'json', '--config', file, cwd], cwd, env, {
        plugins: [fake()],
      })
      expect(r.code, JSON.stringify(value)).toBe(0)
      expect(JSON.parse(r.out).ignore).toContain(join(userInfo().homedir, 'keep'))
    }
  })

  test('with process.env, an empty or relative HOME refuses a `~` target', async () => {
    const { cwd, home } = setup()
    const file = join(home, 'config.json')
    writeFileSync(file, JSON.stringify({ targets: ['~/dev'] }))
    const empty = join(home, 'empty.json')
    writeFileSync(empty, '{}')
    for (const value of ['', 'rel']) {
      vi.stubEnv('HOME', value)
      vi.stubEnv('USERPROFILE', value)
      // A target is swept: the OS account's real `~/dev` must not stand in for it.
      const env = process.env as Record<string, string>
      for (const argv of [
        ['--config', file],
        ['--config', empty, '~/dev'],
      ]) {
        const r = await run(['status', ...argv], cwd, env, { plugins: [fake()] })
        expect(r.code, JSON.stringify([value, argv])).toBe(1)
        expect(r.err).toContain('cannot expand `~` in a target')
        expect(r.out).toBe('')
      }
    }
  })

  test('WORKSTATION_CLEANER_CONVENTION is trimmed, and empty counts as unset', () => {
    const opts = { platform: 'darwin', home: '/Users/me' }
    const native = hostDirs({ WORKSTATION_CLEANER_CONVENTION: 'native' }, opts)
    expect(hostDirs({ WORKSTATION_CLEANER_CONVENTION: ' native ' }, opts)).toEqual(native)
    expect(hostDirs({ WORKSTATION_CLEANER_CONVENTION: '' }, opts)).toEqual(hostDirs({}, opts))
  })

  test('a folder variable that is not absolute is a usage error, `~` included', async () => {
    const { env, cwd } = setup()
    for (const dir of ['~/cfg', 'cfg']) {
      const r = await run(['config'], cwd, { ...env, WORKSTATION_CLEANER_CONFIG_DIR: dir })
      expect(r.code, dir).toBe(2)
      expect(r.err).toContain('WORKSTATION_CLEANER_CONFIG_DIR must be an absolute path')
    }
  })

  test('a bad WORKSTATION_CLEANER_CONVENTION is a usage error for every command', async () => {
    const { env, cwd, home } = setup()
    const file = join(home, 'config.json')
    writeFileSync(file, '{}')
    const bad = { ...env, WORKSTATION_CLEANER_CONVENTION: 'Native' }
    for (const args of [
      ['clean', '--yes', cwd],
      ['plan', '--config', file, cwd],
      ['config', '--config', file],
      ['status', '--config', file, cwd],
    ]) {
      const r = await run(args, cwd, bad)
      expect(r.code, args.join(' ')).toBe(2)
      expect(r.err).toContain('WORKSTATION_CLEANER_CONVENTION must be')
    }
  })
})

describe('plan and clean', () => {
  /** A plugin that runs degraded, with a note, and one that does not run, with a note. */
  const noted = (): Plugin[] => [
    {
      ...fake('orcish'),
      detect: () => ({
        active: true,
        note: 'installed but not running; its worktrees are refused',
      }),
    },
    { ...fake('sleepy'), detect: () => ({ active: false, note: 'not set up' }) },
  ]
  const NOTES = {
    orcish: 'installed but not running; its worktrees are refused',
    sleepy: 'not set up',
  }
  const noteLines = (err: string) => {
    expect(err).toContain('orcish: installed but not running; its worktrees are refused')
    expect(err).toContain('sleepy: not set up')
  }

  test("plan prints each plugin's detect note as a warning line naming it", async () => {
    const { env, home, cwd } = setup()
    const planFile = join(home, 'plan.json')
    const toFile = await run(['plan', '-o', planFile], cwd, env, { plugins: noted() })
    expect(toFile.code).toBe(0)
    noteLines(toFile.err)
    const toStdout = await run(['plan'], cwd, env, { plugins: noted() })
    noteLines(toStdout.err)
    expect(JSON.parse(toStdout.out).candidates).toHaveLength(1)
  })

  test("clean prints each plugin's detect note as a warning line, and its json carries them under notes", async () => {
    const { env, home, cwd } = setup()
    const swept = await run(['clean', '--dry-run'], cwd, env, { plugins: noted() })
    expect(swept.code).toBe(0)
    noteLines(swept.err)
    const dry = await run(['clean', '--dry-run', '--format', 'json'], cwd, env, {
      plugins: noted(),
    })
    noteLines(dry.err)
    expect(JSON.parse(dry.out)).toMatchObject({
      dryRun: true,
      notes: NOTES,
      run: ['artifact:orcish'],
    })

    // With a saved plan, the notes are the re-check's.
    const planFile = join(home, 'plan.json')
    await run(['plan', '-o', planFile], cwd, env, { plugins: noted() })
    const later = await run(['clean', '--plan', planFile, '--dry-run'], cwd, env, {
      plugins: noted(),
    })
    noteLines(later.err)
    const plugins = noted()
    const done = await run(['clean', '--plan', planFile, '--yes', '--format', 'json'], cwd, env, {
      plugins,
    })
    expect(done.code).toBe(0)
    noteLines(done.err)
    expect(JSON.parse(done.out)).toMatchObject({ notes: NOTES, receipt: { status: 'complete' } })
  })

  test('plan writes one file, and clean --plan runs it into a receipt and a log line', async () => {
    const { env, home, cwd } = setup()
    const plugin = fake()
    const planFile = join(home, 'plan.json')
    expect((await run(['plan', '-o', planFile], cwd, env, { plugins: [plugin] })).code).toBe(0)
    expect(JSON.parse(readFileSync(planFile, 'utf8')).candidates).toHaveLength(1)
    const r = await run(['clean', '--plan', planFile, '--yes'], cwd, env, { plugins: [plugin] })
    expect(r.code).toBe(0)
    expect(plugin.removed).toEqual(['artifact:fake'])
    expect(r.out).toContain('removed fake')
    const dirs = hostDirs(env)
    const receipts = readdirSync(join(dirs.state, 'receipts'))
    expect(receipts).toHaveLength(1)
    expect(
      JSON.parse(readFileSync(join(dirs.state, 'receipts', receipts[0]!), 'utf8')),
    ).toMatchObject({
      status: 'complete',
      plan: planFile,
    })
    expect(readFileSync(join(dirs.logs, 'workstation-cleaner.log'), 'utf8')).toContain('"complete"')
  })

  // Plans, receipts and the run log list paths in the home: only the owner may read them.
  test.skipIf(process.platform === 'win32')(
    'the state folders are made 0700, and the plan, the receipt and the log are written 0600',
    async () => {
      const { env, home, cwd } = setup()
      const plugin = fake()
      const mode = (path: string): number => statSync(path).mode & 0o777
      const planFile = join(home, 'plan.json')
      expect((await run(['plan', '-o', planFile], cwd, env, { plugins: [plugin] })).code).toBe(0)
      expect(mode(planFile)).toBe(0o600)
      // Folders and a log an older version made with the default modes are narrowed.
      const dirs = hostDirs(env)
      const log = join(dirs.logs, 'workstation-cleaner.log')
      const receipts = join(dirs.state, 'receipts')
      for (const dir of [dirs.logs, dirs.state, receipts]) {
        mkdirSync(dir, { recursive: true })
        chmodSync(dir, 0o755)
      }
      writeFileSync(log, '', { mode: 0o644 })
      const r = await run(['clean', '--plan', planFile, '--yes'], cwd, env, { plugins: [plugin] })
      expect(r.code).toBe(0)
      expect(mode(dirs.state)).toBe(0o700)
      expect(mode(receipts)).toBe(0o700)
      expect(mode(dirs.logs)).toBe(0o700)
      expect(mode(join(receipts, readdirSync(receipts)[0]!))).toBe(0o600)
      expect(mode(log)).toBe(0o600)
      // A folder `--receipt` names is yours, and keeps its mode.
      const mine = join(home, 'mine')
      mkdirSync(mine, { mode: 0o755 })
      chmodSync(mine, 0o755)
      const again = await run(
        ['clean', '--plan', planFile, '--yes', '--receipt', join(mine, 'r.json')],
        cwd,
        env,
        { plugins: [fake()] },
      )
      expect(again.code).toBe(0)
      expect(mode(mine)).toBe(0o755)
      expect(mode(join(mine, 'r.json'))).toBe(0o600)
    },
  )

  test('clean --plan checks the targets the plan was made over, whatever the directory', async () => {
    const { env } = setup()
    const dir = repo()
    const elsewhere = tempDir()
    const planFile = join(tempDir(), 'plan.json')
    expect((await run(['plan', dir, '-o', planFile], elsewhere, env)).code).toBe(0)
    expect(JSON.parse(readFileSync(planFile, 'utf8')).targets).toEqual([dir])
    const r = await run(['clean', '--plan', planFile, '--yes'], elsewhere, env)
    expect(r.code).toBe(0)
    expect(new Git(dir).rawChecked(['branch', '--format=%(refname:short)']).stdout).not.toContain(
      'merged-a',
    )
  })

  test('a plugins.git entry with an unknown key is refused, naming the plugin and the key', async () => {
    const { env, cwd, home } = setup()
    const config = join(home, 'config.json')
    writeFileSync(config, JSON.stringify({ plugins: { git: { offline: true } } }))
    const r = await run(['status', '--config', config], cwd, env)
    expect(r.code).toBe(2)
    expect(r.err).toContain('plugins.git')
    expect(r.err).toContain('offline')
  })

  test('clean with the real git plugin deletes the merged branch and spares the unmerged one', async () => {
    const { env } = setup()
    const dir = repo()
    const r = await run(['clean', '--yes'], dir, env)
    expect(r.code).toBe(0)
    const branches = new Git(dir).rawChecked(['branch', '--format=%(refname:short)']).stdout
    expect(branches).not.toContain('merged-a')
    expect(branches).toContain('topic')
    expect(r.out).not.toContain(':topic')
  })

  test('--archive pushes an unmerged branch to an archive branch on the remote, then deletes it', async () => {
    const { env } = setup()
    const { dir, bare } = pushedRepo()
    const wip = git(dir, ['rev-parse', 'topic'])
    const r = await cleanTopic(dir, env, '--archive')
    expect(r.code).toBe(0)
    const [archive, ...more] = archives(bare)
    expect(more).toEqual([])
    expect(archive).toMatch(/^refs\/heads\/archive\/worker-local-\d{4}-\d{2}-\d{2}$/)
    // The archive's first parent is the remote main, the second the work it holds.
    expect(git(bare, ['rev-parse', `${archive}^2`])).toBe(wip)
    expect(git(dir, ['branch', '--format=%(refname:short)'])).not.toContain('topic')
    expect(r.out).toContain('Deleted (1)\n  - worker · branch topic\n')
    expect(r.out).toContain('; deleted branch topic\n')
    expect(r.out).toContain(archive)
  })

  test('without --archive the same clean deletes the branch and pushes nothing', async () => {
    const { env } = setup()
    const { dir, bare } = pushedRepo()
    const r = await cleanTopic(dir, env)
    expect(r.code).toBe(0)
    expect(git(dir, ['branch', '--format=%(refname:short)'])).not.toContain('topic')
    expect(archives(bare)).toEqual([])
  })

  test('--archive stops the run with exit 11 when the archive push fails, and keeps the branch', async () => {
    const { env } = setup()
    const { dir } = pushedRepo()
    sh(dir, ['remote', 'set-url', 'origin', join(dirname(dir), 'gone.git')])
    const r = await cleanTopic(dir, env, '--archive')
    expect(r.code).toBe(11)
    expect(r.out).toContain('archive failed')
    expect(git(dir, ['branch', '--format=%(refname:short)'])).toContain('topic')
  })

  test('a failed archive push leaves every later candidate, in every repository', async () => {
    const { env } = setup()
    const { dir } = pushedRepo()
    sh(dir, ['remote', 'set-url', 'origin', join(dirname(dir), 'gone.git')])
    // Its remote works, so only a run that went on after the failure would archive and delete its topic.
    const { dir: other, bare: otherBare } = pushedRepo()
    // Picks run in the order given: the failing one first.
    const picks = [`branch:${dir}:topic`, `branch:${other}:topic`]
    const argv = ['clean', '--archive', ...picks.flatMap((p) => ['--pick', p])]
    const r = await run([...argv, '--allow', 'abandon-unmerged', '--yes', dir, other], dir, env)
    expect(r.code).toBe(11)
    expect(r.out).toContain('archive failed')
    expect(git(dir, ['branch', '--format=%(refname:short)'])).toContain('topic')
    expect(git(other, ['branch', '--format=%(refname:short)'])).toContain('topic')
    expect(archives(otherBare)).toEqual([])
  })

  test('--archive refuses unlanded work in a repository with no remote, in the preview', async () => {
    const { env } = setup()
    const dir = repo()
    const flags = ['--archive', '--pick', `branch:${dir}:topic`, '--allow', 'abandon-unmerged']
    const r = await run(['clean', ...flags, '--dry-run'], dir, env)
    expect(r.code).toBe(0)
    expect(r.out).toContain(`skip    branch:${dir}:topic`)
    expect(r.out).toContain('has no remote to push the archive to')
    expect(r.out).not.toContain('unlanded work of')
  })

  test('--archive --dry-run says unlanded work would be pushed; without --archive it does not', async () => {
    const { env } = setup()
    const { dir, bare } = pushedRepo()
    const flags = ['--pick', `branch:${dir}:topic`, '--allow', 'abandon-unmerged', '--dry-run']
    const r = await run(['clean', '--archive', ...flags], dir, env)
    expect(r.code).toBe(0)
    expect(r.out).toContain(`delete  branch:${dir}:topic`)
    expect(r.out).toContain(
      "archive: unlanded work of 1 item(s) is pushed to its repository's remote",
    )
    expect((await run(['clean', ...flags], dir, env)).out).not.toContain('archive:')
    const json = await run(['clean', '--archive', '--format', 'json', ...flags], dir, env)
    expect(JSON.parse(json.out).archive).toEqual([`branch:${dir}:topic`])
    expect(archives(bare)).toEqual([])
  })

  test('--archive --dry-run with only merged work says nothing is pushed', async () => {
    const { env } = setup()
    const { dir } = pushedRepo()
    sh(dir, ['branch', 'merged-a', 'main'])
    const flags = ['--archive', '--pick', `branch:${dir}:merged-a`, '--dry-run']
    const r = await run(['clean', ...flags], dir, env)
    expect(r.code).toBe(0)
    expect(r.out).toContain(`delete  branch:${dir}:merged-a`)
    expect(r.out).not.toContain('archive:')
    const json = await run(['clean', '--format', 'json', ...flags], dir, env)
    expect(JSON.parse(json.out).archive).toEqual([])
  })

  test('--archive --dry-run does not say the work of a worktree whose directory is gone is pushed', async () => {
    const { env } = setup()
    const { dir, bare } = pushedRepo()
    const wt = join(dirname(dir), 'wt-gone')
    sh(dir, ['worktree', 'add', '-q', '-b', 'gone', wt, 'main'])
    sh(wt, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', bare, 'sub'])
    sh(join(wt, 'sub'), ['commit', '--allow-empty', '-m', 'only here'])
    // Its git dir keeps the submodule's commit, which no archive holds.
    rmSync(wt, { recursive: true })
    const flags = ['--pick', `worktree:${wt}`, '--allow', 'abandon-unmerged', '--dry-run']
    const r = await run(['clean', '--archive', ...flags], dir, env)
    expect(r.out).toContain(`delete  worktree:${wt}`)
    expect(r.out).not.toContain('archive:')
    const json = await run(['clean', '--archive', '--format', 'json', ...flags], dir, env)
    expect(JSON.parse(json.out).archive).toEqual([])
  })

  test('--archive pushes one archive per repository a run, and gives the day’s second run the -2 suffix', async () => {
    const { env } = setup()
    const { dir, bare } = pushedRepo()
    sh(dir, ['checkout', '-q', '-b', 'other'])
    sh(dir, ['commit', '--allow-empty', '-m', 'more wip'])
    sh(dir, ['checkout', '-q', 'main'])
    sh(dir, ['checkout', '-q', '-b', 'later'])
    sh(dir, ['commit', '--allow-empty', '-m', 'later wip'])
    sh(dir, ['checkout', '-q', 'main'])
    const tips = ['topic', 'other', 'later'].map((b) => git(dir, ['rev-parse', b]))
    const cleaned = async (...names: string[]) => {
      const picks = names.flatMap((n) => ['--pick', `branch:${dir}:${n}`])
      const argv = ['clean', '--archive', ...picks, '--allow', 'abandon-unmerged', '--yes']
      return (await run(argv, dir, env)).code
    }
    expect(await cleaned('topic', 'other')).toBe(0)
    expect(archives(bare)).toHaveLength(1)
    expect(await cleaned('later')).toBe(0)
    const found = archives(bare).sort()
    expect(found).toHaveLength(2)
    expect(found[0]).toMatch(/^refs\/heads\/archive\/worker-local-\d{4}-\d{2}-\d{2}$/)
    expect(found[1]).toBe(`${found[0]}-2`)
    const work = found.map((ref) =>
      git(bare, ['log', '-1', '--format=%P', ref]).split(' ').slice(1),
    )
    expect(work).toEqual([tips.slice(0, 2), tips.slice(2)])
    const left = git(dir, ['branch', '--format=%(refname:short)'])
    expect(left).not.toContain('topic')
    expect(left).not.toContain('other')
  })

  test('clean --plan names a protest the plan did not allow, and says it is allowed when the plan is made', async () => {
    const { env, home } = setup()
    const dir = repo()
    const planFile = join(home, 'plan.json')
    const planned = ['plan', '--pick', `branch:${dir}:topic`, '-o', planFile]
    expect((await run(planned, dir, env)).code).toBe(0)
    const r = await run(['clean', '--plan', planFile, '--dry-run'], dir, env)
    expect(r.code).toBe(0)
    expect(r.out).toContain('not-allowed: needs --allow abandon-unmerged when the plan is made')
    // The generic protest is not asked for: git's names the loss.
    expect(r.out).not.toContain('discard-user-data')
  })

  test('--archive applies to a clean from a saved plan', async () => {
    const { env, home } = setup()
    const { dir, bare } = pushedRepo()
    const wip = git(dir, ['rev-parse', 'topic'])
    const planFile = join(home, 'plan.json')
    const planned = ['plan', '--pick', `branch:${dir}:topic`, '--allow', 'abandon-unmerged']
    expect((await run([...planned, '-o', planFile], dir, env)).code).toBe(0)
    const r = await run(['clean', '--plan', planFile, '--archive', '--yes'], dir, env)
    expect(r.code).toBe(0)
    const [archive, ...more] = archives(bare)
    expect(more).toEqual([])
    expect(git(bare, ['rev-parse', `${archive}^2`])).toBe(wip)
    expect(git(dir, ['branch', '--format=%(refname:short)'])).not.toContain('topic')
  })

  test('--archive-exclude leaves matching files out of a worktree’s snapshot', async () => {
    const { env } = setup()
    const { dir, bare } = pushedRepo()
    const wt = join(dirname(dir), 'wt-dirty')
    sh(dir, ['worktree', 'add', '-q', '-b', 'dirty', wt, 'main'])
    writeFileSync(join(wt, 'keep.txt'), 'kept\n')
    writeFileSync(join(wt, 'notes.log'), 'left out\n')
    const argv = ['clean', '--archive', '--archive-exclude', '*.log', '--yes']
    const r = await run(
      [...argv, '--pick', `worktree:${wt}`, '--allow', 'discard-changes', '--worktrees'],
      dir,
      env,
    )
    expect(r.code).toBe(0)
    expect(existsSync(wt)).toBe(false)
    const [archive] = archives(bare)
    const files = git(bare, ['ls-tree', '--name-only', `${archive}^2`]).split('\n')
    expect(files).toContain('keep.txt')
    expect(files).not.toContain('notes.log')
    expect(git(bare, ['log', '-1', '--format=%B', archive!])).toContain(
      'left out (excluded): notes.log',
    )
  })

  test('a protest is skipped until its code is allowed by name', async () => {
    const { env, cwd } = setup()
    const objections: Objection[] = [
      {
        by: 'fake',
        candidate: 'artifact:fake',
        level: 'protest',
        code: 'lossy',
        reason: 'loses data',
      },
    ]
    const plugin = fake('fake', { objections })
    const skipped = await run(['clean', '--yes'], cwd, env, { plugins: [plugin] })
    expect(plugin.removed).toEqual([])
    expect(skipped.out).toContain('would delete: 0')
    const done = await run(['clean', '--yes', '--allow', 'lossy'], cwd, env, { plugins: [plugin] })
    expect(done.code).toBe(0)
    expect(plugin.removed).toEqual(['artifact:fake'])
  })

  test('--dry-run shows the steps and deletes nothing', async () => {
    const { env, cwd } = setup()
    const plugin = fake()
    const r = await run(['clean', '--dry-run'], cwd, env, { plugins: [plugin] })
    expect(r.code).toBe(0)
    expect(r.out).toContain('delete  artifact:fake')
    expect(plugin.removed).toEqual([])
    expect(existsSync(join(hostDirs(env).state, 'receipts'))).toBe(false)
  })

  test('without --yes it asks; no terminal refuses with 2, a no deletes nothing', async () => {
    const { env, cwd } = setup()
    const plugin = fake()
    expect((await run(['clean'], cwd, env, { plugins: [plugin] })).code).toBe(2)
    const no = await run(['clean'], cwd, env, { plugins: [plugin], confirm: () => false })
    expect(no.code).toBe(0)
    expect(no.err).toContain('nothing deleted')
    expect(plugin.removed).toEqual([])
    const yes = await run(['clean'], cwd, env, { plugins: [plugin], confirm: () => true })
    expect(yes.code).toBe(0)
    expect(plugin.removed).toEqual(['artifact:fake'])
  })

  test('a failed delete exits 11 and the receipt says which', async () => {
    const { env, cwd } = setup()
    const broken: Plugin = {
      ...fake(),
      delete: () => {
        throw new Error('disk on fire')
      },
    }
    const r = await run(['clean', '--yes', '--format', 'json'], cwd, env, { plugins: [broken] })
    expect(r.code).toBe(11)
    expect(JSON.parse(r.out).receipt.steps[0]).toMatchObject({
      result: 'failed',
      error: 'disk on fire',
    })
  })

  test('--plan - reads stdin, and needs --yes or --dry-run', async () => {
    const { env, cwd } = setup()
    const plugin = fake()
    const planned = (await run(['plan'], cwd, env, { plugins: [plugin] })).out
    expect((await run(['clean', '--plan', '-'], cwd, env, { plugins: [plugin] })).code).toBe(2)
    const r = await run(['clean', '--plan', '-', '--yes'], cwd, env, {
      plugins: [plugin],
      readStdin: () => planned,
    })
    expect(r.code).toBe(0)
    expect(plugin.removed).toEqual(['artifact:fake'])
  })

  test('options that contradict each other are refused', async () => {
    const { env, cwd, home } = setup()
    const f = join(home, 'p.json')
    expect((await run(['clean', '--yes', '--dry-run'], cwd, env)).code).toBe(2)
    expect((await run(['clean', '--dry-run', '--receipt', f], cwd, env)).code).toBe(2)
    expect((await run(['clean', '--plan', f, '--pick', 'x'], cwd, env)).code).toBe(2)
    expect((await run(['clean', '--plan', f, '--spare', 'x'], cwd, env)).code).toBe(2)
    expect((await run(['clean', '--plan', f, '--worktrees'], cwd, env)).code).toBe(2)
    expect((await run(['clean', '-i', '--pick', 'x'], cwd, env)).code).toBe(2)
    expect((await run(['clean', '-i', '--plan', '-'], cwd, env)).code).toBe(2)
    const exclude = await run(['clean', '--archive-exclude', '*.log', '--dry-run'], cwd, env)
    expect(exclude.code).toBe(2)
    expect(exclude.err).toContain('--archive-exclude has no effect without --archive')
    const branchesOnly = ['clean', '--branches', '--archive', '--archive-exclude', '*.log']
    const noWorktree = await run([...branchesOnly, '--dry-run'], cwd, env)
    expect(noWorktree.code).toBe(2)
    expect(noWorktree.err).toContain('--branches cleans no worktree')
    const noGit = await run(['clean', '--plugin', 'node', '--archive', '--dry-run'], cwd, env)
    expect(noGit.code).toBe(2)
    expect(noGit.err).toContain('this run does not use the git plugin')
    const injected = await run(['clean', '--archive', '--dry-run'], cwd, env, {
      plugins: [fake('git')],
    })
    expect(injected.code).toBe(2)
    expect(injected.err).toContain('the given plugins cannot archive')
    // Refused before the plugins are built, so a config naming an unknown one does not hide it.
    writeFileSync(f, JSON.stringify({ plugins: { nope: {} } }))
    const beforeConfig = await run(['clean', '--archive', '--config', f, '--dry-run'], cwd, env, {
      plugins: [fake('git')],
    })
    expect(beforeConfig.code).toBe(2)
    expect(beforeConfig.err).toContain('the given plugins cannot archive')
    const both = await run(['clean', '--pick', 'a:x', '--spare', 'a:x', '--dry-run'], cwd, env, {
      plugins: [fake()],
    })
    expect(both.code).toBe(2)
    expect(both.err).toContain('a:x is both picked and spared')
  })

  test('--pick adds a candidate held for review to the default; --spare takes one away', async () => {
    const { env, cwd } = setup()
    const held = fake('held', { candidate: { held: true } })
    const plain = fake('plain')
    const plugins = [held, plain]
    const ran = async (argv: string[]) =>
      JSON.parse(
        (await run(['clean', '--dry-run', '--format', 'json', ...argv], cwd, env, { plugins })).out,
      ).run
    expect(await ran([])).toEqual(['artifact:plain'])
    expect(await ran(['--pick', 'artifact:held'])).toEqual(['artifact:plain', 'artifact:held'])
    expect(await ran(['--spare', 'artifact:plain'])).toEqual([])
    expect(await ran(['--spare', 'artifact:*', '--pick', 'artifact:held'])).toEqual([])
  })

  test('a lost candidate is never in the default: it runs only when picked and discard-user-data is allowed', async () => {
    const { env, cwd } = setup()
    const plugins = [fake('lost', { candidate: { costDescription: 'lost' } }), fake('plain')]
    const preview = async (argv: string[]) =>
      JSON.parse(
        (await run(['clean', '--dry-run', '--format', 'json', ...argv], cwd, env, { plugins })).out,
      )
    expect((await preview([])).run).toEqual(['artifact:plain'])
    expect((await preview(['--allow', 'discard-user-data'])).run).toEqual(['artifact:plain'])
    const picked = await preview(['--pick', 'artifact:lost'])
    expect(picked.run).toEqual(['artifact:plain'])
    expect(plain(picked.dropped)).toEqual([
      { id: 'artifact:lost', reason: 'not-allowed', detail: 'needs --allow discard-user-data' },
    ])
    expect(picked.dropped[0].explain).toMatchObject({
      title: expect.any(String),
      todo: expect.arrayContaining([
        expect.objectContaining({ flag: '--allow discard-user-data' }),
      ]),
    })
    expect(
      (await preview(['--pick', 'artifact:lost', '--allow', 'discard-user-data'])).run,
    ).toEqual(['artifact:plain', 'artifact:lost'])
  })

  test('status shows what deleting each candidate costs, and the protest a lost one carries', async () => {
    const { env, cwd } = setup()
    const plugins = [
      fake('lost', { candidate: { costDescription: 'lost' } }),
      fake('built', { candidate: { costDescription: 'rebuild' } }),
      fake('plain'),
    ]
    const out = (await run(['status'], cwd, env, { plugins })).out
    expect(out).toContain('  review  lost        artifact:lost')
    expect(out).toContain('protest discard-user-data (workstation-cleaner)')
    expect(out).toContain('  delete  rebuild     artifact:built')
    expect(out).toContain('  delete  -           artifact:plain')
  })

  test('status shows an id under the home folder with ~, and --pick and --spare take that form', async () => {
    const { env: base, cwd } = setup()
    const home = tempDir()
    const env = { ...base, HOME: home }
    const dir = join(home, 'dev', 'cache')
    const plugins = [fake('cache', { candidate: { id: `artifact:${dir}`, held: true } })]
    const status = await run(['status'], cwd, env, { plugins })
    expect(status.out).toMatch(/review\s+-\s+artifact:~\/dev\/cache/)
    expect(status.out).not.toContain(home)
    const ran = async (argv: string[]) =>
      JSON.parse(
        (await run(['clean', '--dry-run', '--format', 'json', ...argv], cwd, env, { plugins })).out,
      ).run
    expect(await ran(['--pick', 'artifact:~/dev/cache'])).toEqual([`artifact:${dir}`])
    expect(await ran(['--pick', 'artifact:~/dev/cache', '--spare', 'artifact:~/dev/*'])).toEqual([])
  })

  test('~ stands for the home folder right after the kind, a branch id included', () => {
    expect(tildeId('branch:/h/me/repo:main', '/h/me')).toBe('branch:~/repo:main')
    expect(tildeId('branch:/h/me:main', '/h/me')).toBe('branch:~:main')
    expect(tildeId('worktree:/h/meow/x', '/h/me')).toBe('worktree:/h/meow/x')
    expect(untildeId('branch:~/repo:main', '/h/me')).toBe('branch:/h/me/repo:main')
    expect(untildeId('~/x', '/h/me')).toBe('/h/me/x')
    expect(untildeId('feat/~x', '/h/me')).toBe('feat/~x')
  })

  test('a --pick with ~ matches when HOME goes through a symlink, whichever spelling the id has, and status shows ~', async () => {
    const { env: base, cwd } = setup()
    const real = tempDir()
    const link = join(tempDir(), 'home')
    symlinkSync(real, link)
    const env = { ...base, HOME: link }
    expect(tildeId(`worktree:${real}/wt`, link)).toBe('worktree:~/wt')
    expect(tildeId(`worktree:${link}/wt`, link)).toBe('worktree:~/wt')
    for (const home of [real, link]) {
      const id = `artifact:${join(home, 'dev', 'cache')}`
      const plugins = [fake('cache', { candidate: { id, held: true } })]
      expect((await run(['status'], cwd, env, { plugins })).out).toContain('artifact:~/dev/cache')
      const clean = ['clean', '--dry-run', '--format', 'json', '--pick', 'artifact:~/dev/cache']
      const picked = JSON.parse((await run(clean, cwd, env, { plugins })).out)
      expect(picked).toMatchObject({ run: [id], dropped: [] })
      const planned = await run(['plan', '-o', '-', '--pick', 'artifact:~/dev/cache'], cwd, env, {
        plugins,
      })
      expect(JSON.parse(planned.out).pick).toEqual([id])
    }
    // One that names nothing is dropped once, under HOME as given.
    const plugins = [fake('cache')]
    const none = ['clean', '--dry-run', '--format', 'json', '--pick', 'artifact:~/none']
    expect(JSON.parse((await run(none, cwd, env, { plugins })).out).dropped).toEqual([
      expect.objectContaining({ id: `artifact:${link}/none`, reason: 'gone' }),
    ])
  })

  test('a --spare with ~ matches whether HOME ends in a slash or is a symlink', async () => {
    const { env: base, cwd } = setup()
    const real = tempDir()
    const link = join(tempDir(), 'home')
    symlinkSync(real, link)
    expect(untildeSpare('worktree:~/wt', link)).toEqual([
      `worktree:${link}/wt`,
      `worktree:${real}/wt`,
    ])
    expect(untildeSpare('worktree:~/wt', real)).toEqual([`worktree:${real}/wt`])
    const dir = join(real, 'dev', 'cache')
    const plugins = [fake('cache', { candidate: { id: `artifact:${dir}` } })]
    const ran = async (HOME: string, spare: string[] = ['--spare', 'artifact:~/dev/cache']) => {
      const argv = ['clean', '--dry-run', '--format', 'json', ...spare]
      return JSON.parse((await run(argv, cwd, { ...base, HOME }, { plugins })).out).run
    }
    expect(await ran(`${real}/`, [])).toEqual([`artifact:${dir}`])
    expect(await ran(`${real}/`)).toEqual([])
    expect(await ran(link)).toEqual([])
  })

  test('a plan of another version is refused: sweep again', async () => {
    const { env, home, cwd } = setup()
    const v1 = {
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      targets: [cwd],
      select: null,
      pick: [],
      spare: [],
      allow: [],
      ignore: [],
      warnings: [],
      candidates: [],
      objections: [],
    }
    const refusal = `v1.json: a version 1 plan; this workstation-cleaner reads version ${PLAN_VERSION}: sweep again`
    expect(() => parsePlan(JSON.stringify(v1), 'v1.json')).toThrow(refusal)
    const planFile = join(home, 'v1.json')
    writeFileSync(planFile, JSON.stringify(v1))
    const r = await run(['clean', '--plan', planFile, '--dry-run'], cwd, env, {
      plugins: [fake()],
    })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(
      `a version 1 plan; this workstation-cleaner reads version ${PLAN_VERSION}: sweep again`,
    )
  })

  test('a plan of this version without targetsGiven is refused: sweep again', async () => {
    const { env, home, cwd } = setup()
    const old = {
      version: PLAN_VERSION,
      createdAt: '2026-01-01T00:00:00.000Z',
      targets: [cwd],
      select: null,
      pick: [],
      spare: [],
      allow: [],
      ignore: [],
      warnings: [],
      descriptors: [],
      candidates: [],
      objections: [],
    }
    const refusal = new RegExp(
      `^old\\.json: a version ${PLAN_VERSION} plan this workstation-cleaner cannot read \\(targetsGiven: .*\\): sweep again$`,
    )
    expect(() => parsePlan(JSON.stringify(old), 'old.json')).toThrow(refusal)
    expect(
      parsePlan(JSON.stringify({ ...old, targetsGiven: false }), 'new.json').targetsGiven,
    ).toBe(false)
    const planFile = join(home, 'old.json')
    writeFileSync(planFile, JSON.stringify(old))
    const r = await run(['clean', '--plan', planFile, '--dry-run'], cwd, env, {
      plugins: [fake()],
    })
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      `a version ${PLAN_VERSION} plan this workstation-cleaner cannot read (targetsGiven: `,
    )
    expect(r.err).toContain('): sweep again')
  })

  test('-i runs exactly the ticked candidates and asks for their protests by code', async () => {
    const { env, cwd } = setup()
    const objections: Objection[] = [
      { by: 'b', candidate: 'artifact:b', level: 'protest', code: 'lossy', reason: 'loses data' },
    ]
    const a = fake('a')
    const b = fake('b', { objections })
    const shown: string[] = []
    const asked: string[] = []
    const r = await run(['clean', '-i', '--yes'], cwd, env, {
      plugins: [a, b],
      checklist: (_q, items) => {
        shown.push(...items.map((i) => `${i.label} ${i.checked ? '[x]' : '[ ]'}`))
        return [1]
      },
      confirm: (q) => {
        asked.push(q)
        return true
      },
    })
    expect(r.code).toBe(0)
    expect(shown).toEqual([
      'artifact:a  delete: idle for a week [x]',
      'artifact:b  review: idle for a week [ ]',
    ])
    expect(asked).toEqual(['artifact:b carries lossy (loses data): allow it?'])
    expect(a.removed).toEqual([])
    expect(b.removed).toEqual(['artifact:b'])
  })

  test('a failure of several lines stays under its row in the receipt', async () => {
    const { env, cwd } = setup()
    const p = fake('multi')
    p.delete = () => {
      throw new Error('command failed (exit 1): tool rm x\nerror: first line\nerror: second line')
    }
    const r = await run(['clean', '--yes'], cwd, env, { plugins: [p] })
    expect(r.code).toBe(11)
    // Each line of the message stays under its card.
    expect(r.out).toMatch(/Failed \(1\)\n  The delete failed \(1\)\n    .+\n/)
    expect(r.out).toContain(
      '    command failed (exit 1): tool rm x\n' +
        '    error: first line\n' +
        '    error: second line\n',
    )
    expect(r.out).toContain('    - multi\n')
  })

  test('-i: a yes to a protest allows only the row asked about', async () => {
    const { env, cwd } = setup()
    const lossy = (id: string): Objection => ({
      by: id,
      candidate: `artifact:${id}`,
      level: 'protest',
      code: 'lossy',
      reason: 'loses data',
    })
    const a = fake('a', { objections: [lossy('a')] })
    const b = fake('b', { objections: [lossy('b')] })
    const asked: string[] = []
    const r = await run(['clean', '-i', '--yes'], cwd, env, {
      plugins: [a, b],
      checklist: () => [0, 1],
      // Yes for a, no for b: b carries the same code but must not run on a's yes.
      confirm: (q) => {
        asked.push(q)
        return q.startsWith('artifact:a ')
      },
    })
    expect(r.code).toBe(0)
    expect(asked).toEqual([
      'artifact:a carries lossy (loses data): allow it?',
      'artifact:b carries lossy (loses data): allow it?',
    ])
    expect(a.removed).toEqual(['artifact:a'])
    expect(b.removed).toEqual([])
  })

  test('-i: a row left out for a no to a code another row got a yes to is listed as dropped, in the preview and the receipt', async () => {
    const { env, cwd } = setup()
    const lossy = (id: string): Objection => ({
      by: id,
      candidate: `artifact:${id}`,
      level: 'protest',
      code: 'lossy',
      reason: 'loses data',
    })
    const a = fake('a', { objections: [lossy('a')] })
    const b = fake('b', { objections: [lossy('b')] })
    const receipt = join(cwd, 'receipt.json')
    const r = await run(['clean', '-i', '--yes', '--receipt', receipt], cwd, env, {
      plugins: [a, b],
      checklist: () => [0, 1],
      confirm: (q) => q.startsWith('artifact:a '),
    })
    expect(r.code).toBe(0)
    expect(b.removed).toEqual([])
    expect(r.out).toContain('Partly done: 1 deleted · 1 left out\n')
    expect(r.out).toMatch(
      /Skipped or left out \(1\)\n.*\n.*\n    you said no to lossy.*\n.*\n    - b\n/,
    )
    const saved = JSON.parse(readFileSync(receipt, 'utf8')) as Receipt
    expect(saved.dropped).toEqual([
      expect.objectContaining({
        id: 'artifact:b',
        reason: 'not-allowed',
        explain: expect.objectContaining({ title: expect.any(String) }),
      }),
    ])
  })

  test('-i: a row that gains a protest while the delete prompt waits is not covered by a yes to another row', async () => {
    const { env, cwd } = setup()
    const lossy = (id: string): Objection => ({
      by: id,
      candidate: `artifact:${id}`,
      level: 'protest',
      code: 'lossy',
      reason: 'loses data',
    })
    const cNow: Objection[] = []
    const a = fake('a', { objections: [lossy('a')] })
    const c = fake('c', { objections: cNow })
    const receipt = join(cwd, 'receipt.json')
    const asked: string[] = []
    const r = await run(['clean', '-i', '--receipt', receipt], cwd, env, {
      plugins: [a, c],
      checklist: (_q, items) => items.map((_, i) => i),
      confirm: (q) => {
        asked.push(q)
        // c gains the code a was allowed, while the person reads the preview.
        if (q.startsWith('Delete')) {
          cNow.push(lossy('c'))
          return true
        }
        return q.startsWith('artifact:a ')
      },
    })
    expect(r.code).toBe(0)
    expect(asked).toEqual(['artifact:a carries lossy (loses data): allow it?', 'Delete 2 items?'])
    expect(a.removed).toEqual(['artifact:a'])
    expect(c.removed).toEqual([])
    const saved = JSON.parse(readFileSync(receipt, 'utf8')) as Receipt
    expect(saved.dropped).toContainEqual(
      expect.objectContaining({ id: 'artifact:c', reason: 'not-allowed' }),
    )
  })

  test('-i on a saved plan asks about the protests as they are now, not as the plan saw them', async () => {
    const { env, cwd } = setup()
    const lossy = (id: string): Objection => ({
      by: id,
      candidate: `artifact:${id}`,
      level: 'protest',
      code: 'lossy',
      reason: 'loses data',
    })
    // c has no protest when the plan is made, and gains one before the clean.
    const cNow: Objection[] = []
    const a = fake('a', { objections: [lossy('a')] })
    const c = fake('c', { objections: cNow })
    const saved = join(cwd, 'plan.json')
    expect((await run(['plan', '-o', saved], cwd, env, { plugins: [a, c] })).code).toBe(0)
    cNow.push(lossy('c'))
    const asked: string[] = []
    const labels: string[] = []
    const r = await run(['clean', '--plan', saved, '-i', '--yes'], cwd, env, {
      plugins: [a, c],
      checklist: (_q, items) => {
        labels.push(...items.map((i) => i.label))
        return items.map((_, i) => i)
      },
      confirm: (q) => {
        asked.push(q)
        return q.startsWith('artifact:a ')
      },
    })
    expect(r.code).toBe(0)
    expect(labels).toEqual([
      expect.stringContaining('artifact:a  review'),
      expect.stringContaining('artifact:c  review'),
    ])
    expect(asked).toEqual([
      'artifact:a carries lossy (loses data): allow it?',
      'artifact:c carries lossy (loses data): allow it?',
    ])
    expect(a.removed).toEqual(['artifact:a'])
    expect(c.removed).toEqual([])
  })

  test('a candidate blocked by one it requires names it and what it needs, in the preview and the checklist', async () => {
    const { env, cwd } = setup()
    const plugins = () => [
      fake('outer', { candidate: { requires: ['artifact:inner'] } }),
      fake('inner', { candidate: { unmeasured: true } }),
    ]
    const why = 'requires artifact:inner, which needs --allow unmeasured'
    const r = await run(['clean', '--dry-run'], cwd, env, { plugins: plugins() })
    expect(r.out).toContain(`  skip    artifact:outer\n          blocked: ${why}\n`)
    const shown: string[] = []
    await run(['clean', '-i', '--dry-run'], cwd, env, {
      plugins: plugins(),
      checklist: (_q, items) => {
        shown.push(...items.map((i) => i.label))
        return []
      },
    })
    expect(shown).toEqual([
      `artifact:outer  delete: idle for a week (blocked: ${why})`,
      'artifact:inner  review: idle for a week',
    ])
  })

  test('-i with no terminal is refused with exit 2', async () => {
    const { env, cwd } = setup()
    expect((await run(['clean', '-i'], cwd, env, { plugins: [fake()] })).code).toBe(2)
  })

  test('a plan naming a plugin nobody has is refused with exit 2: sweep again', async () => {
    const { env, cwd, home } = setup()
    const planFor = (owner: string): string =>
      JSON.stringify({
        version: PLAN_VERSION,
        createdAt: '2026-01-01T00:00:00.000Z',
        targets: [cwd],
        targetsGiven: false,
        select: null,
        pick: [],
        spare: [],
        allow: [],
        warnings: [],
        descriptors: [],
        candidates: [
          {
            id: `artifact:${owner}`,
            kind: 'artifact',
            ref: owner,
            owner,
            why: 'idle',
            evidence: {},
          },
        ],
        objections: [],
      })
    // claude-code was a shipped plugin until #1017; a plan saved before then names it.
    const planFile = join(home, 'plan.json')
    writeFileSync(planFile, planFor('claude-code'))
    const r = await run(['clean', '--plan', planFile, '--yes'], cwd, env)
    expect(r.code).toBe(2)
    expect(r.err).toContain('claude-code')
    expect(r.err).toContain('sweep again')
    const plugin = fake()
    const stdin = await run(['clean', '--plan', '-', '--yes'], cwd, env, {
      plugins: [plugin],
      readStdin: () => planFor('ghost'),
    })
    expect(stdin.code).toBe(2)
    expect(stdin.err).toContain('ghost')
    expect(plugin.removed).toEqual([])
    // A plugin that is only skipped is still known: its candidate is dropped as gone, not refused.
    writeFileSync(planFile, planFor('fake'))
    const skipped = await run(
      ['clean', '--plan', planFile, '--yes', '--skip-plugin', 'fake'],
      cwd,
      env,
      {
        plugins: [plugin, fake('other')],
      },
    )
    expect(skipped.code).toBe(0)
    expect(skipped.out).toContain('gone')
  })

  test('a saved plan drops as gone the candidates of a package the config names and the run does not load', async () => {
    const { env, cwd, home } = setup()
    const config = join(home, 'c.json')
    const planFile = join(home, 'plan.json')
    const candidate = (owner: string) => ({
      id: `artifact:${owner}`,
      kind: 'artifact',
      ref: owner,
      owner,
      why: 'idle',
      evidence: {},
    })
    writeFileSync(
      planFile,
      JSON.stringify({
        version: PLAN_VERSION,
        createdAt: '2026-01-01T00:00:00.000Z',
        targets: [cwd],
        targetsGiven: true,
        select: null,
        pick: [],
        spare: [],
        allow: [],
        warnings: [],
        descriptors: [],
        candidates: [candidate('podman')],
        objections: [],
      }),
    )
    const gone = { id: 'artifact:podman', reason: 'gone', detail: 'no plugin proposes it now' }
    const podman = { package: '@x/podman' }
    const left = [
      { podman, extra: ['--skip-plugin', 'podman'] },
      { podman: { ...podman, enabled: false }, extra: [] },
      { podman, extra: ['--plugin', 'git'] },
    ]
    for (const { podman, extra } of left) {
      writeFileSync(config, JSON.stringify({ plugins: { podman } }))
      const argv = [
        'clean',
        '--config',
        config,
        '--plan',
        planFile,
        '--dry-run',
        '--format',
        'json',
      ]
      const r = await run([...argv, ...extra], cwd, env)
      expect(r.err, extra.join(' ')).not.toContain('sweep again')
      expect(r.code, extra.join(' ')).toBe(0)
      expect(plain(JSON.parse(r.out).dropped), extra.join(' ')).toEqual([gone])
    }
    // With the given plugins no package is loaded: the candidate is gone too, and the run goes on.
    writeFileSync(config, JSON.stringify({ plugins: { podman } }))
    const plugin = fake()
    const argv = ['clean', '--config', config, '--plan', planFile, '--yes']
    const r = await run(argv, cwd, env, { plugins: [plugin] })
    expect(r.code).toBe(0)
    expect(r.out).toContain('gone')
  })

  test('a saved plan runs what it can when one of its plugins is only skipped', async () => {
    const { env, cwd, home } = setup()
    const planFile = join(home, 'plan.json')
    const skip = fake('skip')
    const other = fake('other')
    const plugins = [skip, other]
    expect((await run(['plan', '-o', planFile], cwd, env, { plugins })).code).toBe(0)
    const argv = ['clean', '--plan', planFile, '--yes', '--skip-plugin', 'skip']
    const r = await run(argv, cwd, env, { plugins })
    expect(r.code).toBe(0)
    expect(r.out).toContain('gone')
    expect(skip.removed).toEqual([])
    expect(other.removed).toEqual(['artifact:other'])
  })

  test('a plan that moved since is dropped as changed', async () => {
    const { env, cwd, home } = setup()
    let bytes = 10
    const plugin: Plugin = {
      ...fake(),
      discover: async (x) => [{ ...(await fake().discover!(x))[0]!, evidence: { bytes } }],
    }
    const planFile = join(home, 'plan.json')
    await run(['plan', '-o', planFile], cwd, env, { plugins: [plugin] })
    bytes = 99
    const r = await run(['clean', '--plan', planFile, '--yes'], cwd, env, { plugins: [plugin] })
    expect(r.out).toContain('skip    artifact:fake')
    expect(r.out).toContain('changed')
  })

  test('clean --plan deletes only what the preview showed as delete, though a block clears before the delete', async () => {
    const { env, cwd, home } = setup()
    const planFile = join(home, 'plan.json')
    await run(['plan', '-o', planFile], cwd, env, { plugins: [fake('a'), fake('b')] })
    const busy: Objection[] = [
      { by: 'b', candidate: 'artifact:b', level: 'refuse', code: 'busy', reason: 'in use' },
    ]
    // Busy at the preview's re-check, free again by the one right before the delete.
    let checks = 0
    const a = fake('a')
    const b = { ...fake('b'), object: () => (++checks === 1 ? busy : []) }
    const asked: string[] = []
    const r = await run(['clean', '--plan', planFile], cwd, env, {
      plugins: [a, b],
      confirm: (q) => {
        asked.push(q)
        return true
      },
    })
    expect(asked).toEqual(['Delete 1 item?'])
    expect(a.removed).toEqual(['artifact:a'])
    expect(b.removed).toEqual([])
    // The preview and the receipt each name the skip and why.
    expect(r.out).toContain('  skip    artifact:b\n          blocked: b: in use\n')
    expect(r.out).toMatch(/Skipped or left out \(1\)\n(.*\n)*    b: in use\n(.*\n)*    - b\n/)
  })

  test('--help and a missing plan file', async () => {
    const { env, cwd } = setup()
    expect((await run(['clean', '--help'], cwd, env)).code).toBe(0)
    expect((await run(['clean', '--plan', join(cwd, 'nope.json'), '--yes'], cwd, env)).code).toBe(1)
  })
})
