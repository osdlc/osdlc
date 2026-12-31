/** The `cargo` and `node` plugins against real repositories, linked worktrees and temp directories. */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { asAsync, spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import type { ProcessHolder, ProcessProbe } from '@osdlc/repo-cleaner'
import { Git } from '@osdlc/typed-git'
import { IDENTITY, makeGitFixture } from '@osdlc/typed-git/testing'

import {
  FOLDER_UNREADABLE,
  cargoPlugin,
  clean,
  nodePlugin,
  plan,
  pluginKit,
  recheck,
  survey,
  type ArtifactOptions,
  type Ctx,
  type PathCandidate,
  type Plugin,
} from '../src/index.ts'
import { CARGO_LEGEND, cargoDefinition } from '../src/cargo.ts'
import { checkAgain, type Row } from '../src/helpers.ts'
import { NODE_LEGEND, nodeDefinition } from '../src/node.ts'
import * as entry from '../src/index.ts'
import { contractSuite, fakeRunner } from '../src/testing.ts'

const NOW = new Date('2026-11-19T12:00:00Z')
const HOUR = 3_600_000
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * HOUR)

const cleanups: Array<() => void> = []
const INCREMENTAL_VARS = ['CARGO_INCREMENTAL', 'CARGO_BUILD_INCREMENTAL'] as const
let savedEnv: Array<string | undefined> = []
beforeEach(() => {
  savedEnv = INCREMENTAL_VARS.map((k) => process.env[k])
  for (const k of INCREMENTAL_VARS) delete process.env[k]
})
afterEach(() => {
  vi.unstubAllEnvs()
  INCREMENTAL_VARS.forEach((k, i) => {
    if (savedEnv[i] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[i]
  })
  while (cleanups.length > 0) cleanups.pop()!()
})

const tmp = (prefix: string): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const sh = (cwd: string, args: string[]): void => {
  new Git(cwd, { env: { ...IDENTITY } }).rawChecked(args)
}

/** A repository with one commit. */
function repo(): string {
  const dir = tmp('workstation-cleaner-art-')
  makeGitFixture({ dir, initialBranch: 'main' })
  sh(dir, ['commit', '--allow-empty', '-m', 'initial'])
  return dir
}

/** A linked worktree of `root`, beside it in its own temp directory. */
function linked(root: string): string {
  const path = join(tmp('workstation-cleaner-wt-'), 'wt')
  sh(root, ['worktree', 'add', '-q', path, '-b', 'linked'])
  return path
}

function put(path: string, hoursOld: number, body = 'x'.repeat(100)): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, body)
  utimesSync(path, ago(hoursOld), ago(hoursOld))
}

/** A cargo `target/` with a fingerprint `hoursOld`; `tag` false leaves out CACHEDIR.TAG. */
function target(checkout: string, hoursOld: number, tag = true): string {
  const dir = join(checkout, 'target')
  if (tag) put(join(dir, 'CACHEDIR.TAG'), hoursOld, 'Signature: 8a477f597d28d172789f06886806bc55')
  put(join(dir, 'debug', '.cargo-lock'), hoursOld, '')
  put(join(dir, 'debug', '.fingerprint', 'a', 'lib-a'), hoursOld)
  put(join(dir, 'debug', 'deps', 'liba.rlib'), hoursOld, 'y'.repeat(900))
  return dir
}

/** A `cargo` on PATH (or not) that answers `config get build.incremental`. */
function fakeCargo(opts: { present?: boolean; incremental?: boolean } = {}): ArtifactOptions {
  const ok = opts.present ?? true
  return {
    which: (program) => (ok ? `/bin/${program}` : undefined),
    runner: () =>
      asAsync({
        run: (argv: string[]) => {
          const out =
            argv[0] === 'config' ? `build.incremental = ${opts.incremental ?? true}\n` : ''
          return { exitCode: ok ? 0 : 127, stdout: ok ? out : '', stderr: '' }
        },
      } as unknown as CommandRunner),
  }
}

const probeOf = (holders: ProcessHolder[] | Error = []): ProcessProbe => ({
  alive: () => true,
  holders: () => {
    if (holders instanceof Error) throw holders
    return holders
  },
})

const options = (over: ArtifactOptions = {}): ArtifactOptions => ({
  now: () => NOW,
  ...fakeCargo(),
  probe: probeOf(),
  ...over,
})

const ctxOf = (root: string): Ctx => ({
  cwd: root,
  targets: [root],
  targetsGiven: true,
  allow: [],
  signal: new AbortController().signal,
})

/** What one plugin proposes over `root`, and what it refuses. */
async function sweep(
  make: (o: ArtifactOptions) => Plugin,
  root: string,
  over: ArtifactOptions = {},
) {
  const s = await survey([make(options(over))], ctxOf(root))
  return { ...s, refused: s.objections.filter((o) => o.level === 'refuse') }
}

const cargo = (root: string, over: ArtifactOptions = {}) => sweep(cargoPlugin, root, over)
const node = (root: string, over: ArtifactOptions = {}) => sweep(nodePlugin, root, over)

