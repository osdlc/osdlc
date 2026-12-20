/**
 * Every call of `GithubCodeHost`, run with each gh release `@osdlc/typed-gh`
 * supports against its fake GitHub API, gives the same result.
 *
 * The fake, its data and the release cache are `@osdlc/typed-gh`'s
 * (`packages/ts/typed-gh/tests/gh-releases/`). The calls run in a clone of
 * the fake's `acme/widgets`, as the adapter always does.
 *
 * Opt-in, as it downloads the releases: `pnpm run test:gh-releases` (that is
 * `vitest run --mode gh-releases`). See this package's README, "Runtime and
 * platform".
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnRunner, withDefaults } from '@osdlc/command-seam'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GithubCodeHost } from '../../src/github.ts'
import {
  CLONE_HOST,
  makeClone,
  startFakeGithubProcess,
  type FakeGithubProcess,
} from '../../../typed-gh/tests/gh-releases/harness.ts'
import {
  CURRENT,
  GH_RELEASES,
  ghRelease,
  releasesUnavailable,
} from '../../../typed-gh/tests/gh-releases/releases.ts'

/** One call, and what to keep of its answer. */
interface Step {
  name: string
  run(host: GithubCodeHost, earlier: Answers): unknown
}

/** What one release gave: each step's answer by name, and the fake's data after the writes. */
type Answers = Record<string, unknown>

/** A `Result`'s value, or its failure's kind and message. */
function settled(result: { ok: true; value: unknown } | { ok: false; error: unknown }): unknown {
  if (result.ok) return result.value
  const error = result.error as { kind: string; message: string }
  return { failure: error.kind, message: error.message }
}

const READS: readonly Step[] = [
  { name: 'listPrs', run: (host) => settled(host.listPrs({})) },
  { name: 'listPrs all, 5', run: (host) => settled(host.listPrs({ state: 'all', limit: 5 })) },
  {
    name: 'listPrs closed, past one page',
    run: (host) => {
      const r = host.listPrs({ state: 'closed', limit: 130 })
      return r.ok ? { count: r.value.length, last: r.value.at(-1) } : settled(r)
    },
  },
  { name: 'listPrs by author', run: (host) => settled(host.listPrs({ author: 'forker' })) },
  { name: 'listPrDetails', run: (host) => settled(host.listPrDetails({ limit: 6 })) },
  {
    name: 'listPrDetails, repository named',
    run: (host) => settled(host.listPrDetails({ state: 'closed', limit: 3, repo: 'acme/widgets' })),
  },
  {
    name: 'listPrDetails, unknown repository',
    run: (host) => settled(host.listPrDetails({ repo: 'acme/nope' })),
  },
  { name: 'getPr 7', run: (host) => settled(host.getPr(7, { since: null })) },
  { name: 'getPr 13, conflicting', run: (host) => settled(host.getPr(13, { since: null })) },
  {
    name: 'getPr 14, a blocked check and pages of activity',
    run: (host) => {
      const r = host.getPr(14, { since: null })
      if (!r.ok || r.value === null) return settled(r)
      return { checks: r.value.checks, activity: r.value.activity.length }
    },
  },
  { name: 'getPr 999, absent', run: (host) => settled(host.getPr(999, { since: null })) },
  { name: 'reviewThreads 7', run: (host) => settled(host.reviewThreads(7)) },
  { name: 'listComments 7', run: (host) => settled(host.listComments(7)) },
  {
    name: 'listComments 14, past one page',
    run: (host) => {
      const r = host.listComments(14)
      return r.ok ? { count: r.value.length, last: r.value.at(-1) } : settled(r)
    },
  },
  { name: 'prForBranch', run: (host) => settled(host.prForBranch('feature/merge-me')) },
  { name: 'prForBranch, none', run: (host) => settled(host.prForBranch('feature/none')) },
  { name: 'prForBranch, case', run: (host) => settled(host.prForBranch('task/upper')) },
]

