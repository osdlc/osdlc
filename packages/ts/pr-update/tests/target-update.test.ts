/**
 * `runUpdate` on a `--repo` target found in a checkout of its own, with the standalone ports:
 * where its worktrees, kept worktrees, record and lease go, and when its PRs are skipped. Real
 * git, a fake `gh`, and every pr-update directory under a temporary root.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, normalize, sep } from 'node:path'

import { EXIT, captureContext } from '@osdlc/cli-tool'
import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { osdlcDirs } from '@osdlc/ecosystem'
import { Git } from '@osdlc/typed-git'
import { IDENTITY, makeBareAndWorker } from '@osdlc/typed-git/testing'

import { main } from '../src/cli.ts'
import { prUpdateStandaloneSchema, type PrUpdateStandaloneConfig } from '../src/config.ts'
import { touchedCache } from '../src/commands.ts'
import { standalonePorts } from '../src/defaults.ts'
import { prUpdatePaths, type PrUpdatePaths } from '../src/machine.ts'
import { CLONE_MARKER } from '../src/mirror.ts'
import type { AttemptStore, FoundCheckout, Ports, TrustTarget } from '../src/ports.ts'
import type { ManagedClones } from '../src/survey.ts'
import { targetTrustGate } from '../src/trust.ts'
import {
  output,
  renderUpdateText,
  runUpdate,
  type UpdateArgs,
  type UpdateEnv,
} from '../src/update.ts'
import { findKept, listKept } from '../src/update/kept.ts'
import { refBranchLease } from '../src/update/lease.ts'
import { refAttemptStore } from '../src/update/ref-attempts.ts'
import {
  allToolsInstalled,
  canDenyAccess,
  isolatedEnv,
  listingGh,
  worktreePaths,
} from './support.ts'

/** The path whose owner the runs of a test cannot read, as on Windows with an access list. */
const unreadable = vi.hoisted(() => ({ path: null as string | null }))
vi.mock('../src/folders.ts', async (original) => {
  const folders = await original<typeof import('../src/folders.ts')>()
  const ownedByMe: typeof folders.ownedByMe = (st, path) => {
    if (path === unreadable.path) throw new Error('the access list cannot be read\nat line 2')
    return folders.ownedByMe(st, path)
  }
  return { ...folders, ownedByMe }
})

const ARGS: UpdateArgs = {
  repo: ['acme/api'],
  noFetch: true,
  noDrafts: false,
  limit: 100,
  remote: 'origin',
  apply: true,
  pr: [],
  trust: false,
  retryFailed: false,
  restack: false,
}

const real = spawnRunner('git')
/** git with the fixtures' identity. */
const git: CommandRunner = {
  run: (argv, opts) => real.run(argv, { ...opts, env: { ...IDENTITY, ...opts?.env } }),
}

let scratch: string
/** acme/api: a bare origin and a checkout of it, the checkout `locate` finds. */
let api: ReturnType<typeof makeBareAndWorker>
/** The project root: a checkout whose remote names no repository, so it is not a target. */
let root: ReturnType<typeof makeBareAndWorker>
let env: Record<string, string>
let paths: PrUpdatePaths
let verifyOk: boolean
/** The directory each verify ran in. */
let verifiedIn: string[]
/** The repositories `resolveVerifyVerbs` was asked about. */
let verbsAskedFor: string[]

/** acme/web, a second located target, for the runs that need one. */
let web: ReturnType<typeof makeBareAndWorker> | undefined
/** Whether the project root is acme/root, with a PR of its own. */
let rootIsTarget: boolean
/** Whether acme/api also has PR 2, `topic2` into `main`. */
let apiPr2: boolean

/** PR 1 of `repo`, `topic` into `main`, as `gh` lists it, after a fetch of its checkout. */
function prOf(fx: ReturnType<typeof makeBareAndWorker>, repo: string, fetch = true) {
  if (fetch) fx.worker.git.fetch('origin')
  return {
    number: 1,
    state: 'OPEN',
    title: 'topic',
    url: `https://github.com/${repo}/pull/1`,
    baseRefName: 'main',
    headRefName: 'topic',
    headRefOid: fx.worker.git.resolveRef('origin/topic'),
  }
}

/** The open PRs of `repo`, as `gh` lists them. The project root is a clone of acme/root. */
function rowsFor(repo: string): object[] {
  return repo === 'acme/api'
    ? [
        prOf(api, 'acme/api'),
        ...(apiPr2
          ? [
              {
                ...prOf(api, 'acme/api', false),
                number: 2,
                url: 'https://github.com/acme/api/pull/2',
                headRefName: 'topic2',
                headRefOid: api.worker.git.resolveRef('origin/topic2'),
              },
            ]
          : []),
      ]
    : repo === 'acme/web'
      ? web === undefined
        ? []
        : [prOf(web, 'acme/web')]
      : rootIsTarget
        ? [prOf(root, 'acme/root', false)]
        : []
}

const gh = listingGh(rowsFor, { clone: 'acme/root' })

/** A bare origin and a checkout of it, whose `topic` is one commit behind `main`. */
function behindRepo(name: string): ReturnType<typeof makeBareAndWorker> {
  const fx = makeBareAndWorker({ initialBranch: 'main', parent: join(scratch, name) })
  fx.worker.commit('initial', { 'shared.txt': 'base\n' })
  fx.worker.git.push('origin', 'main')
  fx.worker.git.checkout('main', { branch: 'topic' })
  fx.worker.commit('topic work', { 'topic.txt': 'topic\n' })
  fx.worker.git.push('origin', 'topic')
  fx.worker.git.checkout('main')
  fx.worker.commit('main moves', { 'main.txt': 'main\n' })
  fx.worker.git.push('origin', 'main')
  return fx
}

/** A `locate` that finds acme/api and acme/web in their checkouts. */
const locateBoth: Ports['locate'] = (repo) =>
  repo === 'acme/api' || repo === 'acme/web'
    ? {
        path: repo === 'acme/web' ? web!.worker.dir : api.worker.dir,
        source: 'located',
        remote: 'origin',
      }
    : null

interface Run {
  args?: Partial<UpdateArgs>
  cfg?: Record<string, unknown>
  /** The checkout `locate` returns; the acme/api checkout by default. */
  checkout?: string
  source?: FoundCheckout['source']
  runner?: CommandRunner
  targetTrust?: UpdateEnv['targetTrust']
  /** Ports put over the standalone ones and the test's own. */
  ports?: Partial<Ports>
  /** The `gh` the run lists PRs through; the fake above by default. */
  gh?: CommandRunner
  clones?: UpdateEnv['clones']
  /** The run's project root; the acme/root checkout by default. */
  projectRoot?: string
}

async function update(run: Run = {}) {
  // A kept worktree, not a recorded failure, is what skips a PR in most of these runs.
  const cfg = prUpdateStandaloneSchema.parse({
    verify: 'check',
    max_failed_attempts: 0,
    ...run.cfg,
  }) as PrUpdateStandaloneConfig
  const runner = run.runner ?? git
  const ports: Ports = {
    ...standalonePorts(cfg, root.worker.dir, 'origin', () => {}, { git: runner, env }),
    locate: () => ({
      path: run.checkout ?? api.worker.dir,
      source: run.source ?? 'located',
      remote: 'origin',
    }),
    runVerb: (_verb, cwd) => {
      verifiedIn.push(cwd)
      return verifyOk
        ? { exitCode: 0, stdout: '', stderr: '' }
        : { exitCode: 3, stdout: '', stderr: 'FAIL widget\n' }
    },
    resolveVerifyVerbs: async ({ repo }) => {
      verbsAskedFor.push(repo)
      return ['check']
    },
    ...run.ports,
  }
  return runUpdate(
    { ...ARGS, ...run.args },
    {
      projectRoot: run.projectRoot ?? root.worker.dir,
      dryRun: false,
      git: runner,
      gh: run.gh ?? gh,
      cfg,
      ports,
      ...(run.targetTrust === undefined ? {} : { targetTrust: run.targetTrust }),
      ...(run.clones === undefined ? {} : { clones: run.clones }),
    },
  )
}

/**
 * Make `kept`'s record name the git directory `gitDir` that is not there (or not readable), as a
 * deleted checkout leaves it: the tree's own `.git` names that directory's record of it too. A
 * record naming a gone git directory while the tree's `.git` names one that is there is a forged
 * one, and its tree stays.
 */
function ownerGone(
  kept: string,
  record: Record<string, unknown>,
  file: string,
  gitDir: string,
): void {
  writeFileSync(file, JSON.stringify({ ...record, gitDir }))
  // Removed first: git on Windows hides `.git`, and a hidden file cannot be opened to be
  // rewritten (EPERM).
  rmSync(join(kept, '.git'), { force: true })
  writeFileSync(join(kept, '.git'), `gitdir: ${join(gitDir, 'worktrees', basename(kept))}\n`)
}

/** Run git in `dir`, and fail the test when it fails. */
function sh(dir: string, ...argv: string[]): string {
  const res = git.run(argv, { cwd: dir })
  if (res.exitCode !== 0) throw new Error(`git ${argv.join(' ')}: ${res.stderr}`)
  return res.stdout.trim()
}

const worktreesOf = (dir: string): string[] =>
  new Git(dir, { runner: git }).worktrees().map((w) => w.path)
/** acme/api's kept-tree records. */
const keptDir = () => join(paths.kept, 'github.com', 'acme', 'api')
/** The record of acme/api#`n`. */
const recordFile = (n = 1) => join(keptDir(), `${n}.json`)
/** The kept tree of acme/api#`n`, by its record. */
const keptTree = (n = 1): string => JSON.parse(readFileSync(recordFile(n), 'utf8')).path as string
const ownGitDir = () => realpathSync.native(join(api.worker.dir, '.git'))

