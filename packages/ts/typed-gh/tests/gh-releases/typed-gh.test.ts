/**
 * Every call of `Gh` and `AsyncGh`, run with each gh release the library
 * supports against the fake GitHub API, gives the same result.
 *
 * Opt-in, as it downloads the releases: `pnpm run test:gh-releases` (that is
 * `vitest run --mode gh-releases`). See this package's README, "Which gh
 * releases".
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  spawnRunner,
  spawnRunnerAsync,
  withDefaults,
  type AsyncCommandRunner,
  type CommandRunner,
} from '@osdlc/command-seam'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AsyncGh, fromTarget, Gh } from '../../src/index.ts'
import { CLONE_HOST, makeClone, startFakeGithubProcess, type FakeGithubProcess } from './harness.ts'
import { CURRENT, GH_RELEASES, ghRelease, releasesUnavailable } from './releases.ts'
import { READS, WRITES, type Scenario } from './scenarios.ts'

/** What one release gave: each step's answer by name, and the fake's data after the writes. */
type Answers = Record<string, unknown>

const unavailable = releasesUnavailable()

/** The steps that only make calls about the clone's repository through `gh api`. */
const CLONE_CALLS = new Set([
  'api',
  'prActivity',
  'prReviewThreads',
  'prView 7',
  'createReview',
  'issueCommentEdit',
])

const OWNER =
  'query($owner: String!) { repository(owner: $owner, name: "widgets") { nameWithOwner } }'

/** A step's answer, or what it threw, as plain data. */
async function answer(step: Scenario, gh: Gh): Promise<unknown> {
  try {
    const value = await step.run(gh)
    return value === undefined ? 'done' : value
  } catch (error) {
    const failure = (error as { failure?: { kind: string; message: string } }).failure
    if (failure !== undefined) return { failure: failure.kind, message: failure.message }
    return { threw: (error as Error).name, message: (error as Error).message }
  }
}

/** What the writes changed: the pull requests, labels and issue they touched. */
function changed(world: unknown): unknown {
  const w = world as {
    repos: {
      name: string
      labels: unknown[]
      issues: { number: number; labels: string[] }[]
      pulls: {
        number: number
        state: string
        isDraft: boolean
        title: string
        body: string
        log: string[]
        isInMergeQueue: boolean
        comments: { body: string }[]
        reviews: { body: string; comments: unknown[] }[]
      }[]
    }[]
  }
  const pulls = (name: string, numbers: number[]) =>
    w.repos
      .find((r) => r.name === name)!
      .pulls.filter((p) => numbers.includes(p.number) || p.number >= 240)
      .map((p) => ({
        number: p.number,
        state: p.state,
        isDraft: p.isDraft,
        title: p.title,
        body: p.body,
        log: p.log,
        isInMergeQueue: p.isInMergeQueue,
        comments: p.comments.map((c) => c.body),
        reviews: p.reviews.map((r) => `${r.body} (${r.comments.length})`),
      }))
  const widgets = w.repos.find((r) => r.name === 'widgets')!
  return {
    widgets: pulls('widgets', [7, 9, 10, 12, 13, 16, 17, 18, 19]),
    queued: pulls('queued', [1]),
    labels: widgets.labels,
    issue1: widgets.issues.find((i) => i.number === 1)!.labels,
  }
}