describe('cargo plugin', () => {
  test('a target/ idle for 48 hours is a candidate with its size; one idle for 1 hour is not', async () => {
    const root = repo()
    writeFileSync(join(root, 'Cargo.toml'), '[package]\n')
    target(root, 48)
    const found = (await cargo(root)).candidates
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      id: `artifact:${join(root, 'target')}`,
      kind: 'artifact',
      owner: 'cargo',
      evidence: { kind: 'cargo-target', checkout: root },
      // cargo builds it again.
      costDescription: 'rebuild',
    })
    expect(found[0]!.held).toBeUndefined()
    expect(found[0]!.bytes).toBeGreaterThanOrEqual(1000)

    rmSync(join(root, 'target'), { recursive: true })
    target(root, 1)
    expect((await cargo(root)).candidates).toEqual([])
  })

  test('a recent --target build keeps the whole target/ from being idle', async () => {
    const root = repo()
    target(root, 100)
    put(join(root, 'target', 'x86_64-unknown-linux-gnu', 'debug', '.fingerprint', 'a', 'f'), 1)
    expect((await cargo(root)).candidates).toEqual([])
  })

  test('a target/ with neither a CACHEDIR.TAG nor a Cargo.toml beside it is never a candidate', async () => {
    const root = repo()
    target(root, 100, false)
    expect((await cargo(root)).candidates).toEqual([])
  })

  test('the threshold is idleHours', async () => {
    const root = repo()
    target(root, 10)
    expect((await cargo(root)).candidates).toEqual([])
    expect((await cargo(root, { idleHours: 6 })).candidates).toHaveLength(1)
  })

  test('idleHours takes fractions: 0.5 is half an hour', async () => {
    const root = repo()
    target(root, 0.25)
    expect((await cargo(root, { idleHours: 0.5 })).candidates).toEqual([])
    target(root, 0.75)
    expect((await cargo(root, { idleHours: 0.5 })).candidates).toEqual([
      expect.objectContaining({ why: 'no build for 0.7 hours (threshold 0.5)' }),
    ])
  })

  test('idleHours 0 makes an artifact built just now a candidate', async () => {
    const root = repo()
    target(root, 0)
    expect((await cargo(root)).candidates).toEqual([])
    expect((await cargo(root, { idleHours: 0 })).candidates).toHaveLength(1)
  })

  test('a cargo process in the checkout refuses the candidate, and clean drops it as blocked', async () => {
    const root = repo()
    const dir = target(root, 48)
    const holders = [{ pid: 7, command: 'cargo' } as ProcessHolder]
    const plugin = cargoPlugin(options({ probe: probeOf(holders) }))
    const s = await survey([plugin], ctxOf(root))
    expect(s.objections).toEqual([
      expect.objectContaining({ level: 'refuse', code: 'live-process', by: 'cargo' }),
    ])
    expect(s.objections[0]!.reason).toMatch(/cargo \(pid 7\)/)
    const receipt = await clean(plan(s, { select: [s.candidates[0]!.id] }), [plugin], ctxOf(root))
    expect(receipt.steps).toEqual([])
    expect(receipt.dropped).toEqual([expect.objectContaining({ reason: 'blocked' })])
    expect(existsSync(dir)).toBe(true)
  })

  test('any process working in the checkout refuses it, and so does an unreadable process table', async () => {
    const root = repo()
    target(root, 48)
    expect(
      (
        await cargo(root, {
          probe: probeOf([{ pid: 9, command: './target/release/server' } as ProcessHolder]),
        })
      ).refused,
    ).toEqual([expect.objectContaining({ code: 'live-process' })])
    const unreadable = await cargo(root, { probe: probeOf(new Error('no ps')) })
    expect(unreadable.refused).toEqual([
      expect.objectContaining({ code: 'process-table-unreadable' }),
    ])
  })

  test('with incremental off, target/*/incremental is a candidate though target/ is not idle', async () => {
    const root = repo()
    target(root, 1)
    put(join(root, 'target', 'debug', 'incremental', 'c-1', 'work'), 1)
    const off = (await cargo(root, fakeCargo({ incremental: false }))).candidates
    expect(off.map((c) => c.evidence.kind)).toEqual(['cargo-incremental'])
    expect(off[0]!.id).toBe(`artifact:${join(root, 'target', 'debug', 'incremental')}`)
    expect(off[0]!.held).toBe(true)
    expect(off[0]!.costDescription).toBe('rebuild')
    expect((await cargo(root, fakeCargo({ incremental: true }))).candidates).toEqual([])
  })

  test('CARGO_BUILD_INCREMENTAL decides before cargo is asked', async () => {
    const root = repo()
    target(root, 1)
    put(join(root, 'target', 'debug', 'incremental', 'work'), 1)
    process.env.CARGO_BUILD_INCREMENTAL = 'false'
    expect((await cargo(root)).candidates).toHaveLength(1)
    process.env.CARGO_BUILD_INCREMENTAL = 'true'
    expect((await cargo(root, fakeCargo({ incremental: false }))).candidates).toEqual([])
  })

  test('CARGO_INCREMENTAL decides before CARGO_BUILD_INCREMENTAL', async () => {
    const root = repo()
    target(root, 1)
    put(join(root, 'target', 'debug', 'incremental', 'work'), 1)
    process.env.CARGO_INCREMENTAL = '0'
    process.env.CARGO_BUILD_INCREMENTAL = 'true'
    expect((await cargo(root)).candidates).toHaveLength(1)
  })

  test('an idle target/ is one candidate; its incremental directories go with it', async () => {
    const root = repo()
    target(root, 48)
    put(join(root, 'target', 'debug', 'incremental', 'work'), 48)
    expect((await cargo(root, fakeCargo({ incremental: false }))).candidates).toHaveLength(1)
  })

  test('a target/ that leads outside its checkout is refused before anything is measured', async () => {
    const root = repo()
    const outside = tmp('workstation-cleaner-out-')
    put(join(outside, 'CACHEDIR.TAG'), 100)
    put(join(outside, 'debug', '.fingerprint', 'a', 'f'), 100)
    symlinkSync(outside, join(root, 'target'))
    const found = await cargo(root)
    expect(found.candidates).toHaveLength(1)
    expect(found.candidates[0]!.bytes).toBeUndefined()
    // What the link leads to is not known, so it says no cost.
    expect(found.candidates[0]!.costDescription).toBeUndefined()
    // The core refuses it too: its real path is outside the target.
    expect(found.refused.map((o) => o.code)).toEqual(['outside-roots', 'outside-checkout'])
    const plugin = cargoPlugin(options())
    const s = await survey([plugin], ctxOf(root))
    const receipt = await clean(plan(s, { select: [s.candidates[0]!.id] }), [plugin], ctxOf(root))
    expect(receipt.steps).toEqual([])
    expect(existsSync(join(outside, 'CACHEDIR.TAG'))).toBe(true)
  })

  test('clean removes the directory, checks it is gone and records the bytes freed', async () => {
    const root = repo()
    const dir = target(root, 48)
    const plugin = cargoPlugin(options())
    const s = await survey([plugin], ctxOf(root))
    const bytes = s.candidates[0]!.bytes!
    const receipt = await clean(plan(s), [plugin], ctxOf(root))
    expect(receipt.status).toBe('complete')
    expect(receipt.steps[0]).toMatchObject({
      result: 'ok',
      delete: `removed ${dir}; freed ${bytes} bytes`,
    })
    expect(existsSync(dir)).toBe(false)
  })

  test('delete refuses a directory that became busy after the survey', async () => {
    const root = repo()
    const dir = target(root, 48)
    const quiet = cargoPlugin(options())
    const p = plan(await survey([quiet], ctxOf(root)))
    const busy = cargoPlugin(
      options({ probe: probeOf([{ pid: 3, command: 'rustc' } as ProcessHolder]) }),
    )
    const receipt = await clean(p, [busy], ctxOf(root))
    expect(receipt.dropped).toEqual([expect.objectContaining({ reason: 'blocked' })])
    expect(existsSync(dir)).toBe(true)
  })

  test('a candidate inside a worktree the run removes first is already gone, not a failure', async () => {
    const root = repo()
    const wt = linked(root)
    const dir = target(wt, 48)
    const plugin = cargoPlugin(options())
    const s = await survey([plugin], ctxOf(root))
    expect(s.candidates).toHaveLength(1)
    rmSync(wt, { recursive: true })
    const gone = cargoPlugin(options())
    const direct = await gone.delete!(s.candidates[0]!, ctxOf(root))
    expect(direct).toEqual({ text: `already gone: ${dir}`, outcome: 'already-gone' })
  })

  test('a worktree removed since the plan is dropped as gone', async () => {
    const root = repo()
    const wt = linked(root)
    target(wt, 48)
    const plugin = cargoPlugin(options())
    const s = await survey([plugin], ctxOf(root))
    const p = plan(s, { select: [s.candidates[0]!.id] })
    sh(root, ['worktree', 'remove', '--force', wt])
    const receipt = await clean(p, [plugin], ctxOf(root), { dryRun: true })
    expect(receipt.dropped).toEqual([expect.objectContaining({ reason: 'gone' })])
  })
})

describe('node plugin', () => {
  test('the primary checkout is never a candidate; an idle linked worktree is', async () => {
    const root = repo()
    writeFileSync(join(root, 'package.json'), '{}')
    put(join(root, 'node_modules', 'a', 'index.js'), 500)
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'src', 'a.ts'), 72)
    put(join(wt, 'node_modules', 'a', 'index.js'), 1, 'z'.repeat(2000))
    const found = (await node(root)).candidates
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      id: `artifact:${join(wt, 'node_modules')}`,
      owner: 'node',
      evidence: { kind: 'node-modules', checkout: wt },
      // An install fetches it again.
      costDescription: 're-download',
    })
    expect(found[0]!.bytes).toBeGreaterThanOrEqual(2000)
  })

  test('a recently changed worktree has no candidate', async () => {
    const root = repo()
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'src', 'a.ts'), 2)
    put(join(wt, 'node_modules', 'a', 'index.js'), 72)
    expect((await node(root)).candidates).toEqual([])
  })

  test('a process in the worktree refuses it; an idle shell does not', async () => {
    const root = repo()
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'node_modules', 'a', 'index.js'), 72)
    const shell = { pid: 4, command: 'zsh', hasChildren: false } as ProcessHolder
    expect((await node(root, { probe: probeOf([shell]) })).refused).toEqual([])
    const busy = await node(root, {
      probe: probeOf([{ pid: 5, command: 'node' } as ProcessHolder]),
    })
    expect(busy.refused[0]).toMatchObject({ code: 'live-process' })
    expect(busy.refused[0]!.reason).toMatch(/node \(pid 5\)/)
  })

  test('clean removes node_modules and records the bytes freed', async () => {
    const root = repo()
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'node_modules', 'a', 'index.js'), 72)
    const plugin = nodePlugin(options())
    const receipt = await clean(plan(await survey([plugin], ctxOf(root))), [plugin], ctxOf(root))
    expect(receipt.status).toBe('complete')
    expect(receipt.steps[0]!.delete).toMatch(/^removed .*node_modules; freed \d+ bytes$/)
    expect(existsSync(join(wt, 'node_modules'))).toBe(false)
    expect(existsSync(join(wt, 'package.json'))).toBe(true)
  })
})

