/**
 * The fake GitHub's data: one organization with a few repositories, pull
 * requests, issues and labels. Each run of the gh-releases test starts from a
 * fresh copy, so a write in one gh release cannot leak into the next.
 *
 * Times are fixed, so every release reads the same values.
 */

export interface Account {
  login: string
  /** `User`, `Bot` or `Organization`. */
  type: 'User' | 'Bot' | 'Organization'
  databaseId: number
}

export interface CommentRecord {
  databaseId: number
  author: Account
  body: string
  createdAt: string
  lastEditedAt: string | null
}

export interface ReviewRecord {
  databaseId: number
  author: Account
  body: string
  state: string
  submittedAt: string
  commitId: string
  comments: ReviewCommentRecord[]
}

export interface ReviewCommentRecord {
  databaseId: number
  author: Account
  body: string
  path: string
  line: number | null
  originalLine: number
  createdAt: string
  replyTo: number | null
}

export interface CheckRecord {
  kind: 'CheckRun' | 'StatusContext'
  name: string
  /** A CheckRun's status; a StatusContext's state. */
  status: string
  conclusion: string | null
  url: string
  /** The annotations GitHub keeps for a CheckRun, by its REST id. */
  annotations?: { message: string; annotation_level: string; path: string }[]
}

export interface ThreadRecord {
  isResolved: boolean
  isOutdated: boolean
  /** The ids of the review comments in the thread, in order. */
  comments: number[]
}

export interface PullRecord {
  number: number
  title: string
  body: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  headRefName: string
  headRefOid: string
  baseRefName: string
  baseRefOid: string
  headOwner: string
  author: Account
  labels: string[]
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  mergeStateStatus: string
  reviewDecision: string | null
  comments: CommentRecord[]
  reviews: ReviewRecord[]
  checks: CheckRecord[]
  commits: { oid: string; headline: string; committedDate: string; author: Account }[]
  threads: ThreadRecord[]
  createdAt: string
  updatedAt: string
  mergedAt: string | null
  closedAt: string | null
  isInMergeQueue: boolean
  /** How many commits the base has that the head does not. */
  behindBy: number
  /** What the fake did to the pull request through a write, in order. */
  log: string[]
}

export interface IssueRecord {
  number: number
  title: string
  body: string
  state: 'OPEN' | 'CLOSED'
  labels: string[]
  author: Account
  createdAt: string
}

export interface LabelRecord {
  name: string
  color: string
  description: string
}

export interface RepoRecord {
  owner: Account
  name: string
  description: string
  visibility: 'PUBLIC' | 'PRIVATE' | 'INTERNAL'
  isArchived: boolean
  defaultBranch: string | null
  pushedAt: string
  pulls: PullRecord[]
  issues: IssueRecord[]
  labels: LabelRecord[]
  mergeQueue: boolean
  statuses: { sha: string; state: string; context: string; description: string }[]
}

export interface World {
  viewer: Account
  accounts: Record<string, Account>
  repos: RepoRecord[]
  nextId: number
}

const T0 = Date.parse('2026-11-02T09:00:00Z')

/** A fixed time, `minutes` after the start of the fake's history. */
export function at(minutes: number): string {
  return new Date(T0 + minutes * 60_000).toISOString().replace('.000Z', 'Z')
}

