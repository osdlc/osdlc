/**
 * Every call of the `Gh` and `AsyncGh` clients, as named steps run in order
 * against the fake GitHub API. The cross-release test runs them with each gh
 * release and compares what they give.
 *
 * A step returns what the call gave, cut down to what is worth comparing.
 * A call that throws gives `{ failure: kind, message }` instead. The writes
 * come last, in a fixed order, and the test then reads what they changed off
 * the fake.
 */

import type { Gh } from '../../src/index.ts'

/** One call, and what to keep of its answer. */
export interface Scenario {
  name: string
  /**
   * Make the call. It is written for `Gh` and awaits every call, so the same
   * step runs on an `AsyncGh` too.
   */
  run(gh: Gh): Promise<unknown>
}

/** `{ number, headRefName, state }` of each row: enough to tell lists apart. */
function refs(rows: readonly { number: number; headRefName: string; state: string }[]): unknown[] {
  return rows.map((r) => `${r.number} ${r.state} ${r.headRefName}`)
}

export const READS: readonly Scenario[] = [
  { name: 'installed', run: async (gh) => gh.installed() },
  { name: 'authenticated', run: async (gh) => gh.authenticated() },
  { name: 'ready', run: async (gh) => gh.ready() },
  { name: 'authStatus ok', run: async (gh) => (await gh.authStatus()).ok },

  // prList: the repository's own list, and the searches.
  { name: 'prList', run: async (gh) => gh.prList() },
  {
    name: 'prList all, two pages',
    run: async (gh) => {
      const r = await gh.prList({
        state: 'all',
        limit: 150,
        fields: ['number', 'state', 'headRefName'],
      })
      return { count: r.rows.length, truncated: r.truncated, first: refs(r.rows.slice(0, 3)) }
    },
  },
  {
    name: 'prList closed',
    run: async (gh) => {
      const r = await gh.prList({
        state: 'closed',
        limit: 5,
        fields: ['number', 'state', 'headRefName'],
      })
      return { rows: refs(r.rows), truncated: r.truncated }
    },
  },
  { name: 'prList merged', run: async (gh) => refs((await gh.prList({ state: 'merged' })).rows) },
  {
    name: 'prList head, all states',
    run: async (gh) => refs((await gh.prList({ head: 'feature/x', state: 'all' })).rows),
  },
  {
    name: 'prList base',
    run: async (gh) => (await gh.prList({ base: 'main', limit: 3 })).rows.length,
  },
  {
    name: 'prList author',
    run: async (gh) => refs((await gh.prList({ author: 'dependabot' })).rows),
  },
  {
    name: 'prList search',
    run: async (gh) => refs((await gh.prList({ search: 'retries', state: 'all' })).rows),
  },
  {
    name: 'prList headPrefix',
    run: async (gh) => refs((await gh.prList({ headPrefix: 'task/', state: 'all' })).rows),
  },
  {
    name: 'prList fields',
    run: async (gh) => gh.prList({ limit: 2, fields: ['number', 'baseRefOid', 'headRefOid'] }),
  },
  { name: 'prList unknown field', run: async (gh) => gh.prList({ fields: ['additions'] }) },

  // prView and the lookups built on it.
  { name: 'prView 7', run: async (gh) => gh.prView(7) },
  { name: "prView '#7'", run: async (gh) => (await gh.prView('#7'))?.number },
  { name: 'prView branch', run: async (gh) => (await gh.prView('feature/x'))?.number },
  { name: 'prView fork branch', run: async (gh) => (await gh.prView('forker:feature/x'))?.number },
  { name: 'prView closed branch', run: async (gh) => (await gh.prView('task/foo-2'))?.state },
  { name: 'prView no branch', run: async (gh) => gh.prView('no/such-branch') },
  { name: 'prView missing', run: async (gh) => gh.prView(999) },
  {
    name: 'prView past 100',
    run: async (gh) => {
      const pr = (await gh.prView(14))!
      return {
        comments: pr.comments.length,
        reviews: pr.reviews.length,
        checks: pr.checks.length,
        failed: pr.checks.filter((c) => c.verdict === 'failure').map((c) => c.name),
        bots: pr.comments.filter((c) => c.author?.isBot === true).length,
      }
    },
  },
  {
    name: 'prView fields',
    run: async (gh) => gh.prView(8, { fields: ['number', 'author', 'baseRefOid', 'headRefOid'] }),
  },
  {
    name: 'prView merge state',
    run: async (gh) => {
      const fields = [
        'number',
        'mergeable',
        'mergeStateStatus',
        'reviewDecision',
        'mergedAt',
        'closedAt',
      ]
      const out: unknown[] = []
      for (const n of [7, 9, 10, 12, 13, 18]) {
        const pr = (await gh.prView(n, { fields }))!
        out.push([
          pr.number,
          pr.mergeable,
          pr.mergeStateStatus,
          pr.reviewDecision,
          pr.mergedAt,
          pr.closedAt,
        ])
      }
      return out
    },
  },
  {
    name: 'prView merge state not asked for',
    run: async (gh) => {
      const pr = (await gh.prView(13, { fields: ['number', 'headRefName'] }))!
      return [pr.mergeable, pr.mergeStateStatus, pr.reviewDecision, pr.mergedAt, pr.closedAt]
    },
  },
  { name: 'prFind number', run: async (gh) => (await gh.prFind('7'))?.number },
  { name: 'prFind branch', run: async (gh) => (await gh.prFind('task/foo'))?.number },
  { name: 'prFind closed branch', run: async (gh) => (await gh.prFind('task/foo-2'))?.state },
  { name: 'openPrFor', run: async (gh) => gh.openPrFor('feature/x') },
  {
    name: 'prViewSettled',
    run: async (gh) => (await gh.prViewSettled(7, { sleep: () => {} }))?.mergeable,
  },
  { name: 'prBody', run: async (gh) => gh.prBody(7) },
  { name: 'prDiff', run: async (gh) => gh.prDiff(7) },
  { name: 'prReviewThreads', run: async (gh) => gh.prReviewThreads(7) },
  { name: 'prActivity', run: async (gh) => gh.prActivity(7) },

  // Issues and labels.
  { name: 'labelList', run: async (gh) => gh.labelList() },
  { name: 'labelList limit', run: async (gh) => gh.labelList({ limit: 2 }) },
  { name: 'issueList', run: async (gh) => gh.issueList() },
  { name: 'issueList label', run: async (gh) => gh.issueList({ label: 'bug' }) },
  { name: 'issueView', run: async (gh) => gh.issueView(1) },
  { name: 'issueView missing', run: async (gh) => gh.issueView(999) },

  // Repositories and search.
  { name: 'repoView', run: async (gh) => gh.repoView() },
  { name: 'repoView other', run: async (gh) => gh.repoView('acme/gadgets') },
  { name: 'repoView missing', run: async (gh) => gh.repoView('acme/nope') },
  { name: 'repoList', run: async (gh) => gh.repoList('acme') },
  { name: 'repoList private', run: async (gh) => gh.repoList('acme', { visibility: 'private' }) },
  { name: 'repoList internal', run: async (gh) => gh.repoList('acme', { visibility: 'internal' }) },
  { name: 'repoList archived', run: async (gh) => gh.repoList('acme', { archived: true }) },
  {
    name: 'repoList not archived',
    run: async (gh) => gh.repoList('acme', { archived: false, limit: 2 }),
  },
  { name: 'repoList no such owner', run: async (gh) => gh.repoList('nobody') },
  { name: 'searchPrs', run: async (gh) => gh.searchPrs('retries') },
  {
    name: 'searchPrs merged',
    run: async (gh) => gh.searchPrs('', { owner: 'acme', state: 'merged' }),
  },
  {
    name: 'searchPrs repo, open, by author',
    run: async (gh) => gh.searchPrs('author:dependabot', { repo: 'acme/widgets', state: 'open' }),
  },
  {
    name: 'searchPrs limit',
    run: async (gh) => {
      const r = await gh.searchPrs('', { repo: 'acme/widgets', limit: 120 })
      return { count: r.rows.length, truncated: r.truncated }
    },
  },

  // The escape hatches.
  {
    name: 'api',
    run: async (gh) => {
      const r = await gh.api('repos/{owner}/{repo}')
      return { ok: r.ok, name: (r.body as { full_name?: string } | null)?.full_name }
    },
  },
  {
    name: 'graphql',
    run: async (gh) => gh.graphql('query{viewer{login}}'),
  },

  // The other call styles.
  { name: 'soft.prView', run: async (gh) => gh.soft.prView(999) },
  { name: 'try.repoView', run: async (gh) => gh.try.repoView('acme/nope') },
]

