/**
 * `runUpdate` without blocking the host: a timer fires while a verb and git run, two runs
 * overlap, and `jobs` updates several repositories at once. Real git, a fake `gh`.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { captureContext } from '@osdlc/cli-tool'
import {
  spawnRunner,
  spawnRunnerAsync,
  type AsyncCommandRunner,
  type CommandResult,
  type CommandRunner,
} from '@osdlc/command-seam'
import { overlayPath } from '@osdlc/config-layers'
import { osdlcDirs } from '@osdlc/ecosystem'
import { IDENTITY, makeBareAndWorker } from '@osdlc/typed-git/testing'

import { PR_UPDATE_CONFIG_FILE, main } from '../src/cli.ts'
import { prUpdateStandaloneSchema } from '../src/config.ts'
import { standalonePorts } from '../src/defaults.ts'
import { prUpdatePaths } from '../src/machine.ts'
import type { UpdatePorts } from '../src/ports.ts'
import {
  input,
  renderUpdateText,
  runUpdate,
  type UpdateArgs,
  type UpdateEnv,
} from '../src/update.ts'
import { allToolsInstalled, isolatedEnv, listingGh } from './support.ts'
import { forwarded } from './support-signal.ts'

/** The argv of every run of a `spawnRunnerAsync('git')` made after import, as the CLI makes one. */
const asyncGitRuns = vi.hoisted(() => [] as string[][])
/** Whether the process has a terminal, as `@osdlc/cli-tool` answers. */
const terminal = vi.hoisted(() => ({ there: false }))

vi.mock('@osdlc/command-seam', async (original) => {
  const actual = await (await import('./support-signal.ts')).mockForwarding(original)
  return {
    ...actual,
    spawnRunnerAsync: ((bin: string, opts?: never) => {
      const runner = actual.spawnRunnerAsync(bin, opts)
      if (bin !== 'git') return runner
      return {
        ...runner,
        run: (argv: string[], runOpts: never) => {
          asyncGitRuns.push(argv)
          return runner.run(argv, runOpts)
        },
      }
    }) as typeof actual.spawnRunnerAsync,
  }
})
vi.mock('@osdlc/cli-tool', async (original) => {
  const actual = await original<typeof import('@osdlc/cli-tool')>()
  return { ...actual, canPrompt: () => terminal.there || actual.canPrompt() }
})

const real = spawnRunner('git')
/** git with the fixtures' identity. */
const git: CommandRunner = {
  run: (argv, opts) => real.run(argv, { ...opts, env: { ...IDENTITY, ...opts?.env } }),
}
const realAsync = spawnRunnerAsync('git')
const gitAsync: AsyncCommandRunner = {
  run: (argv, opts) => realAsync.run(argv, { ...opts, env: { ...IDENTITY, ...opts.env } }),
}
const OK: CommandResult = { exitCode: 0, stdout: '', stderr: '' }

type Fixture = ReturnType<typeof makeBareAndWorker>

let scratch: string
let root: Fixture
let repos: Record<string, Fixture>
let env: Record<string, string>

/** A bare origin and a checkout of it, whose `topic` is one commit behind `main`. */
function behindRepo(name: string): Fixture {
  const fx = makeBareAndWorker({ initialBranch: 'main', parent: join(scratch, name) })
  fx.worker.commit('initial', { 'shared.txt': 'base\n' })
  fx.worker.git.push('origin', 'main')
  fx.worker.git.checkout('main', { branch: 'topic' })
  fx.worker.commit('topic work', { 'topic.txt': 'topic\n' })
  fx.worker.git.push('origin', 'topic')
  fx.worker.git.checkout('main')
  fx.worker.commit('main moves', { 'main.txt': 'main\n' })
  fx.worker.git.push('origin', 'main')
  fx.worker.git.fetch('origin')
  return fx
}

/** Give `repo` a PR 2 from `second`, beside PR 1 and as far behind `main`. */
function secondPr(repo: string): void {
  const { worker } = repos[repo]!
  worker.git.checkout('origin/main~1', { branch: 'second' })
  worker.commit('second work', { 'second.txt': 'second\n' })
  worker.git.push('origin', 'second')
  worker.git.checkout('main')
  worker.git.fetch('origin')
}