beforeEach(() => {
  scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'pr-update-target-')))
  web = undefined
  rootIsTarget = false
  apiPr2 = false
  api = behindRepo('api')
  root = makeBareAndWorker({ initialBranch: 'main', parent: join(scratch, 'root') })
  root.worker.commit('init', { 'r.txt': 'r\n' })
  root.worker.git.push('origin', 'main')
  env = isolatedEnv(join(scratch, 'env'))
  paths = prUpdatePaths(osdlcDirs({ env }))
  verifyOk = true
  verifiedIn = []
  verbsAskedFor = []
})
afterEach(() => rmSync(scratch, { recursive: true, force: true }))

describe('a located target', () => {
  test('is updated from a run worktree under the cache, which is removed after', async () => {
    const out = await update()
    expect(out.results.map((r) => [r.repo, r.number, r.status, r.pushed])).toEqual([
      ['acme/api', 1, 'updated', true],
    ])
    const runs = join(paths.worktrees, 'github.com', 'acme', 'api')
    expect(verifiedIn).toHaveLength(1)
    expect(verifiedIn[0]!.startsWith(`${runs}${sep}`)).toBe(true)
    expect(basename(verifiedIn[0]!)).toMatch(new RegExp(`^${process.pid}\\.\\d+$`))
    expect(readdirSync(runs)).toEqual([])
    expect(worktreesOf(api.worker.dir)).toEqual([realpathSync.native(api.worker.dir)])
    expect(existsSync(join(api.worker.dir, '.pr-update'))).toBe(false)
    expect(existsSync(join(root.worker.dir, '.pr-update'))).toBe(false)
  })

  test('records a failure in the state store, one file per head and base under host/owner/name', async () => {
    verifyOk = false
    const counted = { cfg: { max_failed_attempts: 1 } }
    const out = await update(counted)
    expect(out.results.map((r) => r.status)).toEqual(['failed'])
    const dir = join(paths.attempts, 'github.com', 'acme', 'api')
    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(dir, files[0]!), 'utf8')).entries).toMatchObject([
      { repo: 'acme/api', head: 'topic', base: 'main', failures: 1 },
    ])
    expect(existsSync(join(root.worker.dir, '.pr-update'))).toBe(false)

    const again = await update(counted)
    expect(again.results).toEqual([])
    expect(again.skipped.map((s) => s.reason)).toEqual([
      'failed 1 time(s) at this head and base; waiting for either to move',
    ])
    // An update clears it.
    verifyOk = true
    expect((await update({ ...counted, args: { retryFailed: true } })).results[0]!.status).toBe(
      'updated',
    )
    expect(readdirSync(dir)).toEqual([])
  })

  test("with git-ref, its record and lease are refs on its own origin, not the project root's", async () => {
    verifyOk = false
    const gitRef = { attempts: { store: 'git-ref' } }
    const out = await update({ cfg: gitRef })
    expect(out.results.map((r) => r.status)).toEqual(['failed'])
    expect(sh(api.bare.dir, 'for-each-ref', '--format=%(refname)', 'refs/pr-update/')).toMatch(
      /^refs\/pr-update\/attempts\//,
    )
    expect(sh(root.bare.dir, 'for-each-ref', 'refs/pr-update/')).toBe('')
    expect(existsSync(paths.attempts)).toBe(false)

    // Another run holds the branch's lease on the target's origin: this run leaves the PR.
    const held = refBranchLease({
      remote: 'origin',
      cwd: api.worker.dir,
      ttlMs: 600_000,
      holder: 'elsewhere',
    })
    expect(held.acquire({ head: 'topic', pr: 1 }).ok).toBe(true)
    const busy = await update({ cfg: gitRef, args: { retryFailed: true } })
    expect(busy.results).toEqual([])
    expect(busy.skipped.map((s) => s.reason)).toEqual([
      'another pr-update run is updating this branch (elsewhere)',
    ])
  })

  test('--branch leaves it alone: it names a branch of the project root', async () => {
    const out = await update({ args: { branch: 'topic' } })
    expect(out.results).toEqual([])
    expect(out.skipped).toEqual([
      {
        repo: 'acme/api',
        number: 1,
        head: 'topic',
        reason: `--branch names a branch of the project root; not updated in ${api.worker.dir}`,
      },
    ])
  })
})

describe('the trust gate for a located target', () => {
  test('skips it as untrusted, before its verify list is asked for, and the run goes on', async () => {
    const out = await update({
      targetTrust: async (t) => (t.path === api.worker.dir ? 'untrusted: not this one' : null),
    })
    expect(out.results).toEqual([])
    expect(out.skipped).toEqual([
      { repo: 'acme/api', number: 1, head: 'topic', reason: 'untrusted: not this one' },
    ])
    expect(verbsAskedFor).toEqual([])
    expect(verifiedIn).toEqual([])
  })

  test('is asked before the target is fetched: an untrusted one is not fetched', async () => {
    const fetchedIn: string[] = []
    const spy: CommandRunner = {
      run: (argv, opts) => {
        if (argv.includes('fetch')) fetchedIn.push(realpathSync.native(String(opts?.cwd)))
        return git.run(argv, opts)
      },
    }
    const refused = await update({
      args: { noFetch: false },
      runner: spy,
      targetTrust: async () => 'untrusted: not this one',
    })
    expect(refused.skipped).toEqual([
      { repo: 'acme/api', number: 1, head: 'topic', reason: 'untrusted: not this one' },
    ])
    expect(fetchedIn).not.toContain(realpathSync.native(api.worker.dir))
    // The same run, trusted, fetches it: the spy sees a fetch there.
    const allowed = await update({
      args: { noFetch: false },
      runner: spy,
      targetTrust: async () => null,
    })
    expect(allowed.results.map((r) => r.status)).toEqual(['updated'])
    expect(fetchedIn).toContain(realpathSync.native(api.worker.dir))
  })

  test('is asked about a target with no PR to update too, since it is asked before the survey', async () => {
    const asked: string[] = []
    const out = await update({
      args: { pr: [99] },
      targetTrust: async (t) => {
        asked.push(`${t.owner}/${t.name}`)
        return null
      },
    })
    expect(out.notFound).toEqual(['#99'])
    expect(asked).toEqual(['acme/api'])
  })

  test('is asked about the target, its host without the port', async () => {
    const asked: TrustTarget[] = []
    await update({
      args: { repo: ['ghe.example:8443/acme/api'] },
      targetTrust: async (t) => {
        asked.push(t)
        return null
      },
    })
    expect(asked).toEqual([
      {
        host: 'ghe.example',
        owner: 'acme',
        name: 'api',
        path: api.worker.dir,
        source: 'located',
        remote: 'origin',
      },
    ])
  })

  test('--trust, or a grant on its path, lets it run', async () => {
    const gate = (trust: boolean) =>
      targetTrustGate({ cfg: prUpdateStandaloneSchema.parse({ verify: 'check' }), trust, env })
    const refused = await update({ targetTrust: gate(false) })
    expect(refused.skipped[0]!.reason).toMatch(/^untrusted: /)
    expect((await update({ targetTrust: gate(true) })).results[0]!.status).toBe('updated')

    const ctx = captureContext({ cwd: api.worker.dir, env })
    expect(await main(['trust'], ctx, { which: allToolsInstalled })).toBe(EXIT.ok)
    api.worker.commit('main again', { 'n.txt': 'n\n' })
    api.worker.git.push('origin', 'main')
    expect((await update({ targetTrust: gate(false) })).results[0]!.status).toBe('updated')
  })

  test('a clone is trusted by host/owner/name: --repo host:3000/x/y by `pr-update trust host/x/y`', async () => {
    const gate = targetTrustGate({
      cfg: prUpdateStandaloneSchema.parse({ verify: 'check' }),
      trust: false,
      env,
    })
    const clone = {
      args: { repo: ['host:3000/acme/api'] },
      source: 'clone' as const,
      targetTrust: gate,
    }
    expect((await update(clone)).skipped[0]!.reason).toMatch(/^untrusted: host\/acme\/api /)

    const ctx = captureContext({ cwd: root.worker.dir, env })
    expect(await main(['trust', 'host:3000/acme/api'], ctx, { which: allToolsInstalled })).toBe(
      EXIT.usage,
    )
    expect(await main(['trust', 'host/acme/api'], ctx, { which: allToolsInstalled })).toBe(EXIT.ok)
    expect((await update(clone)).results[0]!.status).toBe('updated')
  })
})

describe('a clone a prune removed while the survey read it', () => {
  test('is skipped with why, not as drift that could not be measured', async () => {
    const why = `${api.worker.dir} was removed (by a prune) while this run read it without its lock`
    // A host's clones, whose `use` read the clone without its lock and found it gone afterwards.
    const clones: ManagedClones = {
      provide: (targets) => [...targets],
      use: (_clone, _read, gone) => gone(why),
      release: () => {},
      removing: () => true,
      keeping: () => true,
      close: () => {},
    }
    const out = await update({ source: 'clone', clones })
    expect(out.results).toEqual([])
    expect(out.skipped).toEqual([{ repo: 'acme/api', number: 1, head: 'topic', reason: why }])
  })
})