describe('a node_modules and git', () => {
  function installed(): { root: string; wt: string; modules: string } {
    const root = repo()
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'node_modules', 'dep', 'index.js'), 72)
    return { root, wt, modules: join(wt, 'node_modules') }
  }

  test('one the repository tracks files in is refused, so an edit to them that is not committed stays', async () => {
    const { root, wt, modules } = installed()
    sh(wt, ['add', '-f', 'node_modules'])
    sh(wt, ['commit', '-q', '-m', 'dependencies'])
    put(join(modules, 'dep', 'index.js'), 72, 'my edit')
    const plugin = nodePlugin(options())
    const s = await survey([plugin], ctxOf(root))
    expect(s.objections).toEqual([
      expect.objectContaining({
        candidate: `artifact:${modules}`,
        level: 'refuse',
        code: 'tracked-files',
        reason: 'git tracks files in it, such as node_modules/dep/index.js',
        explain: expect.objectContaining({ title: NODE_LEGEND['tracked-files']!.title }),
      }),
    ])
    const receipt = await clean(plan(s, { pick: [s.candidates[0]!.id] }), [plugin], ctxOf(root))
    expect(receipt.steps).toEqual([])
    expect(readFileSync(join(modules, 'dep', 'index.js'), 'utf-8')).toBe('my edit')
  })

  test('one git cannot be asked about is refused', async () => {
    const { root } = installed()
    const git = gitFailing((argv) => argv.includes('ls-files'))
    expect((await node(root, { git })).refused).toEqual([
      expect.objectContaining({ code: 'git-unknown' }),
    ])
  })

  test('delete keeps one git has started to track since the survey', async () => {
    const { root, wt, modules } = installed()
    const plugin = nodePlugin(options())
    const s = await survey([plugin], ctxOf(root))
    expect(s.objections).toEqual([])
    sh(wt, ['add', '-f', 'node_modules'])
    await expect(plugin.delete!(s.candidates[0]!, ctxOf(root))).rejects.toThrow(
      /git tracks files in it/,
    )
    expect(existsSync(modules)).toBe(true)
  })
})

describe('run from a git hook, whose environment changes what git answers', () => {
  const gits = ['the default git', 'a git the caller gives']
  const variables = ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_LITERAL_PATHSPECS']
  test.each(gits.flatMap((which) => variables.map((name) => [name, which] as const)))(
    'files git tracks still refuse the folder, with %s set and %s',
    async (name, which) => {
      const root = repo()
      const dir = crate(root)
      const wt = linked(root)
      put(join(wt, 'package.json'), 72, '{}')
      const kept = join(wt, 'node_modules', 'dep', 'index.js')
      put(kept, 72)
      sh(root, ['add', '-f', 'target'])
      sh(wt, ['add', '-f', 'node_modules'])
      const git = which === 'the default git' ? undefined : spawnRunner('git')
      const plugins = [cargoPlugin(options({ git })), nodePlugin(options({ git }))]
      const other = repo()
      put(join(other, 'x'), 72)
      sh(other, ['add', 'x'])

      const values: Record<string, string> = {
        GIT_INDEX_FILE: join(other, '.git', 'index'),
        GIT_DIR: join(other, '.git'),
        GIT_LITERAL_PATHSPECS: '1',
      }
      vi.stubEnv(name, values[name]!)
      const s = await survey(plugins, ctxOf(root))
      const tracked = s.objections.filter((o) => o.code === 'tracked-files')
      expect(tracked.map((o) => [o.candidate, o.code])).toEqual([
        [`artifact:${dir}`, 'tracked-files'],
        [`artifact:${join(wt, 'node_modules')}`, 'tracked-files'],
      ])
      for (const plugin of plugins) {
        const row = s.candidates.find((c) => c.owner === plugin.name)!
        await expect(plugin.delete!(row, ctxOf(root))).rejects.toThrow(/git tracks files in it/)
      }
      expect([existsSync(dir), existsSync(kept)]).toEqual([true, true])
    },
  )
})

describe('what a deleted node_modules is linked to', () => {
  /** Everything below `root` but `without`: each folder, each link's text, and each file's mode, time and content. */
  const contents = (root: string, without: string): string[] =>
    readdirSync(root)
      .map((name) => join(root, name))
      .filter((path) => path !== without)
      .flatMap((path) => {
        const stat = lstatSync(path)
        if (stat.isSymbolicLink()) return [`${path} -> ${readlinkSync(path)}`]
        if (stat.isDirectory()) return [`${path}/ ${stat.mode}`, ...contents(path, without)]
        return [`${path} ${stat.mode} ${stat.mtimeMs} ${readFileSync(path, 'latin1')}`]
      })

  /** What `clean` with the node plugin alone does to `wt`. */
  const cleaned = async (wt: string) => {
    const plugin = nodePlugin(options())
    const s = await survey([plugin], ctxOf(wt))
    return { s, receipt: await clean(plan(s), [plugin], ctxOf(wt)) }
  }

  const link = (to: string, at: string): void => {
    mkdirSync(dirname(at), { recursive: true })
    symlinkSync(relative(dirname(at), to), at)
  }

  test('stays as it was: the pnpm store, workspace packages and another worktree', async () => {
    const all = tmp('workstation-cleaner-pnpm-')
    const app = repoAt(join(all, 'app'))
    const wt = join(all, 'wt')
    sh(app, ['worktree', 'add', '-q', wt, '-b', 'wt'])
    const store = join(all, 'store', 'files', 'ab')
    put(store, 72, 'dependency')
    // As pnpm lays a workspace out: files hard-linked from the store, packages symlinked.
    for (const dir of [app, wt]) {
      put(join(dir, 'package.json'), 72, '{}')
      put(join(dir, 'packages', 'a', 'index.js'), 72, 'source')
      const dep = join(dir, 'node_modules', '.pnpm', 'dep@1.0.0', 'node_modules', 'dep')
      mkdirSync(dep, { recursive: true })
      linkSync(store, join(dep, 'index.js'))
      link(dep, join(dir, 'node_modules', 'dep'))
      link(join(dir, 'packages', 'a'), join(dir, 'node_modules', 'a'))
      link(dep, join(dir, 'packages', 'a', 'node_modules', 'dep'))
    }
    const modules = join(wt, 'node_modules')
    const nested = join(wt, 'packages', 'a', 'node_modules', 'dep')
    // Another project that links into it. The plugin does not look for such links.
    const into = join(all, 'other', 'node_modules', 'dep')
    link(join(modules, 'dep'), into)
    expect(lstatSync(store).nlink).toBe(3)
    const before = contents(all, modules)

    const { s, receipt } = await cleaned(wt)
    expect(paths(s)).toEqual([modules])
    expect(s.objections).toEqual([])
    expect(receipt.status).toBe('complete')
    expect(existsSync(modules)).toBe(false)
    // Git's own files of the worktree are left out: asking git can refresh its index.
    const own = (lines: string[]) => lines.filter((line) => !line.includes('/.git/'))
    expect(own(contents(all, modules))).toEqual(own(before))
    expect(lstatSync(store).nlink).toBe(2)
    // The links to it are left, broken until the next install.
    for (const left of [nested, into]) {
      expect(lstatSync(left).isSymbolicLink()).toBe(true)
      expect(existsSync(left)).toBe(false)
    }
  })

  test('a node_modules that is a link out of the worktree is refused, and what it leads to stays', async () => {
    const root = repo()
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(root, 'node_modules', 'a', 'index.js'), 72)
    for (const to of [join(root, 'node_modules'), join(root, 'gone')]) {
      symlinkSync(to, join(wt, 'node_modules'))
      const { s, receipt } = await cleaned(wt)
      expect(s.objections.map((o) => [o.level, o.code])).toContainEqual([
        'refuse',
        'outside-checkout',
      ])
      expect(receipt.steps).toEqual([])
      expect(readlinkSync(join(wt, 'node_modules'))).toBe(to)
      rmSync(join(wt, 'node_modules'))
    }
    expect(existsSync(join(root, 'node_modules', 'a', 'index.js'))).toBe(true)
  })

  test('of a node_modules that is a link to a folder of the worktree, only the link goes', async () => {
    const root = repo()
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'src', 'work.js'), 72)
    symlinkSync('src', join(wt, 'node_modules'))
    const { receipt } = await cleaned(wt)
    expect(receipt.status).toBe('complete')
    expect(lstatSync(join(wt, 'node_modules'), { throwIfNoEntry: false })).toBeUndefined()
    expect(existsSync(join(wt, 'src', 'work.js'))).toBe(true)
  })
})