const WRITES: readonly Step[] = [
  { name: 'postComment', run: (host) => host.postComment(7, 'Looks good.') },
  {
    name: 'updateComment',
    run: (host, earlier) => {
      const posted = earlier['postComment'] as { id: string }
      host.updateComment(7, posted.id, 'Looks good to me.')
    },
  },
  { name: 'updateComment, gone', run: (host) => host.updateComment(7, '999999', 'x') },
  { name: 'setDraft 19 ready', run: (host) => host.setDraft(19, false) },
  { name: 'setDraft 15 draft', run: (host) => host.setDraft(15, true) },
  { name: 'setDraft 15 draft again', run: (host) => host.setDraft(15, true) },
  { name: 'updateBranch 18 rebase', run: (host) => host.updateBranch(18, 'rebase') },
  { name: 'updateBranch 17, up to date', run: (host) => host.updateBranch(17, 'merge') },
  { name: 'updateBranch 13, conflicting', run: (host) => host.updateBranch(13, 'merge') },
  {
    name: 'mergePr 17',
    run: (host) => {
      const pr = host.getPr(17, { since: null })
      if (!pr.ok || pr.value === null) return settled(pr)
      host.mergePr(17, { headSha: pr.value.headSha ?? '', method: 'squash' })
    },
  },
  {
    name: 'mergePr 12, blocked',
    run: (host) => host.mergePr(12, { headSha: 'any', method: 'merge' }),
  },
  {
    name: 'mergePr 15, head moved',
    run: (host) => host.mergePr(15, { headSha: '0000000', method: 'rebase' }),
  },
  {
    name: 'createPr',
    run: (host) =>
      host.createPr({
        head: 'feature/new',
        base: 'main',
        title: 'A new feature',
        body: 'Adds it.',
        draft: true,
      }),
  },
]

/** A step's answer, or what it threw, as plain data. */
function answer(step: Step, host: GithubCodeHost, earlier: Answers): unknown {
  try {
    const value = step.run(host, earlier)
    return value === undefined ? 'done' : value
  } catch (error) {
    const failure = (error as { failure?: { kind: string; message: string } }).failure
    if (failure !== undefined) return { failure: failure.kind, message: failure.message }
    return { threw: (error as Error).name, message: (error as Error).message }
  }
}

/** What the writes changed: the pull requests they touched. */
function changed(world: unknown): unknown {
  const w = world as {
    repos: {
      name: string
      pulls: {
        number: number
        state: string
        isDraft: boolean
        title: string
        log: string[]
        comments: { body: string }[]
      }[]
    }[]
  }
  return w.repos
    .find((r) => r.name === 'widgets')!
    .pulls.filter((p) => [7, 12, 13, 15, 17, 18, 19].includes(p.number) || p.number >= 240)
    .map((p) => ({
      number: p.number,
      state: p.state,
      isDraft: p.isDraft,
      title: p.title,
      log: p.log,
      comments: p.comments.map((c) => c.body),
    }))
}

const unavailable = releasesUnavailable()

describe.skipIf(unavailable !== undefined)('every gh release', () => {
  let fake: FakeGithubProcess
  let dir: string
  let clone: string
  const binaries = new Map<string, string>()
  const answers = new Map<string, Answers>()

  beforeAll(async () => {
    for (const version of GH_RELEASES) binaries.set(version, await ghRelease(version))
    fake = await startFakeGithubProcess()
    dir = mkdtempSync(join(tmpdir(), 'code-host-releases-'))
    clone = join(dir, 'widgets')
    makeClone(clone, 'acme/widgets')
  }, 600_000)

  afterAll(async () => {
    await fake?.stop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  })

  for (const version of GH_RELEASES) {
    it(`gh ${version}: every call answers`, async () => {
      await fake.reset()
      const runner = withDefaults(spawnRunner(binaries.get(version)!), { env: fake.cloneEnv })
      const host = new GithubCodeHost(clone, { runner })
      const out: Answers = {}
      for (const step of [...READS, ...WRITES]) out[step.name] = answer(step, host, out)
      out['changed'] = changed(await fake.world())
      const text = JSON.stringify(out).replaceAll(CLONE_HOST, 'HOST')
      answers.set(version, JSON.parse(text) as Answers)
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