describe('a kept tree whose owner claims to be a managed clone', () => {
  /** The host's clone directory in these runs. */
  const clonesDir = (): string => join(scratch, 'clones')

  /**
   * Host clones of {@link clonesDir} whose `removing` records the clone it is asked for, then
   * removes the tree and says it did, or, when `busy`, says another run holds the lock.
   */
  function hostClones(asked: string[], busy = false): ManagedClones {
    return {
      provide: (targets) => [...targets],
      use: (_clone, read) => read(true),
      release: () => {},
      removing: (clone, _tree, remove) => {
        asked.push(clone)
        if (busy) return false
        remove()
        return true
      },
      keeping: () => true,
      close: () => {},
      cloneDir: clonesDir,
    }
  }

  /** git that records each directory it runs in, by real path. */
  function spyGit(ranIn: string[]): CommandRunner {
    return {
      run: (argv, opts) => {
        if (opts?.cwd !== undefined) {
          try {
            ranIn.push(realpathSync.native(opts.cwd))
          } catch {
            ranIn.push(opts.cwd)
          }
        }
        return git.run(argv, opts)
      },
    }
  }

  /** acme/api as a clone of the clone directory: bare, with its marker, by real path. */
  function realClone(): string {
    const clone = join(clonesDir(), 'github.com', 'acme', 'api.git')
    mkdirSync(dirname(clone), { recursive: true })
    sh(scratch, 'clone', '-q', '--bare', api.bare.dir, clone)
    writeFileSync(join(clone, CLONE_MARKER), '{}\n')
    return realpathSync.native(clone)
  }

  /**
   * acme/api#1's kept tree in `clone`, as a run served from the clone keeps one, its run dead. Its
   * record names no head or base, so the PR counts as moved since.
   */
  function keptIn(clone: string): string {
    const runs = join(paths.worktrees, 'github.com', 'acme', 'api')
    mkdirSync(runs, { recursive: true })
    const tree = join(runs, '2147483646.1')
    const branch = 'pr-update/failed-acme-api-1'
    sh(clone, 'worktree', 'add', '-q', '-b', branch, tree, 'main')
    mkdirSync(keptDir(), { recursive: true })
    const record = { repo: 'acme/api', number: 1, head: 'topic', base: 'main' }
    writeFileSync(
      recordFile(),
      JSON.stringify({
        ...record,
        headOid: null,
        baseOid: null,
        path: tree,
        branch,
        gitDir: clone,
      }),
    )
    return tree
  }

  /** acme/api's main moves, and a second checkout of it, cloned after, serves the next run. */
  function movedToOther(): string {
    api.worker.commit('main again', { 'n.txt': 'n\n' })
    api.worker.git.push('origin', 'main')
    const other = join(scratch, 'other')
    sh(scratch, 'clone', '-q', api.bare.dir, other)
    return other
  }

  const notAClone = (owner: string, why: string) =>
    `its owner ${owner} is not a clone pr-update may change: ${why}`
  /** Why a git directory outside the clone directory is not used. */
  const outside = (gitDir: string) =>
    notAClone(gitDir, `${gitDir} is not in the clone directory ${clonesDir()}, so it is not used`)

  test('a marker copied into the checkout, outside the clone directory: --discard-kept leaves it and its owner alone, and says why', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    // A plain file the person owns, in a checkout no one else can write to: only where the
    // checkout is says it is not a clone.
    writeFileSync(join(ownGitDir(), CLONE_MARKER), '{}\n')
    const asked: string[] = []
    const out = await update({ args: { discardKept: true }, clones: hostClones(asked) })
    const why = outside(ownGitDir())
    expect(asked).toEqual([])
    expect(out.discarded ?? []).toEqual([])
    expect(out.keptRefused).toEqual([{ record: recordFile(), reason: why }])
    expect(out.skipped.map((s) => s.reason)).toEqual([`kept worktree ${kept} stays: ${why}`])
    expect(existsSync(kept)).toBe(true)
    expect(worktreesOf(api.worker.dir)).toContain(realpathSync.native(kept))
    expect(renderUpdateText(out)).toContain(`! kept record ${recordFile()} left alone: ${why}`)
  })

  test('a record that spells its owner through `..` into the clone directory is refused, and no lock is asked for', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    writeFileSync(join(ownGitDir(), CLONE_MARKER), '{}\n')
    // A clone directory beside the checkout: `<beside>/../<checkout>/.git` is three levels under
    // it, as a clone's `<host>/<owner>/<name>.git` is, though it is the checkout's own.
    const checkout = dirname(ownGitDir())
    const beside = join(dirname(checkout), 'clones')
    mkdirSync(beside)
    const spelled = `${beside}/../${basename(checkout)}/.git`
    const record = JSON.parse(readFileSync(recordFile(), 'utf8'))
    writeFileSync(recordFile(), JSON.stringify({ ...record, gitDir: spelled }))
    const asked: string[] = []
    const out = await update({
      args: { discardKept: true },
      clones: { ...hostClones(asked), cloneDir: () => beside },
    })
    const why = `its owner ${spelled} is not used: it is not written as a plain path (${ownGitDir()})`
    expect(asked).toEqual([])
    expect(out.keptRefused).toEqual([{ record: recordFile(), reason: why }])
    expect(existsSync(kept)).toBe(true)
    expect(worktreesOf(api.worker.dir)).toContain(realpathSync.native(kept))
  })

  test('a marker copied into another checkout, outside the clone directory: no git runs there, a moved PR and --discard-kept leave it', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    writeFileSync(join(ownGitDir(), CLONE_MARKER), '{}\n')
    const other = movedToOther()
    const why = outside(ownGitDir())

    for (const args of [{ keepFailed: true }, { discardKept: true }]) {
      const ranIn: string[] = []
      const asked: string[] = []
      const out = await update({
        checkout: other,
        args,
        runner: spyGit(ranIn),
        clones: hostClones(asked),
      })
      expect(ranIn).not.toContain(ownGitDir())
      expect(asked).toEqual([])
      expect(out.discarded ?? []).toEqual([])
      expect(out.results).toEqual([])
      expect(out.skipped.map((s) => s.reason)).toEqual([`kept worktree ${kept} stays: ${why}`])
      if (args.discardKept === true) {
        expect(out.keptRefused).toEqual([{ record: recordFile(), reason: why }])
      }
    }
    expect(existsSync(kept)).toBe(true)
    expect(worktreesOf(api.worker.dir)).toContain(realpathSync.native(kept))
  })

  // A symbolic link needs a privilege on Windows.
  test.skipIf(process.platform === 'win32')(
    'a clone of the clone directory whose marker dangles: no git runs there, a moved PR and --discard-kept leave it',
    async () => {
      const clone = realClone()
      const kept = keptIn(clone)
      const marker = join(clone, CLONE_MARKER)
      rmSync(marker)
      symlinkSync(join(scratch, 'nowhere'), marker)
      const why = notAClone(clone, `${marker} is not a plain file, so ${clone} is not used`)

      for (const args of [{}, { discardKept: true }]) {
        const ranIn: string[] = []
        const asked: string[] = []
        const out = await update({ args, runner: spyGit(ranIn), clones: hostClones(asked) })
        expect(ranIn).not.toContain(clone)
        expect(asked).toEqual([])
        expect(out.discarded ?? []).toEqual([])
        expect(out.skipped.map((s) => s.reason)).toEqual([`kept worktree ${kept} stays: ${why}`])
        if (args.discardKept === true) {
          expect(out.keptRefused).toEqual([{ record: recordFile(), reason: why }])
        }
      }
      expect(existsSync(kept)).toBe(true)
      expect(worktreesOf(clone)).toContain(kept)
    },
  )

  test.runIf(canDenyAccess)(
    'a clone of the clone directory whose marker cannot be read: --discard-kept leaves it and its owner alone',
    async () => {
      const clone = realClone()
      const kept = keptIn(clone)
      const asked: string[] = []
      chmodSync(clone, 0o600)
      let out: Awaited<ReturnType<typeof update>>
      try {
        out = await update({ args: { discardKept: true }, clones: hostClones(asked) })
      } finally {
        chmodSync(clone, 0o755)
      }
      expect(asked).toEqual([])
      expect(out.keptRefused).toEqual([
        {
          record: recordFile(),
          reason: notAClone(clone, `${clone} cannot be read, so it is not used`),
        },
      ])
      expect(existsSync(kept)).toBe(true)
      expect(worktreesOf(clone)).toContain(kept)
    },
  )

  test('a clone of the clone directory: --discard-kept removes it under the clone’s lock, and not when it is busy', async () => {
    const clone = realClone()
    const kept = keptIn(clone)
    const busy: string[] = []
    await update({ args: { discardKept: true }, clones: hostClones(busy, true) })
    // Asked by --discard-kept, and again for the PR, which moved.
    expect(busy).toEqual([clone, clone])
    expect(existsSync(kept)).toBe(true)

    const asked: string[] = []
    const out = await update({ args: { discardKept: true }, clones: hostClones(asked) })
    expect(asked).toEqual([clone])
    expect(out.discarded).toEqual([kept])
    expect(existsSync(kept)).toBe(false)
    expect(worktreesOf(clone)).toEqual([clone])
    expect(sh(clone, 'branch', '--list', 'pr-update/*')).toBe('')
  })

  test('a clone of the clone directory: a PR that moved discards it through the clone, under its lock', async () => {
    const clone = realClone()
    const kept = keptIn(clone)
    const asked: string[] = []
    const out = await update({ clones: hostClones(asked) })
    expect(asked).toEqual([clone])
    expect(out.discarded).toEqual([kept])
    expect(out.results.map((r) => r.status)).toEqual(['updated'])
    expect(existsSync(kept)).toBe(false)
  })

  test('a host whose cloneDir is a method using `this` has its clone’s kept tree discarded', async () => {
    const clone = realClone()
    const kept = keptIn(clone)
    /** A host written as a class, as a library host may write one. */
    class Host implements ManagedClones {
      root = clonesDir()
      asked: string[] = []
      provide(targets: Parameters<ManagedClones['provide']>[0]) {
        return [...targets]
      }
      use<T>(_clone: string, read: (mayFetch: boolean) => T): T {
        return read(true)
      }
      release(): void {}
      removing(clone: string, _tree: unknown, remove: () => void): boolean {
        this.asked.push(clone)
        remove()
        return true
      }
      keeping(): boolean {
        return true
      }
      close(): void {}
      cloneDir(): string {
        return this.root
      }
    }
    const host = new Host()
    const out = await update({ args: { discardKept: true }, clones: host })
    expect(out.keptRefused ?? []).toEqual([])
    expect(host.asked).toEqual([clone])
    expect(out.discarded).toEqual([kept])
    expect(existsSync(kept)).toBe(false)
  })

  test('a kept tree whose owner cannot be read stays, with the reason, and the run goes on', async () => {
    const kept = keptIn(realClone())
    const why = 'the access list cannot be read'
    const asked: string[] = []
    unreadable.path = kept
    try {
      const moved = await update({ clones: hostClones(asked) })
      expect(moved.skipped.map((s) => s.reason)).toEqual([`kept worktree ${kept} stays: ${why}`])

      const out = await update({ args: { discardKept: true }, clones: hostClones(asked) })
      expect(out.keptRefused).toEqual([{ record: recordFile(), reason: why }])
      expect(out.skipped.map((s) => s.reason)).toEqual([`kept worktree ${kept} stays: ${why}`])
    } finally {
      unreadable.path = null
    }
    expect(asked).toEqual([])
    expect(existsSync(kept)).toBe(true)
  })

  test('a clone, with no clone directory to check it against, is refused and its PR skipped', async () => {
    const clone = realClone()
    const kept = keptIn(clone)
    const why = `its owner ${clone} claims to be a managed clone (it holds ${CLONE_MARKER}), and there is no clone directory to check it against`
    const out = await update({ args: { discardKept: true } })
    expect(out.keptRefused).toEqual([{ record: recordFile(), reason: why }])
    expect(out.skipped.map((s) => s.reason)).toEqual([`kept worktree ${kept} stays: ${why}`])
    expect(existsSync(kept)).toBe(true)
  })
})