describe.skipIf(unavailable !== undefined)('every gh release', () => {
  let fake: FakeGithubProcess
  let cwd: string
  let clone: string
  const binaries = new Map<string, string>()
  const answers = new Map<string, Answers>()

  beforeAll(async () => {
    for (const version of GH_RELEASES) binaries.set(version, await ghRelease(version))
    fake = await startFakeGithubProcess()
    // Not a clone: every call names its repository. `clone` is one, of the
    // same repository, on the fake's clone host.
    cwd = mkdtempSync(join(tmpdir(), 'typed-gh-releases-'))
    clone = join(cwd, 'widgets')
    makeClone(clone, 'acme/widgets')
  }, 600_000)

  afterAll(async () => {
    await fake?.stop()
    if (cwd !== undefined) rmSync(cwd, { recursive: true, force: true })
  })

  /** Every step with `gh`, from fresh data, and what the writes changed. */
  async function runAll(gh: Gh): Promise<Answers> {
    await fake.reset()
    const out: Answers = {}
    for (const step of [...READS, ...WRITES]) out[step.name] = await answer(step, gh)
    out['changed'] = changed(await fake.world())
    return withoutPort(out)
  }

  /**
   * `answers` with the fake's host, whose port changes from run to run, as
   * `HOST`, and its clone host too.
   */
  function withoutPort(answers: Answers): Answers {
    const text = JSON.stringify(answers)
      .replaceAll(fake.host, 'HOST')
      .replaceAll(CLONE_HOST, 'HOST')
    return JSON.parse(text) as Answers
  }

  for (const version of GH_RELEASES) {
    it(`gh ${version}: Gh and AsyncGh give the same answers`, async () => {
      const binary = binaries.get(version)!
      const runner: CommandRunner = withDefaults(spawnRunner(binary), { env: fake.env })
      const asyncRunner: AsyncCommandRunner = withDefaults(spawnRunnerAsync(binary), {
        env: fake.env,
      })
      const sync = await runAll(new Gh(cwd, { repo: 'acme/widgets', runner }))
      const viaAsync = await runAll(
        new AsyncGh(cwd, { repo: 'acme/widgets', runner: asyncRunner }) as unknown as Gh,
      )
      expect(viaAsync).toEqual(sync)
      answers.set(version, sync)
    })
  }

  for (const version of GH_RELEASES) {
    it(`gh ${version}: in a clone, the answers it gives with the repository named`, async () => {
      const runner = withDefaults(spawnRunner(binaries.get(version)!), { env: fake.cloneEnv })
      expect(await runAll(new Gh(clone, { runner }))).toEqual(answers.get(version))
    })
  }

  for (const version of GH_RELEASES) {
    it(`gh ${version}: in a clone with no GH_HOST, calls about it go to its host`, async () => {
      // gh's default host is then github.com, which the test's proxy refuses.
      const runner = withDefaults(spawnRunner(binaries.get(version)!), {
        env: { ...fake.cloneEnv, GH_HOST: undefined },
      })
      const gh = new Gh(clone, { runner })
      await fake.reset()
      const out: Answers = {}
      for (const step of [...READS, ...WRITES]) {
        if (CLONE_CALLS.has(step.name)) out[step.name] = await answer(step, gh)
      }
      expect(Object.keys(out)).toHaveLength(CLONE_CALLS.size)
      const named = { ...answers.get(version)! }
      // The fake numbers what is written, and fewer writes came before this one.
      const review = String(out['createReview'])
      expect(review).toMatch(/#pullrequestreview-\d+$/)
      delete out['createReview']
      expect(withoutPort(out)).toEqual(
        Object.fromEntries(Object.keys(out).map((name) => [name, named[name]])),
      )
      expect(gh.graphql(OWNER, { owner: fromTarget('owner') })).toEqual([
        { repository: { nameWithOwner: 'acme/widgets' } },
      ])
    })
  }

  for (const version of GH_RELEASES) {
    it(`gh ${version}: with the host named, the answers it gives with gh's default host`, async () => {
      // `GH_HOST` names a host that does not exist, so a call that dropped
      // the target's host would fail. The fake's host has a port, which
      // `gh api --hostname` refuses.
      const runner = withDefaults(spawnRunner(binaries.get(version)!), {
        env: { ...fake.env, GH_HOST: 'nowhere.invalid' },
      })
      const gh = new Gh(cwd, { repo: 'acme/widgets', hostname: fake.host, runner })
      expect(await runAll(gh)).toEqual(answers.get(version))
    })
  }

  it.each(GH_RELEASES.filter((v) => v !== CURRENT))(
    'gh %s gives the answers the current release gives',
    (version) => {
      expect(answers.get(version)).toEqual(answers.get(CURRENT))
    },
  )

  it('the answers are the ones expected', () => {
    expect(answers.get(CURRENT)).toMatchSnapshot()
  })
})