// Root reads a folder of mode 000.
describe.skipIf(process.getuid?.() === 0)('a folder whose idle time cannot be read', () => {
  /** Makes `dir` unreadable until the test ends. */
  const lock = (dir: string): void => {
    mkdirSync(dir, { recursive: true })
    chmodSync(dir, 0o000)
    cleanups.push(() => chmodSync(dir, 0o700))
  }

  test('a node worktree with a folder that cannot be read is listed, refused and not sized', async () => {
    const root = repo()
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'node_modules', 'a', 'index.js'), 72)
    lock(join(wt, 'src', 'locked'))
    const s = await node(root)
    const id = `artifact:${join(wt, 'node_modules')}`
    expect(s.candidates).toEqual([
      expect.objectContaining({ id, held: true, costDescription: 're-download' }),
    ])
    expect(s.candidates[0]!.bytes).toBeUndefined()
    expect(s.refused).toEqual([
      expect.objectContaining({
        candidate: id,
        code: FOLDER_UNREADABLE,
        reason: expect.stringMatching(new RegExp(`^${wt} cannot be read: .*EACCES`)),
      }),
    ])
    const receipt = await clean(plan(s, { pick: [id] }), [nodePlugin(options())], ctxOf(root))
    expect(receipt.steps).toEqual([])
    expect(existsSync(join(wt, 'node_modules', 'a', 'index.js'))).toBe(true)
  })

  test('a folder the search cannot read is warned of, among checkouts and inside one', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const app = repoAt(join(root, 'app'))
    lock(join(root, 'shut'))
    lock(join(app, 'closed'))
    expect((await cargo(root)).warnings).toEqual([
      `cargo: a checkout under the target ${root} may be missing: ${join(root, 'shut')} could not be read`,
      `cargo: ${join(app, 'closed')} could not be read, so Cargo.toml files and nested checkouts in ${app} may be missing`,
    ])
  })

  test('a cargo target/ whose fingerprints cannot be read is listed and refused', async () => {
    const root = repo()
    const dir = target(root, 48)
    lock(join(dir, 'debug', '.fingerprint', 'b'))
    const s = await cargo(root)
    expect(s.candidates.map((c) => c.id)).toEqual([`artifact:${dir}`])
    expect(s.candidates[0]!.costDescription).toBe('rebuild')
    expect(s.refused).toEqual([
      expect.objectContaining({ candidate: `artifact:${dir}`, code: FOLDER_UNREADABLE }),
    ])
  })
})

describe('a folder too slow to measure (D11)', () => {
  /** A budget clock a minute later at every read, so the walk runs out of its budget at once. */
  const slow = (): (() => number) => {
    let t = 0
    return () => (t += 60_000)
  }

  /** A linked worktree, idle for 72 hours, with a node_modules. */
  function idleWorktree(): { root: string; wt: string } {
    const root = repo()
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'node_modules', 'a', 'index.js'), 72)
    return { root, wt }
  }

  test('is proposed unmeasured, unsized and not held, with the core protesting it', async () => {
    const { root, wt } = idleWorktree()
    const s = await node(root, { clock: slow() })
    expect(s.candidates).toEqual([
      expect.objectContaining({ id: `artifact:${join(wt, 'node_modules')}`, unmeasured: true }),
    ])
    expect(s.candidates[0]!.bytes).toBeUndefined()
    expect(s.candidates[0]!.held).toBeUndefined()
    expect(s.objections).toEqual([
      expect.objectContaining({ by: 'workstation-cleaner', level: 'protest', code: 'unmeasured' }),
    ])
    expect(plan(s).candidates[0]!.unmeasured).toBe(true)
  })

  test('a cargo target/ whose fingerprints run out of time is unmeasured too', async () => {
    const root = repo()
    target(root, 48)
    const s = await cargo(root, { clock: slow() })
    expect(s.candidates).toEqual([
      expect.objectContaining({
        unmeasured: true,
        evidence: expect.objectContaining({ kind: 'cargo-target' }),
      }),
    ])
  })

  test('delete keeps one measured idle in the plan that cannot be measured now', async () => {
    const { root, wt } = idleWorktree()
    const s = await node(root)
    expect(s.candidates[0]!.unmeasured).toBeUndefined()
    const late = nodePlugin(options({ clock: slow() }))
    // Surveyed first, so its kit is bound as in a run.
    await survey([late], ctxOf(root))
    await expect(late.delete!(s.candidates[0]!, ctxOf(root))).rejects.toThrow(
      /could not be measured idle/,
    )
    expect(existsSync(join(wt, 'node_modules', 'a', 'index.js'))).toBe(true)
  })

  test('plan then re-check shows no changed, whether the second walk finishes or not', async () => {
    const { root, wt } = idleWorktree()
    const s = await survey([nodePlugin(options({ clock: slow() }))], ctxOf(root))
    // Allowed, so the plan runs it and the re-check compares its evidence.
    const allowed = plan(s, { allow: ['unmeasured'] })
    for (const clock of [slow(), () => 0]) {
      const { decision, survey: again } = await recheck(
        allowed,
        [nodePlugin(options({ clock }))],
        ctxOf(root),
      )
      expect(again.candidates[0]!.evidence).toEqual(allowed.candidates[0]!.evidence)
      expect(decision.run.map((c) => c.id)).toEqual([`artifact:${join(wt, 'node_modules')}`])
      expect(decision.dropped).toEqual([])
    }
    // Without --allow unmeasured, nothing runs; with it, the folder is removed.
    const without = await clean(plan(s), [nodePlugin(options())], ctxOf(root))
    expect(without.steps).toEqual([])
    const receipt = await clean(allowed, [nodePlugin(options())], ctxOf(root))
    expect(receipt.steps).toEqual([expect.objectContaining({ result: 'ok' })])
    expect(existsSync(join(wt, 'node_modules'))).toBe(false)
  })
})

/** A repository at `path`, its folders made, with one commit. */
function repoAt(path: string): string {
  mkdirSync(path, { recursive: true })
  makeGitFixture({ dir: path, initialBranch: 'main' })
  sh(path, ['commit', '--allow-empty', '-m', 'initial'])
  return path
}

/** A project in `dir`, with a `target/` cargo marked, `hoursOld`. */
function crate(dir: string, hoursOld = 48): string {
  put(join(dir, 'Cargo.toml'), hoursOld, '[package]\n')
  return target(dir, hoursOld)
}

const paths = (s: { candidates: readonly { path?: string | undefined }[] }): string[] =>
  s.candidates.map((c) => c.path!).sort()

/** Real git, except that a call `fails` holds of exits 128. */
const gitFailing = (fails: (argv: string[], cwd: string | undefined) => boolean): CommandRunner => {
  const real = spawnRunner('git')
  return {
    ...real,
    run: (argv: string[], o: Parameters<CommandRunner['run']>[1]) =>
      fails(argv, o?.cwd)
        ? { exitCode: 128, stdout: '', stderr: 'fatal: index file corrupt' }
        : real.run(argv, o),
  } as CommandRunner
}

/** A clock a minute later at every read, so every time budget is over at once. */
const spent = (): (() => number) => {
  let t = 0
  return () => (t += 60_000)
}