/** A 40-hex sha made from `seed`, so it reads the same on every run. */
export function sha(seed: string): string {
  let h = 0x811c9dc5
  let out = ''
  for (let round = 0; out.length < 40; round += 1) {
    for (const c of `${seed}:${round}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0
    out += h.toString(16).padStart(8, '0')
  }
  return out.slice(0, 40)
}

/** A fresh world. */
export function seedWorld(): World {
  let id = 1000
  const account = (login: string, type: Account['type']): Account => ({
    login,
    type,
    databaseId: (id += 1),
  })
  const octo = account('octo', 'User')
  const hubot = account('hubot', 'User')
  const actions = account('github-actions', 'Bot')
  const dependabot = account('dependabot', 'Bot')
  const acme = account('acme', 'Organization')
  const forker = account('forker', 'User')
  const accounts = Object.fromEntries(
    [octo, hubot, actions, dependabot, acme, forker].map((a) => [a.login, a]),
  )

  const comment = (author: Account, body: string, minutes: number): CommentRecord => ({
    databaseId: (id += 1),
    author,
    body,
    createdAt: at(minutes),
    lastEditedAt: null,
  })

  const pull = (p: Partial<PullRecord> & { number: number; headRefName: string }): PullRecord => ({
    title: `Pull request ${p.number}`,
    body: `Body of ${p.number}.`,
    state: 'OPEN',
    isDraft: false,
    headRefOid: sha(`head-${p.number}`),
    baseRefName: 'main',
    baseRefOid: sha('main'),
    headOwner: 'acme',
    author: octo,
    labels: [],
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: null,
    comments: [],
    reviews: [],
    checks: [],
    commits: [
      {
        oid: p.headRefOid ?? sha(`head-${p.number}`),
        headline: `Work on ${p.number}`,
        committedDate: at(p.number),
        author: octo,
      },
    ],
    threads: [],
    createdAt: at(p.number * 10),
    updatedAt: at(p.number * 10 + 5),
    mergedAt: null,
    closedAt: null,
    isInMergeQueue: false,
    behindBy: 0,
    log: [],
    ...p,
  })

  const reviewComment = (
    author: Account,
    body: string,
    minutes: number,
    replyTo: number | null = null,
  ): ReviewCommentRecord => ({
    databaseId: (id += 1),
    author,
    body,
    path: 'src/fetch.ts',
    line: 12,
    originalLine: 12,
    createdAt: at(minutes),
    replyTo,
  })

  const first = reviewComment(hubot, 'Retry here too?', 85)
  const reply = reviewComment(octo, 'Done.', 95, first.databaseId)
  const seven = pull({
    number: 7,
    title: 'Add retries to fetch',
    body: 'Retries the fetch three times.\n',
    headRefName: 'feature/x',
    labels: ['bug'],
    reviewDecision: 'APPROVED',
    comments: [comment(octo, 'Ready for a look.', 80), comment(actions, 'Build passed.', 81)],
    reviews: [
      {
        databaseId: (id += 1),
        author: hubot,
        body: 'One question.',
        state: 'COMMENTED',
        submittedAt: at(86),
        commitId: sha('head-7'),
        comments: [first],
      },
      {
        databaseId: (id += 1),
        author: octo,
        body: '',
        state: 'COMMENTED',
        submittedAt: at(95),
        commitId: sha('head-7'),
        comments: [reply],
      },
      {
        databaseId: (id += 1),
        author: hubot,
        body: 'Thanks.',
        state: 'APPROVED',
        submittedAt: at(100),
        commitId: sha('head-7'),
        comments: [],
      },
    ],
    checks: [
      {
        kind: 'CheckRun',
        name: 'build',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        url: 'https://ci.example/build/1',
      },
      {
        kind: 'StatusContext',
        name: 'ci/legacy',
        status: 'SUCCESS',
        conclusion: null,
        url: 'https://ci.example/legacy/1',
      },
    ],
    threads: [
      { isResolved: false, isOutdated: false, comments: [first.databaseId, reply.databaseId] },
    ],
    behindBy: 2,
  })

  // A pull request with more of everything than one page holds, so the
  // follow-up reads that page past 100 run.
  const busy = pull({
    number: 14,
    title: 'A busy pull request',
    headRefName: 'feature/busy',
    comments: Array.from({ length: 130 }, (_, i) =>
      comment(i % 2 ? actions : hubot, `Note ${i}.`, 200 + i),
    ),
    reviews: Array.from({ length: 105 }, (_, i) => ({
      databaseId: (id += 1),
      author: hubot,
      body: `Review ${i}.`,
      state: 'COMMENTED',
      submittedAt: at(400 + i),
      commitId: sha('head-14'),
      comments: [],
    })),
    checks: Array.from({ length: 120 }, (_, i) => ({
      kind: 'CheckRun' as const,
      name: `job-${String(i).padStart(3, '0')}`,
      status: 'COMPLETED',
      conclusion: i === 7 ? 'FAILURE' : 'SUCCESS',
      url: `https://localhost/acme/widgets/actions/runs/9/job/${9000 + i}`,
      ...(i === 7
        ? {
            annotations: [
              {
                message:
                  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings",
                annotation_level: 'failure',
                path: '.github',
              },
            ],
          }
        : {}),
    })),
  })

  const pulls: PullRecord[] = [
    seven,
    pull({
      number: 8,
      title: 'Bump fetch',
      headRefName: 'task/foo',
      isDraft: true,
      author: dependabot,
      mergeStateStatus: 'DRAFT',
      labels: ['dependencies'],
    }),
    // GitHub has not worked out whether a closed pull request can merge.
    pull({
      number: 9,
      headRefName: 'task/foo-2',
      state: 'CLOSED',
      closedAt: at(95),
      mergeable: 'UNKNOWN',
      mergeStateStatus: 'UNKNOWN',
    }),
    pull({
      number: 10,
      headRefName: 'feature/x',
      state: 'MERGED',
      mergedAt: at(105),
      closedAt: at(105),
    }),
    pull({
      number: 11,
      title: 'From a fork',
      headRefName: 'feature/x',
      headOwner: 'forker',
      author: forker,
    }),
    pull({
      number: 12,
      headRefName: 'feature/blocked',
      mergeStateStatus: 'BLOCKED',
      reviewDecision: 'REVIEW_REQUIRED',
    }),
    pull({
      number: 13,
      headRefName: 'feature/conflict',
      mergeable: 'CONFLICTING',
      mergeStateStatus: 'DIRTY',
    }),
    busy,
    pull({ number: 15, headRefName: 'TASK/Upper' }),
    pull({ number: 16, headRefName: 'feature/queued', isInMergeQueue: true }),
    pull({ number: 17, headRefName: 'feature/merge-me', behindBy: 0 }),
    pull({
      number: 18,
      headRefName: 'feature/stale',
      behindBy: 3,
      reviewDecision: 'CHANGES_REQUESTED',
    }),
    pull({ number: 19, headRefName: 'feature/ready', isDraft: true, mergeStateStatus: 'DRAFT' }),
    // Enough closed pull requests that a listing of them takes more than one page.
    ...Array.from({ length: 140 }, (_, i) =>
      pull({
        number: 100 + i,
        headRefName: `old/${100 + i}`,
        state: 'CLOSED',
        closedAt: at(2000 + i),
      }),
    ),
  ]

  const widgets: RepoRecord = {
    owner: acme,
    name: 'widgets',
    description: 'Widgets for everyone',
    visibility: 'PUBLIC',
    isArchived: false,
    defaultBranch: 'main',
    pushedAt: at(3000),
    pulls,
    issues: [
      {
        number: 1,
        title: 'Triage me',
        body: 'Something broke.',
        state: 'OPEN',
        labels: ['status:triage'],
        author: hubot,
        createdAt: at(1),
      },
      {
        number: 2,
        title: 'Old',
        body: '',
        state: 'CLOSED',
        labels: [],
        author: hubot,
        createdAt: at(2),
      },
      {
        number: 3,
        title: 'A bug',
        body: 'It fails.',
        state: 'OPEN',
        labels: ['bug', 'good first issue'],
        author: octo,
        createdAt: at(3),
      },
    ],
    labels: [
      { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
      { name: 'dependencies', color: '0366d6', description: 'Updates a dependency' },
      { name: 'good first issue', color: '7057ff', description: 'Good for newcomers' },
      { name: 'status:define', color: '1f6feb', description: 'Being defined' },
      { name: 'status:triage', color: '1f6feb', description: 'Waiting for triage' },
    ],
    mergeQueue: false,
    statuses: [],
  }

  const repo = (r: Partial<RepoRecord> & { name: string }): RepoRecord => ({
    owner: acme,
    description: '',
    visibility: 'PUBLIC',
    isArchived: false,
    defaultBranch: 'main',
    pushedAt: at(1000),
    pulls: [],
    issues: [],
    labels: [],
    mergeQueue: false,
    statuses: [],
    ...r,
  })

  const queued = repo({
    name: 'queued',
    pushedAt: at(2900),
    mergeQueue: true,
    pulls: [pull({ number: 1, headRefName: 'feature/q' })],
  })

  return {
    viewer: octo,
    accounts,
    repos: [
      widgets,
      repo({ name: 'gadgets', visibility: 'PRIVATE', isArchived: true, pushedAt: at(500) }),
      repo({
        name: 'tools',
        visibility: 'INTERNAL',
        description: 'Internal tools',
        pushedAt: at(2500),
      }),
      repo({ name: 'empty', defaultBranch: null, pushedAt: at(100) }),
      queued,
    ],
    nextId: 50_000,
  }
}