/** A `gh` run in a clone of `clone`, listing a PR for each of a repository's pushed branches. */
const ghOf = (clone: string): CommandRunner =>
  listingGh(
    (repo) => {
      const fx = repos[repo]
      if (fx === undefined) return []
      return ['topic', 'second'].flatMap((head, i) => {
        const headRefOid = fx.worker.git.resolveRef(`origin/${head}`)
        return headRefOid === null
          ? []
          : [
              {
                number: i + 1,
                state: 'OPEN',
                title: head,
                url: `https://github.com/${repo}/pull/${i + 1}`,
                baseRefName: 'main',
                headRefName: head,
                headRefOid,
              },
            ]
      })
    },
    { clone },
  )
const gh = ghOf('acme/root')

function update(
  args: Partial<UpdateArgs>,
  ports: Partial<UpdatePorts> = {},
  more: Partial<UpdateEnv> & { config?: Record<string, unknown> } = {},
) {
  const { config, ...over } = more
  const cfg = prUpdateStandaloneSchema.parse({ verify: 'check', ...config })
  return runUpdate(input.parse({ noFetch: true, apply: true, ...args }), {
    projectRoot: root.worker.dir,
    dryRun: false,
    git,
    gitAsync,
    gh,
    cfg,
    ports: {
      ...standalonePorts(cfg, root.worker.dir, 'origin', () => {}, { git, env }),
      locate: (repo) => ({ path: repos[repo]!.worker.dir, source: 'located', remote: 'origin' }),
      // The verb is the repository's name, so a fake `runVerb` knows whose it is.
      resolveVerifyVerbs: async ({ repo }) => [repo],
      runVerb: () => OK,
      ...ports,
    },
    ...over,
  })
}

/** A verb that waits until `count` calls are under way, or 5 s, and what was seen. */
function meeting(count: number) {
  const seen = { live: 0, most: 0, order: [] as string[] }
  let open = (): void => {}
  const met = new Promise<void>((done) => (open = done))
  const runVerb = async (verb: string): Promise<CommandResult> => {
    seen.order.push(verb)
    seen.live += 1
    seen.most = Math.max(seen.most, seen.live)
    if (seen.live >= count) open()
    await Promise.race([met, sleep(5000, undefined, { ref: false })])
    seen.live -= 1
    return OK
  }
  return { seen, runVerb }
}

/** `gitAsync`, and how many run worktrees it was asked to add. */
function countingAdds() {
  const runner: AsyncCommandRunner = {
    run: (argv, opts) => {
      if (argv.includes('worktree') && argv.includes('add')) adds.count += 1
      return gitAsync.run(argv, opts)
    },
  }
  const adds = { count: 0, runner }
  return adds
}

const outcomes = (out: Awaited<ReturnType<typeof runUpdate>>) =>
  out.results.map((r) => [r.repo, r.status, r.pushed])

/** The run worktrees left under pr-update's cache directory for `repo`. */
function left(repo: string): string[] {
  const dir = join(prUpdatePaths(osdlcDirs({ env })).worktrees, 'github.com', ...repo.split('/'))
  return existsSync(dir) ? readdirSync(dir) : []
}

beforeEach(() => {
  scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'pr-update-async-')))
  root = makeBareAndWorker({ initialBranch: 'main', parent: join(scratch, 'root') })
  root.worker.commit('init', { 'r.txt': 'r\n' })
  repos = { 'acme/api': behindRepo('api'), 'acme/web': behindRepo('web') }
  env = isolatedEnv(join(scratch, 'env'))
})
afterEach(() => {
  forwarded.signal = undefined
  terminal.there = false
  vi.unstubAllEnvs()
  rmSync(scratch, { recursive: true, force: true })
})