describe('a target that is a folder of checkouts', () => {
  test('every checkout under it is swept: by owner, nested in another, and linked in or outside it', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const app = repoAt(join(root, 'owner', 'app'))
    const nested = repoAt(join(app, 'app'))
    const hidden = join(nested, '.worktrees', 'topic')
    sh(nested, ['worktree', 'add', '-q', hidden, '-b', 'topic'])
    const elsewhere = linked(app)
    const other = repoAt(join(root, 'other', 'lib'))
    const all = [app, nested, hidden, elsewhere, other].map((dir) => crate(dir))
    const s = await cargo(root)
    expect(paths(s)).toEqual(all.sort())
    expect(s.refused).toEqual([])
    expect(s.warnings).toEqual([])
    // Each row names its own checkout, whose processes refuse it.
    expect(s.candidates.find((c) => c.path === join(nested, 'target'))!.evidence.checkout).toBe(
      nested,
    )
    // The nested clone alone gives its own worktrees too.
    expect(paths(await cargo(nested))).toEqual(
      [join(hidden, 'target'), join(nested, 'target')].sort(),
    )
  })

  test('clean removes what it found there, in a worktree outside the target too', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const app = repoAt(join(root, 'owner', 'app'))
    const dirs = [crate(app), crate(linked(app))]
    const plugin = cargoPlugin(options())
    const receipt = await clean(plan(await survey([plugin], ctxOf(root))), [plugin], ctxOf(root))
    expect(receipt.status).toBe('complete')
    expect(dirs.map((d) => existsSync(d))).toEqual([false, false])
  })

  test('one that leads to no checkout is warned of, once for every plugin', async () => {
    const root = tmp('workstation-cleaner-dev-')
    mkdirSync(join(root, 'notes'))
    const missing = join(root, 'gone')
    const s = await survey([cargoPlugin(options()), nodePlugin(options())], {
      ...ctxOf(root),
      targets: [root, missing],
    })
    expect(s.candidates).toEqual([])
    expect(s.warnings).toEqual([
      `cargo: no git checkout was found under the target ${root}`,
      `cargo: the target ${missing} is not a folder that can be read; nothing in it was swept`,
    ])
  })

  test('it is said with no cargo on PATH too, but not of the folder a run with no targets is in', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const plugins = () => [
      cargoPlugin(options(fakeCargo({ present: false }))),
      nodePlugin(options()),
    ]
    expect((await survey(plugins(), ctxOf(root))).warnings).toHaveLength(1)
    const here = { ...ctxOf(root), targetsGiven: false }
    expect(await survey(plugins(), here)).toMatchObject({ plugins: [], warnings: [] })
    const dir = crate(repoAt(join(root, 'app')))
    expect(paths(await survey(plugins(), here))).toEqual([dir])
  })

  test('a checkout below the depth limit is not found, and the warning names where the search stopped', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const near = crate(repoAt(join(root, 'a', 'b', 'near')))
    const far = crate(repoAt(join(root, 'a', 'b', 'c', 'far')))
    const s = await cargo(root)
    expect(paths(s)).toEqual([near])
    expect(s.warnings).toEqual([
      expect.stringMatching(
        new RegExp(
          `^cargo: a checkout under the target ${root} may be missing: .*${join(root, 'a', 'b', 'c')}, more than 3 levels down`,
        ),
      ),
    ])
    expect(paths(await cargo(join(root, 'a', 'b', 'c')))).toEqual([far])
  })

  test('a search that runs out of time says so', async () => {
    const root = tmp('workstation-cleaner-dev-')
    crate(repoAt(join(root, 'app')))
    expect((await cargo(root, { clock: spent() })).warnings).toEqual([
      `cargo: no git checkout was found under the target ${root}; the search ran out of time`,
    ])
    const app = join(root, 'app')
    const s = await cargo(app, { clock: spent() })
    expect(paths(s)).toEqual([join(app, 'target')])
    expect(s.warnings).toEqual([
      expect.stringMatching(new RegExp(`^cargo: the search of ${app} .* ran out of time`)),
    ])
  })

  test('a repository git does not answer for is warned of and does not stop the others', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const [stuck, fine] = [repoAt(join(root, 'a')), repoAt(join(root, 'b'))]
    const dirs = [crate(stuck), crate(fine)]
    const real = spawnRunner('git')
    const limits: Array<number | undefined> = []
    const git = {
      ...real,
      run: (argv: string[], o: Parameters<CommandRunner['run']>[1]) => {
        // typed-git asks the version once, with its own limit.
        if (argv[0] !== '--version') limits.push(o?.timeoutMs)
        return o?.cwd === stuck
          ? { exitCode: 124, stdout: '', stderr: 'timed out' }
          : real.run(argv, o)
      },
    } as CommandRunner
    const s = await cargo(root, { git })
    // Its own target/ is listed but refused, since git cannot say what is in it.
    expect(paths(s)).toEqual(dirs)
    expect(s.refused).toEqual([
      expect.objectContaining({ candidate: `artifact:${dirs[0]}`, code: 'git-unknown' }),
    ])
    expect(s.warnings).toEqual([
      expect.stringMatching(new RegExp(`^cargo: the worktrees of ${stuck} could not be listed`)),
    ])
    // Every question has a time limit of its own.
    expect(new Set(limits)).toEqual(new Set([10_000]))
  })

  test('a search stopped by one plugin’s time limit does not stop the next plugin', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const wts = ['a', 'b', 'c'].map((name) => {
      const wt = join(root, `${name}-idle`)
      sh(repoAt(join(root, name)), ['worktree', 'add', '-q', wt, '-b', 'idle'])
      put(join(wt, 'package.json'), 72, '{}')
      put(join(wt, 'node_modules', 'a', 'index.js'), 72)
      return join(wt, 'node_modules')
    })
    const first = cargoPlugin(options())
    first.limits = { ...first.limits, discover: 1 }
    const s = await survey([first, nodePlugin(options())], ctxOf(root))
    expect(s.warnings).toEqual([expect.stringMatching(/^cargo: discover failed: timed out/)])
    expect(paths(s)).toEqual(wts)
  })

  test('each survey searches again, so a checkout made since is found', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const first = crate(repoAt(join(root, 'a')))
    const plugin = cargoPlugin(options())
    const ctx = ctxOf(root)
    expect(paths(await survey([plugin], ctx))).toEqual([first])
    const second = crate(repoAt(join(root, 'b')))
    expect(paths(await survey([plugin], ctx))).toEqual([first, second])
  })

  test('ignored checkouts are left out, and agent folders and live processes still refuse', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const [kept, agents, busy] = ['kept', 'agents', 'busy'].map((n) => repoAt(join(root, n)))
    for (const dir of [kept!, agents!, busy!]) crate(dir)
    const probe: ProcessProbe = {
      alive: () => true,
      holders: (path) => (path === busy ? [{ pid: 7, command: 'cargo' } as ProcessHolder] : []),
    }
    const s = await survey([cargoPlugin(options({ probe }))], {
      ...ctxOf(root),
      ignore: [kept!],
      agentFolders: [agents!],
    })
    expect(paths(s)).toEqual([join(agents!, 'target'), join(busy!, 'target')])
    expect(s.objections.map((o) => [o.candidate, o.level, o.code])).toEqual([
      [`artifact:${join(agents!, 'target')}`, 'refuse', 'agent-worktree'],
      [`artifact:${join(busy!, 'target')}`, 'refuse', 'live-process'],
    ])
  })

  test('node still proposes only idle linked worktrees, never a primary checkout or a submodule', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const app = repoAt(join(root, 'owner', 'app'))
    const nested = repoAt(join(app, 'clone'))
    const lib = repoAt(join(tmp('workstation-cleaner-lib-'), 'lib'))
    sh(app, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'sub'])
    const [idle, recent] = [join(root, 'idle'), join(root, 'recent')]
    sh(app, ['worktree', 'add', '-q', idle, '-b', 'idle'])
    sh(app, ['worktree', 'add', '-q', recent, '-b', 'recent'])
    for (const dir of [app, nested, join(app, 'sub'), idle, recent]) {
      put(join(dir, 'package.json'), 72, '{}')
      put(join(dir, 'node_modules', 'a', 'index.js'), 72)
    }
    put(join(recent, 'src.ts'), 1)
    const s = await node(root)
    expect(paths(s)).toEqual([join(idle, 'node_modules')])
    // Cargo builds a submodule's target/ again like any other.
    const sub = crate(join(app, 'sub'))
    expect(paths(await cargo(root))).toEqual([sub])
  })
})

describe('a target/ below the top of a checkout', () => {
  test('beside any Cargo.toml it is a candidate, and clean removes it alone', async () => {
    const root = repo()
    const dir = crate(join(root, 'packages', 'rust'))
    const recent = crate(join(root, 'tools', 'gen'), 1)
    const plugin = cargoPlugin(options())
    const s = await survey([plugin], ctxOf(root))
    expect(s.candidates).toEqual([
      expect.objectContaining({
        path: dir,
        evidence: expect.objectContaining({ kind: 'cargo-target', checkout: root }),
      }),
    ])
    const receipt = await clean(plan(s), [plugin], ctxOf(root))
    expect(receipt.status).toBe('complete')
    expect([dir, recent, join(root, 'packages', 'rust', 'Cargo.toml')].map(existsSync)).toEqual([
      false,
      true,
      true,
    ])
  })

  test('none is looked for in node_modules, .git, a dot folder or another target/, nor without a Cargo.toml', async () => {
    const root = repo()
    for (const dir of ['node_modules/a', '.git/a', '.cache/a', 'target/package/a']) {
      crate(join(root, dir))
    }
    target(join(root, 'data'), 48)
    expect((await cargo(root)).candidates).toEqual([])
  })

  test('one that leads outside the checkout is refused; one that leads to another in it is that one', async () => {
    const root = repo()
    const outside = target(tmp('workstation-cleaner-out-'), 48)
    const real = crate(join(root, 'a'))
    for (const [name, to] of [
      ['b', outside],
      ['c', real],
    ] as const) {
      put(join(root, name, 'Cargo.toml'), 48)
      symlinkSync(to, join(root, name, 'target'))
    }
    const s = await cargo(root)
    expect(paths(s)).toEqual([real, join(root, 'b', 'target')])
    expect(s.refused.map((o) => [o.candidate, o.code])).toEqual([
      [`artifact:${join(root, 'b', 'target')}`, 'outside-roots'],
      [`artifact:${join(root, 'b', 'target')}`, 'outside-checkout'],
    ])
    expect(s.warnings).toEqual([])
  })

  test('a target inside a repository gives what is inside the target', async () => {
    const root = repo()
    const inside = crate(join(root, 'packages', 'rust'))
    crate(join(root, 'tools'))
    expect(paths(await cargo(join(root, 'packages')))).toEqual([inside])
  })

  test('its Cargo.toml detects cargo without cargo on PATH', async () => {
    const root = repo()
    const dir = crate(join(root, 'packages', 'rust'))
    expect(paths(await cargo(root, fakeCargo({ present: false })))).toEqual([dir])
  })

  test('delete keeps one whose Cargo.toml went since the survey', async () => {
    const root = repo()
    const dir = crate(join(root, 'packages', 'rust'))
    const plugin = cargoPlugin(options())
    const s = await survey([plugin], ctxOf(root))
    rmSync(join(root, 'packages', 'rust', 'Cargo.toml'))
    await expect(plugin.delete!(s.candidates[0]!, ctxOf(root))).rejects.toThrow(
      /no longer a candidate/,
    )
    expect(existsSync(dir)).toBe(true)
  })

  test('its incremental/ asks cargo in the project, with no toolchain installed for it', async () => {
    const root = repo()
    const project = join(root, 'packages', 'rust')
    const dir = crate(project, 1)
    put(join(dir, 'debug', 'incremental', 'work'), 1)
    const asked: unknown[] = []
    const s = await cargo(root, {
      runner: () =>
        asAsync({
          run: (_argv: string[], o: { cwd?: string; env?: Record<string, string> }) => {
            asked.push([o.cwd, o.env?.RUSTUP_AUTO_INSTALL])
            return { exitCode: 0, stdout: 'build.incremental = false\n', stderr: '' }
          },
        } as unknown as CommandRunner),
    })
    expect(paths(s)).toEqual([join(dir, 'debug', 'incremental')])
    expect(asked).toEqual([[project, '0']])
  })
})