describe('a kept tree whose owner is another checkout', () => {
  test.runIf(canDenyAccess)(
    'whose config others can write: no git runs there, a moved PR and --discard-kept leave it, as kept push does',
    async () => {
      verifyOk = false
      await update({ args: { keepFailed: true } })
      const kept = keptTree()
      api.worker.commit('main again', { 'n.txt': 'n\n' })
      api.worker.git.push('origin', 'main')
      const other = join(scratch, 'other')
      sh(scratch, 'clone', '-q', api.bare.dir, other)
      const config = join(ownGitDir(), 'config')
      chmodSync(config, 0o666)
      try {
        for (const args of [{ keepFailed: true }, { discardKept: true }]) {
          const ranIn: string[] = []
          const out = await update({
            checkout: other,
            args,
            runner: {
              run: (argv, opts) => {
                if (opts?.cwd !== undefined) ranIn.push(realpathSync.native(opts.cwd))
                return git.run(argv, opts)
              },
            },
          })
          expect(ranIn).not.toContain(ownGitDir())
          expect(out.discarded ?? []).toEqual([])
          const [reason] = out.skipped.map((s) => s.reason)
          expect(reason).toContain(
            `kept worktree ${kept} stays: its owner ${ownGitDir()} is not used: ${config}`,
          )
          if (args.discardKept === true) {
            expect(out.keptRefused?.[0]?.reason).toContain(
              `its owner ${ownGitDir()} is not used: ${config}`,
            )
          }
        }
      } finally {
        chmodSync(config, 0o644)
      }
      expect(existsSync(kept)).toBe(true)
      expect(worktreesOf(api.worker.dir)).toContain(realpathSync.native(kept))
    },
  )

  test.runIf(canDenyAccess)(
    'that is the project root, whose config others can write: a moved PR served from another checkout still discards it',
    async () => {
      // acme/api's checkout is the project root, and serves the first run.
      const asRoot = { projectRoot: api.worker.dir }
      verifyOk = false
      await update({ ...asRoot, args: { keepFailed: true } })
      const kept = keptTree()
      api.worker.commit('main again', { 'n.txt': 'n\n' })
      api.worker.git.push('origin', 'main')
      const other = join(scratch, 'other')
      sh(scratch, 'clone', '-q', api.bare.dir, other)
      // Past what the folder rule allows of a located checkout's git directory; the run runs git
      // in the project root anyway.
      const config = join(ownGitDir(), 'config')
      chmodSync(config, 0o666)
      verifyOk = true
      let out: Awaited<ReturnType<typeof update>>
      try {
        out = await update({ ...asRoot, checkout: other })
      } finally {
        chmodSync(config, 0o644)
      }
      expect(out.discarded).toEqual([kept])
      expect(out.results.map((r) => r.status)).toEqual(['updated'])
      expect(existsSync(kept)).toBe(false)
      expect(worktreesOf(api.worker.dir)).toEqual([realpathSync.native(api.worker.dir)])
    },
  )
})

describe('a located target kept worktree', () => {
  test('is kept where it ran, its record in the state directory naming the git directory that owns it', async () => {
    verifyOk = false
    const out = await update({ args: { keepFailed: true } })
    const kept = keptTree()
    expect(out.results[0]!.keptWorktree).toBe(kept)
    const record = JSON.parse(readFileSync(recordFile(), 'utf8'))
    expect(record).toMatchObject({ repo: 'acme/api', number: 1, path: kept, gitDir: ownGitDir() })
    expect(worktreesOf(api.worker.dir)).toContain(realpathSync.native(kept))
    expect(sh(kept, 'branch', '--show-current')).toBe('pr-update/failed-acme-api-1')
    expect(readFileSync(join(kept, '.pr-update-verify.log'), 'utf8')).toContain('FAIL widget')
    expect(existsSync(join(api.worker.dir, '.pr-update'))).toBe(false)

    // A later run skips it while the PR has not moved.
    const later = await update()
    expect(later.skipped.map((s) => s.reason)).toEqual([`failed worktree kept at ${kept}`])
  })

  test('another checkout serving the run skips the PR as kept elsewhere, and leaves it', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    const other = join(scratch, 'other')
    sh(scratch, 'clone', '-q', api.bare.dir, other)

    for (const args of [{}, { retryFailed: true }]) {
      const out = await update({ checkout: other, args })
      expect(out.results).toEqual([])
      expect(out.skipped.map((s) => s.reason)).toEqual([
        `kept elsewhere: ${kept} is a worktree of ${ownGitDir()}`,
      ])
    }
    expect(existsSync(kept)).toBe(true)
    expect(worktreesOf(api.worker.dir)).toContain(realpathSync.native(kept))
  })

  test('a PR that moved discards it through the git directory that owns it', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    api.worker.commit('main again', { 'n.txt': 'n\n' })
    api.worker.git.push('origin', 'main')
    // Cloned after main moved, so it measures the PR's new base.
    const other = join(scratch, 'other')
    sh(scratch, 'clone', '-q', api.bare.dir, other)

    verifyOk = true
    const out = await update({ checkout: other, args: { keepFailed: true } })
    expect(out.discarded).toEqual([kept])
    expect(out.results.map((r) => r.status)).toEqual(['updated'])
    expect(existsSync(kept)).toBe(false)
    expect(worktreesOf(api.worker.dir)).toEqual([realpathSync.native(api.worker.dir)])
    expect(sh(api.worker.dir, 'branch', '--list', 'pr-update/*')).toBe('')
  })

  test('--discard-kept removes it through its owner; with the owner gone, only the tree and record', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    const other = join(scratch, 'other')
    sh(scratch, 'clone', '-q', api.bare.dir, other)
    const out = await update({ checkout: other, args: { discardKept: true } })
    expect(out.discarded).toEqual([kept])
    expect(existsSync(kept)).toBe(false)
    expect(existsSync(recordFile())).toBe(false)
    expect(worktreesOf(api.worker.dir)).toEqual([realpathSync.native(api.worker.dir)])

    await update({ args: { keepFailed: true, retryFailed: true } })
    const again = keptTree()
    const record = JSON.parse(readFileSync(recordFile(), 'utf8'))
    ownerGone(again, record, recordFile(), join(scratch, 'gone'))
    expect((await update({ checkout: other, args: { discardKept: true } })).discarded).toEqual([
      again,
    ])
    expect(existsSync(again)).toBe(false)
    expect(existsSync(recordFile())).toBe(false)
  })

  test('stays where it ran, a run worktree in the cache, and the run goes on in a new one (keep in place)', async () => {
    verifyOk = false
    apiPr2 = true
    sh(api.worker.dir, 'checkout', '-q', '-b', 'topic2', 'origin/topic')
    api.worker.commit('topic2 work', { 't2.txt': 't2\n' })
    sh(api.worker.dir, 'push', '-q', 'origin', 'topic2')
    sh(api.worker.dir, 'checkout', '-q', 'main')
    const out = await update({ args: { keepFailed: true } })
    const runs = join(paths.worktrees, 'github.com', 'acme', 'api')
    const [one, two] = [keptTree(1), keptTree(2)]
    expect(out.results.map((r) => [r.number, r.status, r.keptWorktree])).toEqual([
      [1, 'failed', one],
      [2, 'failed', two],
    ])
    for (const kept of [one, two]) {
      expect(dirname(kept)).toBe(runs)
      expect(basename(kept)).toMatch(new RegExp(`^${process.pid}\\.\\d+$`))
    }
    expect(one).not.toBe(two)
    // The run's last worktree is gone; the kept ones stay, each on its PR's branch.
    expect(readdirSync(runs).sort()).toEqual([basename(one), basename(two)].sort())
    expect(sh(one, 'branch', '--show-current')).toBe('pr-update/failed-acme-api-1')
    expect(sh(two, 'branch', '--show-current')).toBe('pr-update/failed-acme-api-2')
    expect(sh(api.worker.dir, 'branch', '--list', 'pr-update/scratch*')).toBe('')
    // The built result, with the log.
    expect(existsSync(join(one, 'topic.txt'))).toBe(true)
    expect(existsSync(join(one, 'main.txt'))).toBe(true)
    expect(readFileSync(join(one, '.pr-update-verify.log'), 'utf8')).toContain('FAIL widget')
    expect(readdirSync(keptDir()).sort()).toEqual(['1.json', '2.json'])

    // `kept push` finds each through its record.
    const out2 = join(scratch, 'evidence.git')
    sh(scratch, 'init', '-q', '--bare', out2)
    for (const [n, kept] of [
      [1, one],
      [2, two],
    ] as const) {
      const ctx = captureContext({ cwd: scratch, env })
      const argv = ['kept', 'push', `acme/api#${n}`, '--to', out2]
      expect(await main(argv, ctx, { which: allToolsInstalled }), ctx.io.err).toBe(EXIT.ok)
      expect(sh(out2, 'rev-parse', `kept/acme-api-${n}`)).toBe(sh(kept, 'rev-parse', 'HEAD'))
    }
  })

  test('a PR with a checked-out submodule is kept, and discarded (keep in place)', async () => {
    const sub = join(scratch, 'sub')
    mkdirSync(sub)
    sh(sub, 'init', '-q', '-b', 'main')
    writeFileSync(join(sub, 'f.txt'), 'one\n')
    sh(sub, 'add', 'f.txt')
    sh(sub, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one')
    sh(api.worker.dir, 'checkout', '-q', 'topic')
    sh(
      api.worker.dir,
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      '-q',
      sub,
      'deps/sub',
    )
    sh(api.worker.dir, 'commit', '-q', '-m', 'submodule')
    sh(api.worker.dir, 'push', '-q', 'origin', 'topic')
    sh(api.worker.dir, 'checkout', '-q', 'main')
    verifyOk = false
    // The run's submodule clone takes a local path only when `file` is allowed.
    const saved = process.env.GIT_ALLOW_PROTOCOL
    process.env.GIT_ALLOW_PROTOCOL = 'file'
    try {
      const out = await update({ args: { keepFailed: true } })
      const kept = keptTree()
      expect(out.results.map((r) => [r.status, r.keptWorktree, r.keepError])).toEqual([
        ['failed', kept, undefined],
      ])
      expect(readFileSync(join(kept, 'deps', 'sub', 'f.txt'), 'utf8')).toBe('one\n')
      expect((await update({ args: { discardKept: true } })).discarded).toEqual([kept])
      expect(existsSync(kept)).toBe(false)
    } finally {
      if (saved === undefined) delete process.env.GIT_ALLOW_PROTOCOL
      else process.env.GIT_ALLOW_PROTOCOL = saved
    }
  })
})