describe('a host that shares its event loop', () => {
  test('its timer fires while the standalone runVerb runs a slow verb', async () => {
    const { runVerb } = standalonePorts()
    let ticks = 0
    let during = 0
    const timer = setInterval(() => (ticks += 1), 20)
    try {
      const out = await update(
        { repo: ['acme/api'] },
        {
          resolveVerifyVerbs: async () => ['sleep 1'],
          runVerb: async (verb, cwd) => {
            const before = ticks
            const res = await runVerb(verb, cwd)
            during = ticks - before
            return res
          },
        },
      )
      expect(outcomes(out)).toEqual([['acme/api', 'updated', true]])
    } finally {
      clearInterval(timer)
    }
    // 50 at best; a loaded machine fires fewer, a blocked loop none.
    expect(during).toBeGreaterThan(5)
  })

  test("a PR's git steps run on gitAsync, the push included, and without it on git", async () => {
    const seen: string[] = []
    const spy: AsyncCommandRunner = {
      run: (argv, opts) => {
        seen.push(argv.find((a) => ['worktree', 'rebase', 'push'].includes(a)) ?? '')
        return gitAsync.run(argv, opts)
      },
    }
    const out = await update({ repo: ['acme/api'] }, {}, { gitAsync: spy })
    expect(outcomes(out)).toEqual([['acme/api', 'updated', true]])
    expect(seen).toEqual(expect.arrayContaining(['worktree', 'rebase', 'push']))

    const pushes: string[][] = []
    const sync: CommandRunner = {
      run: (argv, opts) => {
        if (argv.includes('push')) pushes.push(argv)
        return git.run(argv, opts)
      },
    }
    const plain = await update({ repo: ['acme/web'] }, {}, { git: sync, gitAsync: undefined })
    expect(outcomes(plain)).toEqual([['acme/web', 'updated', true]])
    expect(pushes).toHaveLength(1)
  })

  test('two runs on different repositories overlap under Promise.all', async () => {
    const { seen, runVerb } = meeting(2)
    const outs = await Promise.all(
      ['acme/api', 'acme/web'].map((repo) => update({ repo: [repo] }, { runVerb })),
    )
    expect(seen.most).toBe(2)
    expect(outs.map(outcomes)).toEqual([
      [['acme/api', 'updated', true]],
      [['acme/web', 'updated', true]],
    ])
  })

  test('locate may return a promise, asked about one target at a time', async () => {
    let asking = 0
    const out = await update(
      { repo: ['acme/api', 'acme/web'] },
      {
        locate: async (repo) => {
          asking += 1
          expect(asking).toBe(1)
          await sleep(5)
          asking -= 1
          return repo === 'acme/api' ? repos[repo]!.worker.dir : null
        },
      },
    )
    expect(outcomes(out)).toEqual([['acme/api', 'updated', true]])
    expect(out.repos.map((r) => [r.repo, r.checkout?.source ?? null])).toEqual([
      ['acme/api', 'located'],
      ['acme/web', null],
    ])
  })

  test('a generator may return a promise', async () => {
    const fx = repos['acme/api']!
    fx.worker.git.checkout('topic')
    fx.worker.commit('topic gen', { 'gen.txt': 'topic\n' })
    fx.worker.git.push('origin', 'topic')
    fx.worker.git.checkout('main')
    fx.worker.commit('main gen', { 'gen.txt': 'main\n' })
    fx.worker.git.push('origin', 'main')
    fx.worker.git.fetch('origin')
    const failing = (exitCode: number) => ({
      generators: [
        {
          name: 'gen',
          claims: (path: string) => path === 'gen.txt',
          run: async () => {
            await sleep(5)
            return { exitCode, stdout: '', stderr: 'no gen' }
          },
        },
      ],
    })
    const args = { repo: ['acme/api'], apply: false }
    expect((await update(args, failing(1))).results[0]!.detail).toBe(
      'generator `gen` failed: no gen',
    )
    expect((await update(args, failing(0))).results[0]!.status).toBe('updated')
  })
})