describe('a target/ cargo did not mark', () => {
  /** A project git ignores the `target/` of, which cargo filled but did not mark. */
  function unmarked(hoursOld = 72): { root: string; dir: string } {
    const root = repo()
    put(join(root, 'Cargo.toml'), hoursOld, '[package]\n')
    writeFileSync(join(root, '.gitignore'), '/target\n')
    const dir = target(root, hoursOld, false)
    put(join(dir, '.rustc_info.json'), hoursOld, '{}')
    // A build for a named platform, whose folder cargo makes and so marks, and an empty tmp/.
    put(join(dir, 'x86_64-unknown-linux-gnu', 'CACHEDIR.TAG'), hoursOld)
    put(join(dir, 'x86_64-unknown-linux-gnu', 'release', '.cargo-lock'), hoursOld, '')
    put(join(dir, 'x86_64-unknown-linux-gnu', 'release', '.fingerprint', 'a', 'lib-a'), hoursOld)
    mkdirSync(join(dir, 'tmp'))
    return { root, dir }
  }

  test('is a candidate when cargo filled it, git ignores it and it holds nothing else', async () => {
    const { root, dir } = unmarked()
    const plugin = cargoPlugin(options())
    const s = await survey([plugin], ctxOf(root))
    expect(s.candidates).toEqual([
      expect.objectContaining({
        path: dir,
        costDescription: 'rebuild',
        why: 'nothing in it changed for 72 hours (threshold 24); it has no CACHEDIR.TAG, but cargo built into it',
      }),
    ])
    expect(s.candidates[0]!.held).toBeUndefined()
    expect(s.objections).toEqual([])
    const receipt = await clean(plan(s), [plugin], ctxOf(root))
    expect(receipt.status).toBe('complete')
    expect(existsSync(dir)).toBe(false)
  })

  test.each<[string, (at: { root: string; dir: string }) => void, RegExp]>([
    [
      'no .rustc_info.json',
      ({ dir }) => rmSync(join(dir, '.rustc_info.json')),
      /it has no \.rustc_info\.json/,
    ],
    [
      'no fingerprints',
      ({ dir }) => {
        rmSync(join(dir, 'debug', '.fingerprint'), { recursive: true })
        rmSync(join(dir, 'x86_64-unknown-linux-gnu'), { recursive: true })
      },
      /no profile in it has cargo’s fingerprints/,
    ],
    [
      'something cargo does not write',
      ({ dir }) => put(join(dir, 'notes', 'a.md'), 72),
      /it holds notes, which may not be cargo's/,
    ],
    // Names cargo uses too, so the name alone proves nothing.
    ...['release', 'doc', 'package', 'tmp'].map(
      (name): [string, (at: { root: string; dir: string }) => void, RegExp] => [
        `a file in ${name}/`,
        ({ dir }) => put(join(dir, name, 'mine.txt'), 72),
        new RegExp(`it holds ${name}, which may not be cargo's`),
      ],
    ),
    [
      'a file named .fingerprint in a folder of someone else',
      ({ dir }) => {
        put(join(dir, 'mine', '.fingerprint'), 72)
        put(join(dir, 'mine', 'data.sqlite'), 72)
      },
      /it holds mine, which may not be cargo's/,
    ],
    // A copy of cargo's fingerprints does not make someone's own folder cargo's.
    ...[
      ['release', join('v1', '.fingerprint', 'x')],
      ['mine', join('build', 'a', 'b', 'fingerprint', 'x')],
      ['backup', join('2024', 'build', 'a', 'b', 'fingerprint', 'x')],
    ].map(([name, copy]): [string, (at: { root: string; dir: string }) => void, RegExp] => [
      `fingerprints in ${name}/, which cargo did not lock or mark`,
      ({ dir }) => {
        put(join(dir, name!, copy!), 72)
        put(join(dir, name!, 'thesis.tex'), 72)
      },
      new RegExp(`it holds ${name}, which may not be cargo's`),
    ]),
    [
      'a profile with cargo’s lock in a folder cargo did not mark as a platform’s',
      ({ dir }) => {
        put(join(dir, 'release', 'v1', '.cargo-lock'), 72, '')
        put(join(dir, 'release', 'v1', '.fingerprint', 'x'), 72)
      },
      /it holds release, which may not be cargo's/,
    ],
    [
      'a file beside a platform’s profiles',
      ({ dir }) => put(join(dir, 'x86_64-unknown-linux-gnu', 'mine.txt'), 72),
      /it holds x86_64-unknown-linux-gnu\/mine\.txt, which may not be cargo's/,
    ],
    [
      'no ignore rule',
      ({ root }) => rmSync(join(root, '.gitignore')),
      /git does not ignore all of it/,
    ],
  ])('with %s it is held for review, and runs when picked and allowed', async (_, change, why) => {
    const at = unmarked()
    change(at)
    const plugin = cargoPlugin(options())
    const s = await survey([plugin], ctxOf(at.root))
    const [row] = s.candidates
    // A build may not bring back what caused the doubt.
    expect(row).toMatchObject({ path: at.dir, held: true, costDescription: 'lost' })
    expect(row!.heldBecause).toMatchObject({
      title: CARGO_LEGEND['held:unmarked']!.title,
      why: expect.stringMatching(why),
    })
    expect(row!.heldBecause!.todo).toContainEqual(
      expect.objectContaining({ flag: `--pick ${row!.id} --allow discard-user-data` }),
    )
    for (const pick of [[], [row!.id]]) {
      expect((await clean(plan(s, { pick }), [plugin], ctxOf(at.root))).steps).toEqual([])
      expect(existsSync(at.dir)).toBe(true)
    }
    const allow = ['discard-user-data']
    const allowed = { ...ctxOf(at.root), allow }
    const picked = await clean(plan(s, { pick: [row!.id], allow }), [plugin], allowed)
    expect(picked.status).toBe('complete')
    expect(existsSync(at.dir)).toBe(false)
  })

  test('is one built only for another platform too, whose debug/ holds only locks and empty folders', async () => {
    const { root, dir } = unmarked()
    const debug = join(dir, 'debug')
    rmSync(debug, { recursive: true })
    for (const lock of ['.cargo-lock', '.cargo-build-lock', '.cargo-artifact-lock']) {
      put(join(debug, lock), 72, '')
    }
    for (const name of ['.fingerprint', 'build', 'deps', 'examples', 'incremental']) {
      mkdirSync(join(debug, name))
    }
    const [row] = (await cargo(root)).candidates
    expect(row).toMatchObject({ path: dir, costDescription: 'rebuild' })
    expect(row!.held).toBeUndefined()
    put(join(debug, 'deps', 'mine.txt'), 72)
    expect((await cargo(root)).candidates[0]).toMatchObject({ held: true, costDescription: 'lost' })
  })

  test('files git tracks as Target/ are in it too, on a disk that ignores case', async () => {
    const { root } = unmarked()
    const empty = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'
    sh(root, ['update-index', '--add', '--cacheinfo', `100644,${empty},Target/notes.md`])
    expect((await cargo(root)).refused).toEqual([
      expect.objectContaining({ code: 'tracked-files' }),
    ])
  })

  test('with files git tracks in it, it is refused even when picked', async () => {
    const { root, dir } = unmarked()
    sh(root, ['add', '-f', 'target/debug/deps/liba.rlib'])
    const plugin = cargoPlugin(options())
    const s = await survey([plugin], ctxOf(root))
    expect(s.objections).toEqual([
      expect.objectContaining({
        level: 'refuse',
        code: 'tracked-files',
        reason: 'git tracks files in it, such as target/debug/deps/liba.rlib',
        explain: expect.objectContaining({ title: CARGO_LEGEND['tracked-files']!.title }),
      }),
    ])
    const receipt = await clean(plan(s, { pick: [s.candidates[0]!.id] }), [plugin], ctxOf(root))
    expect(receipt.steps).toEqual([])
    expect(existsSync(dir)).toBe(true)
  })

  test('with a git that does not answer it is refused', async () => {
    const { root } = unmarked()
    const git = gitFailing((argv) => argv.includes('ls-files'))
    expect((await cargo(root, { git })).refused).toEqual([
      expect.objectContaining({ code: 'git-unknown' }),
    ])
  })

  test('is no candidate when it is only named target, or has no Cargo.toml beside it', async () => {
    const root = repo()
    put(join(root, 'Cargo.toml'), 72)
    writeFileSync(join(root, '.gitignore'), 'target\n')
    put(join(root, 'target', 'debug', 'report.csv'), 72)
    put(join(root, 'target', 'package', 'a.zip'), 72)
    expect((await cargo(root)).candidates).toEqual([])
    const { root: other } = unmarked()
    rmSync(join(other, 'Cargo.toml'))
    expect((await cargo(other)).candidates).toEqual([])
  })

  test('is dated by everything in it, not by its fingerprints alone', async () => {
    const { root, dir } = unmarked()
    put(join(dir, 'package', 'b-0.1.0.crate'), 2)
    expect((await cargo(root)).candidates).toEqual([])
    expect((await cargo(root, { idleHours: 1 })).candidates).toHaveLength(1)
  })

  test('out of time it is unmeasured, and a process in the checkout refuses it', async () => {
    const { root } = unmarked()
    const slow = await cargo(root, { clock: spent() })
    expect(slow.candidates).toEqual([expect.objectContaining({ unmeasured: true })])
    const busy = await cargo(root, {
      probe: probeOf([{ pid: 3, command: 'rustc' } as ProcessHolder]),
    })
    expect(busy.refused).toEqual([expect.objectContaining({ code: 'live-process' })])
  })

  test('delete keeps one git has started to track, or that has gained a stranger, since the survey', async () => {
    const { root, dir } = unmarked()
    const plugin = cargoPlugin(options())
    const [row] = (await survey([plugin], ctxOf(root))).candidates
    put(join(dir, 'notes', 'a.md'), 72)
    await expect(plugin.delete!(row!, ctxOf(root))).rejects.toThrow()
    rmSync(join(dir, 'notes'), { recursive: true })
    sh(root, ['add', '-f', 'target/debug'])
    await expect(plugin.delete!(row!, ctxOf(root))).rejects.toThrow(/git tracks files in it/)
    expect(existsSync(dir)).toBe(true)
  })
})