describe('git in a located checkout', () => {
  test('runs no hook, even one the PR commits under a relative core.hooksPath', async () => {
    const markers = join(scratch, 'markers')
    mkdirSync(markers)
    const hooks = ['post-checkout', 'pre-merge-commit', 'pre-push']
    // The PR's head commits the hooks; the checkout then points core.hooksPath at `.husky`.
    sh(api.worker.dir, 'checkout', '-q', 'topic')
    mkdirSync(join(api.worker.dir, '.husky'))
    for (const hook of hooks) {
      const file = join(api.worker.dir, '.husky', hook)
      // A redirection, not `touch`: it needs no PATH.
      writeFileSync(file, `#!/bin/sh\n: > '${join(markers, hook)}'\n`)
      chmodSync(file, 0o755)
    }
    sh(api.worker.dir, 'add', '.husky')
    sh(api.worker.dir, 'commit', '-q', '-m', 'hooks')
    sh(api.worker.dir, 'push', '-q', 'origin', 'topic')
    sh(api.worker.dir, 'checkout', '-q', 'main')
    sh(api.worker.dir, 'config', 'core.hooksPath', '.husky')

    // Without the guard they run: checking the PR's head out in a worktree fires its post-checkout.
    const control = join(scratch, 'control')
    sh(api.worker.dir, 'worktree', 'add', '-q', '--detach', control, 'origin/main')
    sh(control, 'checkout', '-q', '--detach', 'origin/topic')
    expect(existsSync(join(markers, 'post-checkout'))).toBe(true)
    sh(api.worker.dir, 'worktree', 'remove', '--force', control)
    rmSync(markers, { recursive: true, force: true })
    mkdirSync(markers)

    const out = await update({ args: { strategy: 'merge' } })
    expect(out.results.map((r) => [r.status, r.strategy, r.pushed])).toEqual([
      ['updated', 'merge', true],
    ])
    // A merge commit was made and pushed, so pre-merge-commit and pre-push had their chance.
    expect(sh(api.bare.dir, 'rev-list', '--parents', '-n', '1', 'topic').split(' ')).toHaveLength(3)
    expect(readdirSync(markers)).toEqual([])
  })
})