/** The writes, in order. Each reads back what it changed through the fake. */
export const WRITES: readonly Scenario[] = [
  { name: 'prSetDraft ready', run: async (gh) => gh.prSetDraft(19, false) },
  { name: 'prSetDraft ready again', run: async (gh) => gh.prSetDraft(19, false) },
  { name: 'prSetDraft draft', run: async (gh) => gh.prSetDraft(19, true) },
  { name: 'prSetDraft closed', run: async (gh) => gh.prSetDraft(9, true) },
  { name: 'prUpdateBranch', run: async (gh) => gh.prUpdateBranch(18) },
  { name: 'prUpdateBranch rebase', run: async (gh) => gh.prUpdateBranch(7, 'rebase') },
  { name: 'prUpdateBranch up to date', run: async (gh) => gh.prUpdateBranch(17) },
  { name: 'prUpdateBranch conflict', run: async (gh) => gh.prUpdateBranch(13) },
  {
    name: 'prMerge moved head',
    run: async (gh) => gh.prMerge(17, { method: 'squash', headSha: '0'.repeat(40) }),
  },
  {
    name: 'prMerge',
    run: async (gh) =>
      gh.prMerge(17, { method: 'squash', headSha: (await gh.prView(17))!.headRefOid! }),
  },
  {
    name: 'prMerge blocked',
    run: async (gh) =>
      gh.prMerge(12, { method: 'merge', headSha: (await gh.prView(12))!.headRefOid! }),
  },
  {
    name: 'prMerge already merged',
    run: async (gh) =>
      gh.prMerge(10, { method: 'merge', headSha: (await gh.prView(10))!.headRefOid! }),
  },
  {
    name: 'prMerge already queued',
    run: async (gh) =>
      gh.prMerge(16, { method: 'merge', headSha: (await gh.prView(16))!.headRefOid! }),
  },
  {
    name: 'prMerge merge queue',
    run: async (gh) => {
      const queued = gh.withRepo('acme/queued')
      return queued.prMerge(1, { method: 'rebase', headSha: (await queued.prView(1))!.headRefOid! })
    },
  },
  {
    name: 'createPr',
    run: async (gh) =>
      gh.createPr({
        head: 'feature/new',
        base: 'main',
        title: 'New',
        body: 'A body.',
        draft: true,
      }),
  },
  {
    name: 'createPr again',
    run: async (gh) => gh.createPr({ head: 'feature/new', base: 'main', title: 'New', body: '' }),
  },
  { name: 'editPr', run: async (gh) => gh.editPr(7, { title: 'Retry the fetch' }) },
  { name: 'editPrBody', run: async (gh) => gh.editPrBody(7, 'A new body.') },
  { name: 'prComment', run: async (gh) => gh.prComment(7, 'A comment.') },
  {
    name: 'createReview',
    run: async (gh) =>
      gh.createReview(7, {
        commitId: (await gh.prView(7))!.headRefOid!,
        body: 'Looks fine.',
        comments: [{ path: 'src/fetch.ts', line: 3, body: 'Here.' }],
      }),
  },
  {
    name: 'issueCommentEdit',
    run: async (gh) => {
      const listed = await gh.api('repos/{owner}/{repo}/issues/7/comments')
      const id = (listed.body as { id: number }[])[0]!.id
      return gh.issueCommentEdit(String(id), 'Edited.')
    },
  },
  {
    name: 'createLabel',
    run: async (gh) =>
      gh.createLabel({ name: 'area/api', color: '#00ff00', description: 'The API' }),
  },
  {
    name: 'createLabel existing',
    run: async (gh) => gh.createLabel({ name: 'bug', color: 'ff0000', description: 'Broken' }),
  },
  { name: 'editLabel', run: async (gh) => gh.editLabel('dependencies', { color: '111111' }) },
  { name: 'editLabel nothing', run: async (gh) => gh.editLabel('dependencies', {}) },
  {
    name: 'setIssueLabel',
    run: async (gh) => gh.setIssueLabel(1, 'status:triage', 'status:define'),
  },
  {
    name: 'setIssueLabel, a label with a comma and a quote',
    run: async (gh) => {
      const name = 'size "s", m'
      await gh.createLabel({ name, color: 'ffffff', description: 'Small or medium' })
      await gh.setIssueLabel(1, 'status:define', name)
      return (await gh.issueView(1))?.labels.map((l) => l.name)
    },
  },
  {
    name: 'issueList, a label with a comma',
    run: async (gh) => {
      const name = 'a, b'
      await gh.createLabel({ name, color: 'ffffff', description: 'Two letters' })
      await gh.setIssueLabel(1, null, name)
      return (await gh.issueList({ label: name })).rows.map((r) => r.number)
    },
  },
]