describe('the fingerprints of cargo 1.100 and later', () => {
  const unit = join('debug', 'build', 'a', '0123456789abcdef')

  test('a target/ with only those is dated by them, marked or not', async () => {
    const root = repo()
    put(join(root, 'Cargo.toml'), 72, '[package]\n')
    writeFileSync(join(root, '.gitignore'), '/target\n')
    const dir = join(root, 'target')
    put(join(dir, 'CACHEDIR.TAG'), 72)
    put(join(dir, '.rustc_info.json'), 72, '{}')
    put(join(dir, 'debug', '.cargo-lock'), 72, '')
    put(join(dir, unit, 'fingerprint', 'lib-a'), 72)
    put(join(dir, unit, 'out', 'liba.rlib'), 72)
    expect((await cargo(root)).candidates).toEqual([
      expect.objectContaining({ path: dir, why: 'no build for 72 hours (threshold 24)' }),
    ])
    rmSync(join(dir, 'CACHEDIR.TAG'))
    const [row] = (await cargo(root)).candidates
    expect(row).toMatchObject({ path: dir, costDescription: 'rebuild' })
    expect(row!.held).toBeUndefined()
  })

  test('one in use is not idle, however old the fingerprints an older cargo left', async () => {
    const root = repo()
    const dir = crate(root, 120)
    expect(paths(await cargo(root))).toEqual([dir])
    put(join(dir, unit, 'fingerprint', 'lib-a'), 1)
    expect((await cargo(root)).candidates).toEqual([])
  })
})

describe('a build whose fingerprints are elsewhere (build.build-dir)', () => {
  test.each([
    join('debug', 'liba.rlib'),
    join('debug', 'examples', 'demo'),
    join('release', 'liba.rlib'),
    join('x86_64-unknown-linux-gnu', 'release', 'app'),
  ])('its result %s keeps the target/ from being idle', async (result) => {
    const root = repo()
    const dir = crate(root, 120)
    put(join(dir, 'x86_64-unknown-linux-gnu', 'CACHEDIR.TAG'), 120)
    expect(paths(await cargo(root))).toEqual([dir])
    put(join(dir, result), 1)
    expect((await cargo(root)).candidates).toEqual([])
  })
})

describe('a target/ cargo marked, and git', () => {
  test('one with files git tracks in it, such as a fixture, is refused', async () => {
    const root = repo()
    const dir = crate(join(root, 'tests', 'fixtures', 'proj'))
    const other = crate(root)
    sh(root, ['add', '-f', 'tests/fixtures/proj/target/debug/deps/liba.rlib'])
    const s = await cargo(root)
    expect(paths(s)).toEqual([dir, other].sort())
    expect(s.refused).toEqual([
      expect.objectContaining({ candidate: `artifact:${dir}`, code: 'tracked-files' }),
    ])
  })

  test.each(['worktree', 'ls-files'])(
    'delete removes nothing when git %s fails after the survey',
    async (command) => {
      const root = repo()
      const dir = crate(root)
      const wt = linked(root)
      put(join(wt, 'package.json'), 72, '{}')
      put(join(wt, 'node_modules', 'a', 'index.js'), 72)
      let broken = false
      const git = gitFailing((argv) => broken && argv.includes(command))
      const made = [cargoPlugin(options({ git })), nodePlugin(options({ git }))]
      const s = await survey(made, ctxOf(root))
      expect(paths(s)).toEqual([dir, join(wt, 'node_modules')].sort())
      expect(s.objections).toEqual([])
      broken = true
      for (const plugin of made) {
        const row = s.candidates.find((c) => c.owner === plugin.name)!
        await expect(plugin.delete!(row, ctxOf(root))).rejects.toThrow(/git could not/)
        expect(existsSync(row.path!)).toBe(true)
      }
    },
  )
})

describe('the contract suite', () => {
  test('cargo keeps the contract for a nested project under a folder of checkouts', async () => {
    const root = tmp('workstation-cleaner-dev-')
    const dir = crate(join(repoAt(join(root, 'owner', 'app')), 'packages', 'rust'))
    expect(await contractSuite(cargoPlugin(options()), ctxOf(root))).toEqual([])
    expect(existsSync(dir)).toBe(true)
  })

  test('cargo keeps the contract, with cargo itself faked', async () => {
    const root = repo()
    writeFileSync(join(root, 'Cargo.toml'), '[package]\n')
    target(root, 48)
    const cargoBin = fakeRunner({
      cargo: { 'config get build.incremental': { stdout: 'build.incremental = true\n' } },
    })
    const plugin = cargoPlugin({ now: () => NOW, probe: probeOf(), ...cargoBin })
    expect(await contractSuite(plugin, ctxOf(root))).toEqual([])
    expect(existsSync(join(root, 'target'))).toBe(true)
  })

  test('node keeps the contract', async () => {
    const root = repo()
    writeFileSync(join(root, 'package.json'), '{}')
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'node_modules', 'a', 'index.js'), 1)
    expect(await contractSuite(nodePlugin(options()), ctxOf(root))).toEqual([])
    expect(existsSync(join(wt, 'node_modules'))).toBe(true)
  })
})