describe('git in a located checkout, under an inherited -c core.hooksPath', () => {
  test('runs no hook when a parent git passed GIT_CONFIG_PARAMETERS on', async () => {
    const markers = join(scratch, 'markers')
    mkdirSync(markers)
    sh(api.worker.dir, 'checkout', '-q', 'topic')
    mkdirSync(join(api.worker.dir, '.husky'))
    for (const hook of ['post-checkout', 'pre-push']) {
      const file = join(api.worker.dir, '.husky', hook)
      writeFileSync(file, `#!/bin/sh\n: > '${join(markers, hook)}'\n`)
      chmodSync(file, 0o755)
    }
    sh(api.worker.dir, 'add', '.husky')
    sh(api.worker.dir, 'commit', '-q', '-m', 'hooks')
    sh(api.worker.dir, 'push', '-q', 'origin', 'topic')
    sh(api.worker.dir, 'checkout', '-q', 'main')
    // No core.hooksPath in the checkout's config: it comes from the environment, as when
    // pr-update runs from a git alias or hook started as `git -c core.hooksPath=.husky`.
    vi.stubEnv('GIT_CONFIG_PARAMETERS', "'core.hooksPath'='.husky'")
    try {
      // The control: with that variable, checking the PR's head out fires its post-checkout.
      const control = join(scratch, 'control')
      sh(api.worker.dir, 'worktree', 'add', '-q', '--detach', control, 'origin/main')
      sh(control, 'checkout', '-q', '--detach', 'origin/topic')
      expect(existsSync(join(markers, 'post-checkout'))).toBe(true)
      sh(api.worker.dir, 'worktree', 'remove', '--force', control)
      rmSync(markers, { recursive: true, force: true })
      mkdirSync(markers)

      const out = await update({ args: { strategy: 'merge' } })
      expect(out.results.map((r) => [r.status, r.pushed])).toEqual([['updated', true]])
      expect(readdirSync(markers)).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe("the person's own checkout", () => {
  const stateOf = (dir: string) => ({
    head: sh(dir, 'rev-parse', 'HEAD'),
    branch: sh(dir, 'branch', '--show-current'),
    topic: sh(dir, 'rev-parse', 'refs/heads/topic'),
    status: sh(dir, 'status', '--porcelain=v1', '--untracked-files=all'),
    unstaged: sh(dir, 'diff'),
    staged: sh(dir, 'diff', '--cached'),
  })

  test('keeps its working tree, index and HEAD when it is dirty', async () => {
    const dir = api.worker.dir
    writeFileSync(join(dir, 'shared.txt'), 'edited\n')
    writeFileSync(join(dir, 'staged.txt'), 'staged\n')
    sh(dir, 'add', 'staged.txt')
    writeFileSync(join(dir, 'untracked.txt'), 'mine\n')
    const before = stateOf(dir)
    expect((await update()).results.map((r) => r.status)).toEqual(['updated'])
    expect(stateOf(dir)).toEqual(before)
  })

  test("keeps its working tree, index and HEAD when it is on the PR's head branch", async () => {
    const dir = api.worker.dir
    sh(dir, 'checkout', '-q', 'topic')
    const before = stateOf(dir)
    const out = await update()
    expect(out.results.map((r) => [r.status, r.pushed])).toEqual([['updated', true]])
    expect(sh(api.bare.dir, 'rev-parse', 'topic')).not.toBe(before.topic)
    expect(stateOf(dir)).toEqual(before)
  })

  test('keeps a worktree of its own whose folder is missing registered', async () => {
    const mine = join(scratch, 'mine')
    sh(api.worker.dir, 'worktree', 'add', '-q', '--detach', mine, 'main')
    rmSync(mine, { recursive: true, force: true })
    expect((await update()).results.map((r) => r.status)).toEqual(['updated'])
    expect(worktreePaths(sh(api.worker.dir, 'worktree', 'list', '--porcelain'))).toContain(mine)
  })

  test('when git will not remove the run worktree, it stays as it is, and nothing is pruned', async () => {
    const mine = join(scratch, 'mine')
    sh(api.worker.dir, 'worktree', 'add', '-q', '--detach', mine, 'main')
    rmSync(mine, { recursive: true, force: true })
    const calls: string[][] = []
    const failingRemove: CommandRunner = {
      run: (argv, opts) => {
        calls.push([...argv])
        return argv[0] === 'worktree' && argv[1] === 'remove'
          ? { exitCode: 128, stdout: '', stderr: 'fatal: cannot remove\n' }
          : git.run(argv, opts)
      },
    }
    expect((await update({ runner: failingRemove })).results.map((r) => r.status)).toEqual([
      'updated',
    ])
    expect(calls.some((c) => c[0] === 'worktree' && c[1] === 'prune')).toBe(false)
    // One `--force`, and no removal by hand.
    expect(
      calls
        .filter((c) => c[0] === 'worktree' && c[1] === 'remove')
        .every((c) => c.filter((a) => a === '--force').length === 1),
    ).toBe(true)
    const runs = join(paths.worktrees, 'github.com', 'acme', 'api')
    expect(readdirSync(runs)).toHaveLength(1)
    const listed = worktreePaths(sh(api.worker.dir, 'worktree', 'list', '--porcelain'))
    expect(listed).toContain(mine)
    expect(listed.filter((p) => p.startsWith(runs))).toHaveLength(1)
  })
})

describe('a located target kept worktree, when something is off', () => {
  test('whose git directory is gone goes when the PR moves, whatever is in it (ownership contract)', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    writeFileSync(join(kept, 'fix.txt'), 'half a fix\n')
    const record = JSON.parse(readFileSync(recordFile(), 'utf8'))
    ownerGone(kept, record, recordFile(), join(scratch, 'gone'))
    api.worker.commit('main again', { 'n.txt': 'n\n' })
    api.worker.git.push('origin', 'main')

    const out = await update({ args: { keepFailed: true } })
    expect(out.results.map((r) => r.status)).toEqual(['failed'])
    expect(out.discarded).toEqual([kept])
    expect(existsSync(join(kept, 'fix.txt'))).toBe(false)
  })

  test.runIf(canDenyAccess)(
    'whose git directory cannot be read is not gone: --discard-kept leaves it too, and removes one that is gone',
    async () => {
      verifyOk = false
      await update({ args: { keepFailed: true } })
      const kept = keptTree()
      writeFileSync(join(kept, 'fix.txt'), 'half a fix\n')
      const record = JSON.parse(readFileSync(recordFile(), 'utf8'))
      const shut = join(scratch, 'shut')
      const gitDir = join(shut, 'api.git')
      mkdirSync(gitDir, { recursive: true })
      ownerGone(kept, record, recordFile(), gitDir)
      chmodSync(shut, 0o000)
      try {
        for (const args of [{ discardKept: true }, { retryFailed: true }, { keepFailed: true }]) {
          const out = await update({ args })
          expect(out.discarded ?? []).toEqual([])
          expect(readFileSync(join(kept, 'fix.txt'), 'utf8')).toBe('half a fix\n')
        }
        expect((await update({ args: { discardKept: true } })).keptRefused).toEqual([
          {
            record: recordFile(),
            reason: `its owner ${gitDir} claims to be a managed clone (it holds ${CLONE_MARKER}), and there is no clone directory to check it against`,
          },
        ])
        expect((await update()).skipped.map((s) => s.reason)).toEqual([
          `kept elsewhere: ${kept} is a worktree of ${gitDir}`,
        ])
      } finally {
        chmodSync(shut, 0o700)
      }

      rmSync(shut, { recursive: true })
      expect((await update({ args: { discardKept: true } })).discarded).toEqual([kept])
      expect(existsSync(kept)).toBe(false)
      expect(existsSync(recordFile())).toBe(false)
    },
  )

  test('a record whose path is not its own kept path is ignored, and deletes nothing', async () => {
    const victim = join(scratch, 'victim')
    mkdirSync(victim)
    writeFileSync(join(victim, 'keep.txt'), 'keep\n')
    mkdirSync(keptDir(), { recursive: true })
    const forged = {
      repo: 'acme/api',
      number: 1,
      head: 'topic',
      base: 'main',
      headOid: null,
      baseOid: null,
      path: victim,
      branch: 'main',
    }
    writeFileSync(join(keptDir(), '1.json'), JSON.stringify(forged))
    expect((await update({ args: { discardKept: true } })).discarded ?? []).toEqual([])
    verifyOk = false
    expect((await update({ args: { keepFailed: true } })).discarded ?? []).toEqual([])
    expect(readFileSync(join(victim, 'keep.txt'), 'utf8')).toBe('keep\n')

    // A record named for another number, or for no whole number, is not read either.
    const place = { dir: join(scratch, 'state', 'kept-forged'), trees: join(scratch, 'trees') }
    mkdirSync(place.dir, { recursive: true })
    writeFileSync(join(place.dir, '1.json'), JSON.stringify(forged))
    writeFileSync(
      join(place.dir, '2.json'),
      JSON.stringify({ ...forged, number: 1, path: join(place.dir, '1') }),
    )
    writeFileSync(
      join(place.dir, '1.5.json'),
      JSON.stringify({ ...forged, number: 1.5, path: join(place.dir, '1.5') }),
    )
    mkdirSync(join(place.dir, '1'))
    mkdirSync(join(place.dir, '1.5'))
    expect(listKept(place)).toEqual([])
    expect(findKept(place, 'acme/api', 1)).toBeNull()
  })

  test("a record naming another run's worktree, on its scratch branch, is refused, and removes nothing (keep in place)", async () => {
    const runs = join(paths.worktrees, 'github.com', 'acme', 'api')
    // Another run, still going: this process stands in for it, with a time after it started.
    const other = join(runs, `${process.pid}.${Date.now()}`)
    mkdirSync(runs, { recursive: true })
    sh(api.worker.dir, 'worktree', 'add', '-q', '-b', 'pr-update/scratch-x', other, 'origin/main')
    mkdirSync(keptDir(), { recursive: true })
    const forged = {
      repo: 'acme/api',
      number: 1,
      head: 'topic',
      base: 'main',
      headOid: null,
      baseOid: null,
      path: other,
      branch: 'pr-update/failed-acme-api-1',
    }
    writeFileSync(recordFile(), JSON.stringify(forged))
    const out = await update({ args: { discardKept: true } })
    expect(out.discarded ?? []).toEqual([])
    expect(out.keptRefused).toEqual([
      { record: recordFile(), reason: `${other} is a run's worktree, on its scratch branch` },
    ])
    expect(existsSync(join(other, '.git'))).toBe(true)
    sh(api.worker.dir, 'worktree', 'remove', '--force', other)
  })
})

describe('the attempt record of each target', () => {
  /** A store that logs each call as `[name, call, repo?]`. */
  function spyStore(
    name: string,
    log: unknown[][],
    opts: { get?: () => never } = {},
  ): AttemptStore {
    return {
      get: opts.get ?? (() => null),
      recordFailure: (key) => void log.push([name, 'record', key.repo]),
      clear: (repo) => void log.push([name, 'clear', repo]),
      prune: () => void log.push([name, 'prune']),
    }
  }
  const homeWith =
    (stores: Record<string, AttemptStore | undefined>): Ports['targetHome'] =>
    (t) => ({
      worktrees: join(paths.worktrees, t.name),
      kept: join(paths.kept, t.name),
      ...(stores[t.name] === undefined ? {} : { attempts: stores[t.name] }),
    })
  const both = { repo: ['acme/api', 'acme/web'] }

  test("prune reaches the project root's store and each updated target's own, not a refused one's", async () => {
    web = behindRepo('web')
    const log: unknown[][] = []
    const out = await update({
      args: both,
      ports: {
        locate: locateBoth,
        attempts: spyStore('root', log),
        targetHome: homeWith({ api: spyStore('api', log), web: spyStore('web', log) }),
      },
      targetTrust: async (t) => (t.name === 'web' ? 'untrusted: not web' : null),
    })
    expect(out.results.map((r) => [r.repo, r.status])).toEqual([['acme/api', 'updated']])
    expect(log.filter((l) => l[1] === 'prune')).toEqual([
      ['root', 'prune'],
      ['api', 'prune'],
    ])
    expect(log).toContainEqual(['api', 'clear', 'acme/api'])
    expect(
      log.filter((l) => l[0] === 'web' || l[0] === 'root').filter((l) => l[1] !== 'prune'),
    ).toEqual([])
  })

  test('a target with no store of its own records into Ports.attempts', async () => {
    verifyOk = false
    const log: unknown[][] = []
    const out = await update({
      ports: { attempts: spyStore('root', log), targetHome: homeWith({}) },
    })
    expect(out.results.map((r) => r.status)).toEqual(['failed'])
    expect(log).toContainEqual(['root', 'record', 'acme/api'])
  })

  test('a target whose run worktree cannot be added fails, unrecorded, and the next target is updated (known problem 1)', async () => {
    web = behindRepo('web')
    const log: unknown[][] = []
    // api's worktree folder sits under a file, so its run worktree cannot be made.
    const blocker = join(scratch, 'not-a-folder')
    writeFileSync(blocker, '')
    const out = await update({
      args: both,
      ports: {
        locate: locateBoth,
        targetHome: (t) => ({
          worktrees: t.name === 'api' ? join(blocker, 'api') : join(paths.worktrees, t.name),
          kept: join(paths.kept, t.name),
          attempts: spyStore(t.name, log),
        }),
      },
    })
    expect(out.results.map((r) => [r.repo, r.status])).toEqual([
      ['acme/api', 'failed'],
      ['acme/web', 'updated'],
    ])
    expect(out.results[0]!.detail).toMatch(/the run worktree could not be set up: /)
    // It says nothing about api's PR, so no failure is recorded that would skip it next run.
    expect(log.filter((l) => l[1] === 'record')).toEqual([])
  })

  test('a target whose own store fails is skipped with the error, and the others are updated', async () => {
    web = behindRepo('web')
    const log: unknown[][] = []
    const boom = (): never => {
      throw new Error('boom')
    }
    const out = await update({
      args: both,
      cfg: { max_failed_attempts: 1 },
      ports: {
        locate: locateBoth,
        targetHome: homeWith({
          api: spyStore('api', log, { get: boom }),
          web: spyStore('web', log),
        }),
      },
    })
    expect(out.results.map((r) => [r.repo, r.status])).toEqual([['acme/web', 'updated']])
    expect(out.skipped).toContainEqual({
      repo: 'acme/api',
      number: 1,
      head: 'topic',
      reason: 'attempt record: boom',
    })
  })

  test('with git-ref, a target whose origin refuses refs/pr-update/* is skipped; the root and the other target are updated', async () => {
    web = behindRepo('web')
    rootIsTarget = true
    sh(root.worker.dir, 'checkout', '-q', '-b', 'topic')
    root.worker.commit('root topic', { 't.txt': 't\n' })
    sh(root.worker.dir, 'push', '-q', 'origin', 'topic')
    sh(root.worker.dir, 'checkout', '-q', 'main')
    root.worker.commit('root main moves', { 'm.txt': 'm\n' })
    sh(root.worker.dir, 'push', '-q', 'origin', 'main')
    // The project root is acme/root on GitHub; its pushes go to its bare repository, and so do
    // its record and lease.
    const rootUrl = 'https://github.com/acme/root.git'
    sh(root.worker.dir, 'remote', 'set-url', 'origin', rootUrl)
    const viaBare: CommandRunner = {
      run: (argv, opts) =>
        git.run(
          argv[0] === 'fetch' || argv[0] === 'push'
            ? ['-c', `url.file://${root.bare.dir}.insteadOf=${rootUrl}`, ...argv]
            : argv,
          opts,
        ),
    }
    const onRootBare = { remote: root.bare.dir, cwd: root.worker.dir }
    // A file where the namespace's folder would go: every ref under it is refused.
    writeFileSync(join(api.bare.dir, 'refs', 'pr-update'), '')

    const out = await update({
      args: { repo: ['acme/root', 'acme/api', 'acme/web'] },
      cfg: { attempts: { store: 'git-ref' } },
      runner: viaBare,
      ports: {
        locate: locateBoth,
        attempts: refAttemptStore(onRootBare),
        lease: refBranchLease({ ...onRootBare, ttlMs: 600_000 }),
      },
    })
    expect(out.results.map((r) => [r.repo, r.status, r.pushed]).sort()).toEqual([
      ['acme/root', 'updated', true],
      ['acme/web', 'updated', true],
    ])
    const api1 = out.skipped.find((s) => s.repo === 'acme/api')
    expect(api1?.reason).toContain('set `attempts.store: file`')
    expect(sh(root.bare.dir, 'rev-parse', 'topic')).not.toBe(
      sh(root.worker.dir, 'rev-parse', 'topic'),
    )
  })
})

describe("a run started with GIT_DIR set to the project root's .git", () => {
  /** A `gh` that lists what `gh` above lists now, without running git while the run goes on. */
  function listedNow(): CommandRunner {
    const api = rowsFor('acme/api')
    const own = rowsFor('acme/root')
    return listingGh((repo) => (repo === 'acme/api' ? api : own), { clone: 'acme/root' })
  }

  /** The verify command: what GIT_DIR it saw, and the repository git found from its directory. */
  const probe = (out: string): string =>
    `printf '%s\\n' "\${GIT_DIR-unset}" > '${out}'; git rev-parse --show-toplevel >> '${out}'`

  /** The project root's checked-out branch and its local branches, as git reports them. */
  const rootState = () => ({
    head: sh(root.worker.dir, 'symbolic-ref', 'HEAD'),
    branches: sh(
      root.worker.dir,
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      'refs/heads/',
    ),
    worktrees: worktreesOf(root.worker.dir),
  })

  /** Runs `update` with GIT_DIR exported to the project root's .git, and restores it after. */
  async function withRootGitDir(run: Run) {
    vi.stubEnv('GIT_DIR', join(root.worker.dir, '.git'))
    try {
      return await update(run)
    } finally {
      vi.unstubAllEnvs()
    }
  }

  test("a verify command in the project root's run worktree sees no GIT_DIR, and the root's branch does not move", async () => {
    rootIsTarget = true
    sh(root.worker.dir, 'checkout', '-q', '-b', 'topic')
    root.worker.commit('root topic', { 't.txt': 't\n' })
    sh(root.worker.dir, 'push', '-q', 'origin', 'topic')
    sh(root.worker.dir, 'checkout', '-q', 'main')
    root.worker.commit('root main moves', { 'm.txt': 'm\n' })
    sh(root.worker.dir, 'push', '-q', 'origin', 'main')
    const rootUrl = 'https://github.com/acme/root.git'
    sh(root.worker.dir, 'remote', 'set-url', 'origin', rootUrl)
    const viaBare: CommandRunner = {
      run: (argv, opts) =>
        git.run(
          argv[0] === 'fetch' || argv[0] === 'push'
            ? ['-c', `url.file://${root.bare.dir}.insteadOf=${rootUrl}`, ...argv]
            : argv,
          opts,
        ),
    }
    sh(root.worker.dir, 'fetch', '-q', root.bare.dir, '+refs/heads/*:refs/remotes/origin/*')
    const listed = listedNow()
    const before = rootState()
    const seen = join(scratch, 'seen.txt')
    const standalone = standalonePorts(undefined, root.worker.dir, 'origin', () => {}, { env })

    const out = await withRootGitDir({
      args: { repo: ['acme/root'] },
      runner: viaBare,
      gh: listed,
      ports: {
        locate: () => null,
        runVerb: standalone.runVerb,
        resolveVerifyVerbs: async () => [probe(seen)],
      },
    })

    expect(out.results.map((r) => [r.repo, r.status, r.pushed])).toEqual([
      ['acme/root', 'updated', true],
    ])
    const [gitDir, printed] = readFileSync(seen, 'utf8').trim().split('\n')
    // Printed by git, which writes `C:/x` on Windows.
    const top = normalize(printed!)
    expect(gitDir).toBe('unset')
    expect(top.startsWith(join(paths.worktrees, 'github.com', 'acme', 'root'))).toBe(true)
    expect(existsSync(join(root.worker.dir, '.pr-update'))).toBe(false)
    expect(rootState()).toEqual(before)
  })

  test("a verify command in a located target's run worktree sees no GIT_DIR, and no branch moves", async () => {
    const listed = listedNow()
    const before = rootState()
    const apiHead = sh(api.worker.dir, 'symbolic-ref', 'HEAD')
    const apiBranches = sh(
      api.worker.dir,
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      'refs/heads/',
    )
    const seen = join(scratch, 'seen.txt')
    const standalone = standalonePorts(undefined, root.worker.dir, 'origin', () => {}, { env })

    const out = await withRootGitDir({
      gh: listed,
      ports: { runVerb: standalone.runVerb, resolveVerifyVerbs: async () => [probe(seen)] },
    })

    expect(out.results.map((r) => [r.repo, r.status, r.pushed])).toEqual([
      ['acme/api', 'updated', true],
    ])
    const [gitDir, printed] = readFileSync(seen, 'utf8').trim().split('\n')
    // Printed by git, which writes `C:/x` on Windows.
    const top = normalize(printed!)
    expect(gitDir).toBe('unset')
    expect(top.startsWith(join(paths.worktrees, 'github.com', 'acme', 'api'))).toBe(true)
    expect(rootState()).toEqual(before)
    expect(sh(api.worker.dir, 'symbolic-ref', 'HEAD')).toBe(apiHead)
    expect(
      sh(api.worker.dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/'),
    ).toBe(apiBranches)
  })

  test("with git-ref, a located target's record lands on its own origin", async () => {
    verifyOk = false
    const listed = listedNow()
    const out = await withRootGitDir({ cfg: { attempts: { store: 'git-ref' } }, gh: listed })
    expect(out.results.map((r) => r.status)).toEqual(['failed'])
    expect(sh(api.bare.dir, 'for-each-ref', '--format=%(refname)', 'refs/pr-update/')).toMatch(
      /^refs\/pr-update\/attempts\//,
    )
    // ref-lease's local copy of the record is in the target's own repository too.
    expect(sh(api.worker.dir, 'for-each-ref', '--format=%(refname)', 'refs/pr-update/')).toMatch(
      /^refs\/pr-update\/attempts\//,
    )
    expect(sh(root.bare.dir, 'for-each-ref', 'refs/pr-update/')).toBe('')
    expect(sh(root.worker.dir, 'for-each-ref', 'refs/pr-update/')).toBe('')
  })
})

describe("errors from a target's own record and lease, during the run", () => {
  /** A store whose `call` throws `message`; the rest do nothing. */
  function throwing(call: 'recordFailure' | 'clear', message: string): AttemptStore {
    const fail = (): never => {
      throw new Error(message)
    }
    return {
      get: () => null,
      recordFailure: call === 'recordFailure' ? fail : () => {},
      clear: call === 'clear' ? fail : () => {},
      prune: () => {},
    }
  }
  const homeWith =
    (attempts: Record<string, AttemptStore>, lease?: Ports['lease']): Ports['targetHome'] =>
    (t) => ({
      worktrees: join(paths.worktrees, t.name),
      kept: join(paths.kept, t.name),
      ...(attempts[t.name] === undefined ? {} : { attempts: attempts[t.name] }),
      ...(lease === undefined || t.name !== 'api' ? {} : { lease }),
    })
  const both = { repo: ['acme/api', 'acme/web'] }

  test("recordFailure throwing on a target's last PR is reported on it, in JSON and text", async () => {
    verifyOk = false
    const out = await update({
      ports: { targetHome: homeWith({ api: throwing('recordFailure', 'refused') }) },
    })
    expect(out.results.map((r) => [r.repo, r.status, r.recordError])).toEqual([
      ['acme/api', 'failed', 'attempt record: refused'],
    ])
    expect(output.parse(out).results[0]!.recordError).toBe('attempt record: refused')
    expect(out.recordErrors).toBeUndefined()
    expect(renderUpdateText(out)).toContain('    record not saved: attempt record: refused\n')
  })

  test("recordFailure throwing mid-run skips the target's later PRs, and the next target is updated", async () => {
    web = behindRepo('web')
    apiPr2 = true
    sh(api.worker.dir, 'checkout', '-q', '-b', 'topic2', 'origin/main~1')
    api.worker.commit('topic2 work', { 'two.txt': '2\n' })
    sh(api.worker.dir, 'push', '-q', 'origin', 'topic2')
    sh(api.worker.dir, 'checkout', '-q', 'main')
    verifyOk = false
    const out = await update({
      args: both,
      ports: {
        locate: locateBoth,
        targetHome: homeWith({ api: throwing('recordFailure', 'refused') }),
      },
    })
    expect(out.results.map((r) => [r.repo, r.number, r.recordError])).toEqual([
      ['acme/api', 1, 'attempt record: refused'],
      ['acme/web', 1, undefined],
    ])
    expect(out.skipped).toContainEqual({
      repo: 'acme/api',
      number: 2,
      head: 'topic2',
      reason: 'attempt record: refused',
    })
  })

  test("a store that throws on a restack child's new key skips the child, before it runs", async () => {
    // PR 2, `topic2`, stacked on PR 1's `topic`.
    sh(api.worker.dir, 'checkout', '-q', '-b', 'topic2', 'origin/topic')
    api.worker.commit('topic2 work', { 'two.txt': '2\n' })
    sh(api.worker.dir, 'push', '-q', 'origin', 'topic2')
    sh(api.worker.dir, 'checkout', '-q', 'main')
    const stacked = listingGh(
      (repo) =>
        repo === 'acme/api'
          ? [
              ...rowsFor(repo),
              {
                ...prOf(api, 'acme/api', false),
                number: 2,
                url: 'https://github.com/acme/api/pull/2',
                baseRefName: 'topic',
                headRefName: 'topic2',
                headRefOid: api.worker.git.resolveRef('origin/topic2'),
              },
            ]
          : rowsFor(repo),
      { clone: 'acme/root' },
    )
    const topic = api.worker.git.resolveRef('origin/topic')
    // Only the child's key on its parent's new head fails.
    const attempts: AttemptStore = {
      get: (key) => {
        if (key.head === 'topic2' && key.baseOid !== topic) throw new Error('refused')
        return null
      },
      recordFailure: () => {},
      clear: () => {},
      prune: () => {},
    }
    const out = await update({
      args: { restack: true },
      cfg: { max_failed_attempts: 2 },
      gh: stacked,
      ports: { targetHome: homeWith({ api: attempts }) },
    })
    expect(out.results.map((r) => [r.number, r.status])).toEqual([[1, 'updated']])
    expect(out.skipped).toContainEqual({
      repo: 'acme/api',
      number: 2,
      head: 'topic2',
      reason: 'attempt record: refused',
    })
    // Shown once: as the skip's reason.
    expect(out.recordErrors).toBeUndefined()
    // Nothing was pushed to it.
    expect(sh(api.bare.dir, 'rev-parse', 'topic2')).toBe(sh(api.worker.dir, 'rev-parse', 'topic2'))
  })

  test('clear throwing mid-run is reported on the PR, and the next target is updated', async () => {
    web = behindRepo('web')
    const out = await update({
      args: both,
      ports: { locate: locateBoth, targetHome: homeWith({ api: throwing('clear', 'gone') }) },
    })
    expect(out.results.map((r) => [r.repo, r.status, r.recordError])).toEqual([
      ['acme/api', 'updated', 'attempt record: gone'],
      ['acme/web', 'updated', undefined],
    ])
  })

  test('a prune error no PR or skip shows is listed in recordErrors, in JSON and text', async () => {
    verifyOk = false
    const keep = { args: { keepFailed: true } }
    await update({ ...keep, ports: { targetHome: homeWith({}) } })
    const kept = JSON.parse(readFileSync(join(paths.kept, 'api', '1.json'), 'utf8')).path as string
    // Its only PR is skipped for its kept tree, but its store is still pruned, and that fails.
    const pruning: AttemptStore = {
      get: () => null,
      recordFailure: () => {},
      clear: () => {},
      prune: () => {
        throw new Error('prune refused')
      },
    }
    const out = await update({ ...keep, ports: { targetHome: homeWith({ api: pruning }) } })
    expect(out.results).toEqual([])
    expect(out.skipped.map((s) => s.reason)).toEqual([`failed worktree kept at ${kept}`])
    expect(out.recordErrors).toEqual([{ repo: 'acme/api', error: 'attempt record: prune refused' }])
    expect(output.parse(out).recordErrors).toEqual(out.recordErrors)
    expect(renderUpdateText(out)).toContain('! acme/api  attempt record: prune refused\n')
  })

  test("a target's own lease that throws skips its PR with the error, and the other target is updated", async () => {
    web = behindRepo('web')
    const refusing: Ports['lease'] = {
      acquire: () => {
        throw new Error('lease refused')
      },
    }
    const out = await update({
      args: both,
      ports: { locate: locateBoth, targetHome: homeWith({}, refusing) },
    })
    expect(out.results.map((r) => [r.repo, r.status])).toEqual([['acme/web', 'updated']])
    expect(out.skipped).toEqual([
      { repo: 'acme/api', number: 1, head: 'topic', reason: 'lease refused' },
    ])
  })
})

describe('whether a run made a worktree under the cache', () => {
  test('a located target whose every lease is refused still made its run worktree', async () => {
    const refusing: Ports['lease'] = {
      acquire: () => {
        throw new Error('lease refused')
      },
    }
    const out = await update({
      ports: {
        targetHome: (t) => ({
          worktrees: join(paths.worktrees, t.name),
          kept: join(paths.kept, t.name),
          lease: refusing,
        }),
      },
    })
    expect(out.results).toEqual([])
    expect(out.madeTargetWorktree).toBe(true)
    expect(output.parse(out).madeTargetWorktree).toBe(true)
    expect(touchedCache(out)).toBe(true)
  })

  test('a located target whose every PR is held back by a kept tree made none', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const out = await update({})
    expect(out.skipped.map((s) => s.reason)).toEqual([`failed worktree kept at ${keptTree()}`])
    expect(out.madeTargetWorktree).toBeUndefined()
    expect(touchedCache(out)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('a kept tree in a folder others can write to', () => {
  test('is not discarded, by --discard-kept or because its PR moved', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    const owner = join(paths.worktrees, 'github.com', 'acme')
    chmodSync(owner, 0o777)
    const why = `${owner} can be written by anyone; run \`chmod -R go-w ${paths.worktrees}\``
    try {
      const out = await update({ args: { discardKept: true } })
      expect(out.discarded ?? []).toEqual([])
      expect(out.keptRefused).toEqual([{ record: recordFile(), reason: why }])
      expect(existsSync(kept)).toBe(true)
      const retried = await update({ args: { retryFailed: true } })
      expect(retried.results).toEqual([])
      expect(retried.skipped.map((s) => s.reason)).toEqual([`kept worktree ${kept} stays: ${why}`])
      expect(existsSync(kept)).toBe(true)
    } finally {
      chmodSync(owner, 0o755)
    }
  })

  test("a failed restack child's kept tree is not replaced from such a folder", async () => {
    // PR 2, `topic2`, stacked on PR 1's `topic`; its verify fails, PR 1's passes.
    sh(api.worker.dir, 'checkout', '-q', '-b', 'topic2', 'origin/topic')
    api.worker.commit('topic2 work', { 'two.txt': '2\n' })
    sh(api.worker.dir, 'push', '-q', 'origin', 'topic2')
    sh(api.worker.dir, 'checkout', '-q', 'main')
    const stacked = listingGh(
      (repo) =>
        repo === 'acme/api'
          ? [
              ...rowsFor(repo),
              {
                ...prOf(api, 'acme/api', false),
                number: 2,
                url: 'https://github.com/acme/api/pull/2',
                baseRefName: 'topic',
                headRefName: 'topic2',
                headRefOid: api.worker.git.resolveRef('origin/topic2'),
              },
            ]
          : rowsFor(repo),
      { clone: 'acme/root' },
    )
    const runVerb: Ports['runVerb'] = (_verb, cwd) =>
      existsSync(join(cwd, 'two.txt'))
        ? { exitCode: 3, stdout: '', stderr: 'FAIL widget\n' }
        : { exitCode: 0, stdout: '', stderr: '' }
    const run = () =>
      update({ args: { restack: true, keepFailed: true }, gh: stacked, ports: { runVerb } })
    const first = await run()
    expect(first.results.map((r) => [r.number, r.status])).toEqual([
      [1, 'updated'],
      [2, 'failed'],
    ])
    const kept = keptTree(2)
    const builtFirst = sh(kept, 'rev-parse', 'HEAD')
    api.worker.commit('main moves again', { 'more.txt': 'x\n' })
    sh(api.worker.dir, 'push', '-q', 'origin', 'main')
    const owner = join(paths.worktrees, 'github.com', 'acme')
    chmodSync(owner, 0o777)
    try {
      const second = await run()
      const child = second.results.find((r) => r.number === 2)
      expect(child?.status).toBe('failed')
      expect(child?.keepError).toContain(`${owner} can be written by anyone`)
      expect(sh(kept, 'rev-parse', 'HEAD')).toBe(builtFirst)
    } finally {
      chmodSync(owner, 0o755)
    }
  })
})

describe('a kept tree, round 2', () => {
  test('--retry-failed discards a kept tree, whatever is in it (ownership contract)', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    writeFileSync(join(kept, 'fix.txt'), 'half a fix\n')
    const out = await update({ args: { keepFailed: true, retryFailed: true } })
    expect(out.results.map((r) => r.status)).toEqual(['failed'])
    expect(out.discarded).toEqual([kept])
    expect(existsSync(join(kept, 'fix.txt'))).toBe(false)
  })

  test('a record whose path names its folder another way is still its own', async () => {
    verifyOk = false
    await update({ args: { keepFailed: true } })
    const kept = keptTree()
    const link = join(scratch, 'trees-link')
    symlinkSync(dirname(kept), link)
    const linked = join(link, basename(kept))
    const record = JSON.parse(readFileSync(recordFile(), 'utf8'))
    writeFileSync(recordFile(), JSON.stringify({ ...record, path: linked }))
    expect((await update()).skipped.map((s) => s.reason)).toEqual([
      `failed worktree kept at ${linked}`,
    ])
    // The same name in another folder is not.
    const elsewhere = join(scratch, 'elsewhere', basename(kept))
    mkdirSync(elsewhere, { recursive: true })
    writeFileSync(recordFile(), JSON.stringify({ ...record, path: elsewhere }))
    expect((await update({ args: { discardKept: true } })).discarded ?? []).toEqual([])
    expect(existsSync(elsewhere)).toBe(true)
  })
})

describe("git's rerere, by where a target is served from", () => {
  /** acme/api's `topic` and `main` both change `shared.txt`: a conflict the resolver claims. */
  function conflicting(): void {
    const w = api.worker
    w.git.checkout('topic')
    w.commit('topic changes shared', { 'shared.txt': 'topic\n' })
    w.git.push('origin', 'topic')
    w.git.checkout('main')
    w.commit('main changes shared', { 'shared.txt': 'main\n' })
    w.git.push('origin', 'main')
  }
  const cfg = { resolvers: [{ paths: ['shared.txt'], run: 'regen' }] }
  const rrCache = (): string => join(api.worker.dir, '.git', 'rr-cache')

  test('a located checkout: nothing is recorded, and no rr-cache is made', async () => {
    conflicting()
    const out = await update({ cfg })
    expect(out.results.map((r) => [r.status, r.pushed])).toEqual([['updated', true]])
    expect(existsSync(rrCache())).toBe(false)
  })

  test('a managed clone: the resolution is recorded for the run, and gone at its end', async () => {
    conflicting()
    let during: string[] = []
    const out = await update({
      cfg: { ...cfg, verify: 'check' },
      source: 'clone',
      ports: {
        runVerb: () => {
          during = existsSync(rrCache()) ? readdirSync(rrCache()) : []
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      },
    })
    expect(out.results.map((r) => [r.status, r.pushed])).toEqual([['updated', true]])
    expect(during).toHaveLength(1)
    expect(existsSync(rrCache())).toBe(false)
  })

  test('a managed clone with pr_update.rerere: false: nothing is recorded', async () => {
    conflicting()
    const out = await update({ cfg: { ...cfg, rerere: false }, source: 'clone' })
    expect(out.results.map((r) => [r.status, r.pushed])).toEqual([['updated', true]])
    expect(existsSync(rrCache())).toBe(false)
  })
})