describe('jobs', () => {
  const both = { repo: ['acme/api', 'acme/web'] }

  test('2 updates two repositories at once, reported in --repo order', async () => {
    const { seen, runVerb } = meeting(2)
    const out = await update(
      { ...both, jobs: 2 },
      {
        runVerb: async (verb) => {
          const res = await runVerb(verb)
          // The first repository finishes last.
          if (verb === 'acme/api') await sleep(300)
          return res
        },
      },
    )
    expect(seen.most).toBe(2)
    expect(outcomes(out)).toEqual([
      ['acme/api', 'updated', true],
      ['acme/web', 'updated', true],
    ])
    expect(renderUpdateText(out).split('\n')[0]).toContain('acme/api#1')
    expect([...left('acme/api'), ...left('acme/web')]).toEqual([])
  })

  test('never goes over the count, and pr_update.jobs is the default', async () => {
    repos['acme/ops'] = behindRepo('ops')
    let live = 0
    let most = 0
    const out = await update(
      { repo: [...both.repo, 'acme/ops'] },
      {
        // Held on a timer, so a third repository let through would be seen beside the others.
        runVerb: async () => {
          live += 1
          most = Math.max(most, live)
          await sleep(500)
          live -= 1
          return OK
        },
      },
      { config: { jobs: 2 } },
    )
    expect(most).toBe(2)
    expect(out.counts.updated).toBe(3)
  })

  test.each([
    ['by default', {}],
    ['under confirmPush, whatever jobs says', { jobs: 2, confirmPush: true }],
  ])('is 1 %s', async (_name, args) => {
    let live = 0
    let most = 0
    const out = await update(
      { ...both, ...args },
      {
        confirmPush: () => true,
        runVerb: async () => {
          live += 1
          most = Math.max(most, live)
          await sleep(100)
          live -= 1
          return OK
        },
      },
    )
    expect(most).toBe(1)
    expect(out.counts.updated).toBe(2)
  })

  test("one repository's error ends the run once the others under way have cleaned up", async () => {
    repos['acme/ops'] = behindRepo('ops')
    secondPr('acme/web')
    const asked: string[] = []
    let webDone = false
    const run = update(
      { repo: [...both.repo, 'acme/ops'], jobs: 2 },
      {
        runVerb: async (verb) => {
          asked.push(verb)
          if (verb === 'acme/api') throw new Error('host broke')
          await sleep(300)
          webDone = true
          return OK
        },
      },
    )
    await expect(run).rejects.toThrow('host broke')
    expect(webDone).toBe(true)
    expect(asked.sort()).toEqual(['acme/api', 'acme/web'])
    expect([...left('acme/api'), ...left('acme/web')]).toEqual([])
  })

  test('a signal starts no further PR in any repository, and those under way finish', async () => {
    repos['acme/ops'] = behindRepo('ops')
    secondPr('acme/api')
    secondPr('acme/web')
    const { seen, runVerb } = meeting(2)
    const adds = countingAdds()
    const out = await update(
      { repo: [...both.repo, 'acme/ops'], jobs: 2 },
      {
        runVerb: async (verb) => {
          const res = await runVerb(verb)
          forwarded.signal = 'SIGTERM'
          // The first repository finishes last, and its skip is still listed first.
          if (verb === 'acme/api') await sleep(300)
          return res
        },
      },
      { gitAsync: adds.runner },
    )
    // None for acme/ops, whose turn had not come.
    expect(adds.count).toBe(2)
    expect([...seen.order].sort()).toEqual(both.repo)
    expect(out.results.map((r) => [r.repo, r.number, r.status])).toEqual([
      ['acme/api', 1, 'updated'],
      ['acme/web', 1, 'updated'],
    ])
    const reason = 'not updated: the run was stopped by SIGTERM'
    expect(out.skipped).toEqual([
      { repo: 'acme/api', number: 2, head: 'second', reason },
      { repo: 'acme/web', number: 2, head: 'second', reason },
      { repo: 'acme/ops', number: 1, head: 'topic', reason },
    ])
    expect(['acme/api', 'acme/web', 'acme/ops'].flatMap(left)).toEqual([])
  })

  test('repositories served from one checkout go one after another, beside the others', async () => {
    // A fork's checkout that serves its upstream too: one git directory, two repositories.
    repos['me/api'] = repos['acme/api']!
    secondPr('acme/api')
    const { seen, runVerb } = meeting(2)
    const sharing = { live: 0, most: 0 }
    const out = await update(
      { repo: ['acme/api', 'me/api', 'acme/web'], jobs: 3, apply: false },
      {
        runVerb: async (verb) => {
          if (verb === 'acme/web') return runVerb(verb)
          sharing.live += 1
          sharing.most = Math.max(sharing.most, sharing.live)
          const res = await runVerb(verb)
          await sleep(100)
          sharing.live -= 1
          return res
        },
      },
    )
    expect(sharing.most).toBe(1)
    expect(seen.most).toBe(2)
    expect(out.results.map((r) => [r.repo, r.number, r.status])).toEqual([
      ['acme/api', 1, 'updated'],
      ['acme/api', 2, 'updated'],
      ['me/api', 1, 'updated'],
      ['me/api', 2, 'updated'],
      ['acme/web', 1, 'updated'],
    ])
  })

  test('an error elsewhere keeps the next repository of the same checkout from starting', async () => {
    repos['me/api'] = repos['acme/api']!
    const { seen, runVerb } = meeting(2)
    const adds = countingAdds()
    const run = update(
      { repo: ['acme/api', 'me/api', 'acme/web'], jobs: 2, apply: false },
      {
        runVerb: async (verb) => {
          await runVerb(verb)
          if (verb === 'acme/web') throw new Error('host broke')
          await sleep(300)
          return OK
        },
      },
      { gitAsync: adds.runner },
    )
    await expect(run).rejects.toThrow('host broke')
    expect([...seen.order].sort()).toEqual(['acme/api', 'acme/web'])
    // None for me/api.
    expect(adds.count).toBe(2)
  })

  test('a config built without the schema, so without jobs, updates one at a time', async () => {
    const cfg = prUpdateStandaloneSchema.parse({ verify: 'none' })
    const { jobs: _jobs, ...bare } = cfg
    const out = await update(both, {}, { cfg: bare as typeof cfg })
    expect(out.counts.updated).toBe(2)
  })
})