describe('what one hook call costs', () => {
  test('a target/ with many profiles is dated within one budget, not one each', async () => {
    const root = repo()
    target(root, 48)
    for (const triple of ['a', 'b', 'c']) {
      put(join(root, 'target', `${triple}-linux`, 'debug', '.fingerprint', 'a', 'f'), 48)
    }
    // A second at every read of the budget clock: within the budget for any one profile.
    let t = 0
    const s = await cargo(root, { clock: () => (t += 1_000), budgetMs: 4_500 })
    expect(s.candidates).toEqual([expect.objectContaining({ unmeasured: true })])
  })

  test('discover stops between two checkouts once its limit has passed', async () => {
    const root = repo()
    const trees = [linked(root)]
    for (const name of ['two', 'three']) {
      const path = join(tmp('workstation-cleaner-wt-'), 'wt')
      sh(root, ['worktree', 'add', '-q', path, '-b', name])
      trees.push(path)
    }
    for (const wt of trees) {
      put(join(wt, 'package.json'), 72, '{}')
      put(join(wt, 'node_modules', 'a', 'index.js'), 72)
    }
    const walked: string[] = []
    const kit = pluginKit('node', options())
    kit.idle = (path) => {
      walked.push(String(path))
      const end = performance.now() + 400
      while (performance.now() < end);
      return { unmeasured: true }
    }
    const plugin = { ...nodePlugin(options(), kit), limits: { discover: 300 } }
    const s = await survey([plugin], ctxOf(root))
    expect(s.candidates).toEqual([])
    expect(s.warnings).toEqual(['node: discover failed: timed out after 300 ms'])
    // Nothing goes on after the survey has moved on.
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(walked.length).toBeLessThanOrEqual(1)
  })

  test('delete reads whether it may go again, and sizes the folder once, for the receipt', async () => {
    const root = repo()
    const wt = linked(root)
    put(join(wt, 'package.json'), 72, '{}')
    put(join(wt, 'node_modules', 'a', 'index.js'), 72)
    const sized: string[] = []
    const kit = pluginKit('node', options())
    const size = kit.size
    kit.size = (path) => (sized.push(path), size(path))
    const plugin = nodePlugin(options(), kit)
    const s = await survey([plugin], ctxOf(root))
    expect(sized).toEqual([join(wt, 'node_modules')])
    // Removed, with the bytes freed measured just before.
    expect(await plugin.delete!(s.candidates[0]!, ctxOf(root))).toEqual({
      text: expect.stringMatching(/; freed \d+ bytes$/),
      outcome: 'removed',
      freed: expect.any(Number),
    })
    expect(sized).toHaveLength(1)
  })
})

describe('checkAgain', () => {
  const at = (over: Partial<PathCandidate> = {}): PathCandidate => ({
    id: 'a:/x',
    kind: 'a',
    path: '/x',
    owner: 'me',
    why: 'idle',
    evidence: {},
    ...over,
  })
  const row = (over: Partial<PathCandidate> = {}, code?: string): Row => ({
    candidate: at(over),
    blockers: code === undefined ? [] : [{ code, reason: `${code}!` }],
  })

  test('refuses what is gone, blocked, unmeasured now or no longer idle', () => {
    expect(() => checkAgain(at(), undefined)).toThrow('/x is no longer a candidate')
    expect(() => checkAgain(at(), row({}, 'busy'))).toThrow('/x is refused: busy!')
    expect(() => checkAgain(at(), row({ unmeasured: true }))).toThrow(/could not be measured idle/)
    expect(() => checkAgain(at(), row({ held: true }))).toThrow('/x is no longer idle')
    expect(() => checkAgain(at({ held: true }), row({ unmeasured: true }))).toThrow(/measured idle/)
    expect(() => checkAgain(at({ unmeasured: true }), row({ held: true }))).toThrow(/longer idle/)
  })

  test('passes one as it was: idle, or held or unmeasured in the plan too', () => {
    checkAgain(at(), row())
    checkAgain(at({ held: true }), row({ held: true }))
    checkAgain(at({ held: true }), row())
    checkAgain(at({ unmeasured: true }), row({ unmeasured: true }))
    checkAgain(at({ unmeasured: true }), row())
  })
})

describe('the kit is all they use', () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
  const imports = (file: string): string[] =>
    [...readFileSync(join(src, file), 'utf8').matchAll(/^(?:import|\}) .*from '([^']+)'$/gm)].map(
      (m) => m[1]!,
    )

  test('cargo, node and what they share import nothing private of workstation-cleaner', () => {
    expect(imports('cargo.ts')).toEqual(expect.arrayContaining(['./artifacts.ts', './kit.ts']))
    for (const file of ['cargo.ts', 'node.ts', 'artifacts.ts', 'checkouts.ts']) {
      const own = imports(file).filter((i) => i.startsWith('.'))
      // `./explain.ts` is public: `./plugin.ts` exports what they use of it.
      const shared = [
        './kit.ts',
        './types.ts',
        './artifacts.ts',
        './checkouts.ts',
        './helpers.ts',
        './explain.ts',
      ]
      expect(own.filter((i) => !shared.includes(i))).toEqual([])
    }
    for (const file of ['cargo.ts', 'node.ts']) {
      expect(imports(file).filter((i) => i.startsWith('@osdlc/'))).toEqual([])
    }
  })

  test('what they take from the kit, a code plugin can import from the package', () => {
    for (const file of ['cargo.ts', 'node.ts', 'artifacts.ts', 'checkouts.ts']) {
      const text = readFileSync(join(src, file), 'utf8')
      const names = /^import \{([^}]*)\} from '\.\/kit\.ts'$/m
        .exec(text)![1]!
        .split(',')
        .map((n) => n.trim())
        .filter((n) => n !== '' && !n.startsWith('type '))
      expect(names).not.toEqual([])
      // `attachKit` is the core's: `definePlugin` calls it for a code plugin.
      for (const name of names.filter((n) => n !== 'attachKit')) expect(entry).toHaveProperty(name)
    }
  })
})

describe('detection', () => {
  test('with neither cargo nor a node or Rust checkout, both plugins drop out of the survey', async () => {
    const root = repo()
    const s = await survey(
      [cargoPlugin(options(fakeCargo({ present: false }))), nodePlugin(options())],
      ctxOf(root),
    )
    expect(s.plugins).toEqual([])
    expect(s.candidates).toEqual([])
  })

  test('a Cargo.toml detects cargo without cargo on PATH', async () => {
    const root = repo()
    writeFileSync(join(root, 'Cargo.toml'), '[package]\n')
    const s = await survey([cargoPlugin(options(fakeCargo({ present: false })))], ctxOf(root))
    expect(s.plugins.map((p) => p.name)).toEqual(['cargo'])
  })
})

describe('explanations', () => {
  test('each legend covers every code and hold the plugin raises, and the plugin carries it', () => {
    const keys = [
      'live-process',
      'process-table-unreadable',
      FOLDER_UNREADABLE,
      'tracked-files',
      'git-unknown',
      'outside-checkout',
      'held:not-idle',
      'held:unreadable',
      'held:outside-checkout',
    ]
    for (const legend of [CARGO_LEGEND, NODE_LEGEND]) {
      for (const key of keys) expect(legend[key]?.title, key).toBeTruthy()
    }
    expect(CARGO_LEGEND['held:not-idle']!.todo).toContainEqual(
      expect.objectContaining({ flag: 'plugins.cargo.idleHours' }),
    )
    expect(cargoPlugin(options()).legend).toBe(CARGO_LEGEND)
    expect(nodePlugin(options()).legend).toBe(NODE_LEGEND)
    expect(cargoDefinition.legend).toBe(CARGO_LEGEND)
    expect(nodeDefinition.legend).toBe(NODE_LEGEND)
  })

  test('a refusal says which programs run in which checkout', async () => {
    const root = repo()
    target(root, 48)
    const s = await cargo(root, { probe: probeOf([{ pid: 7, command: 'cargo' } as ProcessHolder]) })
    expect(s.refused[0]!.explain).toMatchObject({
      title: CARGO_LEGEND['live-process']!.title,
      why: expect.stringMatching(new RegExp(`cargo \\(pid 7\\).*checkout ${root}`)),
    })
  })

  test('a held incremental/ says how long ago it changed and how to pick it', async () => {
    const root = repo()
    target(root, 1)
    put(join(root, 'target', 'debug', 'incremental', 'c-1', 'work'), 1)
    const [held] = (await cargo(root, fakeCargo({ incremental: false }))).candidates
    expect(held!.held).toBe(true)
    expect(held!.heldBecause).toMatchObject({
      title: CARGO_LEGEND['held:not-idle']!.title,
      why: expect.stringMatching(
        /incremental builds are off.*changed 1 hours ago \(threshold \d+\)/,
      ),
    })
    expect(held!.heldBecause!.todo).toContainEqual(
      expect.objectContaining({ flag: `--pick ${held!.id}` }),
    )
  })

  test('a refused row says why it is held, and offers no pick', async () => {
    const root = repo()
    const outside = tmp('workstation-cleaner-out-')
    put(join(outside, 'CACHEDIR.TAG'), 100)
    symlinkSync(outside, join(root, 'target'))
    const [row] = (await cargo(root)).candidates
    expect(row!.heldBecause).toMatchObject({
      title: CARGO_LEGEND['held:outside-checkout']!.title,
      why: `${join(root, 'target')} resolves outside ${root}`,
    })
    expect((row!.heldBecause!.todo ?? []).some((t) => t.flag?.startsWith('--pick'))).toBe(false)
  })
})