describe('update --jobs', () => {
  beforeEach(() => {
    // The CLI checks that the project root's remote names a repository.
    root.worker.git.raw(['remote', 'set-url', 'origin', 'https://github.com/acme/root.git'])
  })

  const configured = (yaml: string) =>
    writeFileSync(join(root.worker.dir, overlayPath(PR_UPDATE_CONFIG_FILE.name)), yaml)

  const cli = async (...argv: string[]) => {
    const ctx = captureContext({ cwd: root.worker.dir, env })
    const code = await main(['update', ...argv], ctx, { gh, git, which: allToolsInstalled })
    return { code, err: ctx.io.err }
  }

  test.each(['0', '-1', 'two', '1.5'])('refuses %s as a usage error', async (n) => {
    const { code, err } = await cli(`--jobs=${n}`)
    expect(code).toBe(2)
    expect(err).toContain('--jobs must be')
  })

  test('--confirm-push makes it 1, with a note', async () => {
    const { err } = await cli('--jobs', '3', '--confirm-push', '--apply', '--no-fetch')
    expect(err).toContain('jobs: 1, not 3: --confirm-push needs the terminal')
    const plain = await cli('--jobs', '3', '--no-fetch')
    expect(plain.code).toBe(0)
    expect(plain.err).not.toContain('jobs:')
    const refused = await cli('--jobs', '3', '--confirm-push', '--no-fetch')
    expect(refused.err).toContain('--confirm-push needs --apply')
    expect(refused.err).not.toContain('jobs:')
  })

  test('pr_update.jobs in the config file is the count, and --jobs beats it', async () => {
    configured('pr_update:\n  jobs: 4\n')
    const { err } = await cli('--confirm-push', '--apply', '--no-fetch')
    expect(err).toContain('jobs: 1, not 4: --confirm-push needs the terminal')
    const flag = await cli('--confirm-push', '--apply', '--no-fetch', '--jobs', '1')
    expect(flag.err).not.toContain('jobs:')
  })

  test('an interactive repair makes it 1, with a note', async () => {
    configured('pr_update:\n  jobs: 2\n  repair:\n    agent: claude\n    mode: interactive\n')
    terminal.there = true
    const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    try {
      const { err } = await cli('--apply', '--no-fetch')
      expect(err).toContain('jobs: 1, not 2: repair mode interactive needs the terminal')
    } finally {
      if (tty === undefined) delete (process.stdout as { isTTY?: boolean }).isTTY
      else Object.defineProperty(process.stdout, 'isTTY', tty)
    }
  })

  test("with no git runner given, a PR's git steps run on an async one", async () => {
    for (const [name, value] of Object.entries(IDENTITY)) vi.stubEnv(name, value)
    const { dir, git: api } = repos['acme/api']!.worker
    api.raw(['remote', 'set-url', 'origin', 'https://github.com/acme/api.git'])
    asyncGitRuns.length = 0
    const ctx = captureContext({ cwd: dir, env })
    const argv = ['update', '--no-fetch', '--output', 'json']
    expect(await main(argv, ctx, { gh: ghOf('acme/api'), which: allToolsInstalled })).toBe(0)
    expect(JSON.parse(ctx.io.out)).toMatchObject({ counts: { updated: 1 } })
    const ran = asyncGitRuns.flat()
    expect(ran).toEqual(expect.arrayContaining(['worktree', 'rebase']))
  })
})
