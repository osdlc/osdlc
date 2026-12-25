/**
 * A fake GitHub API, over HTTPS, for real gh release binaries to talk to.
 *
 * gh treats any host but github.com as GitHub Enterprise Server, so it asks
 * `https://<host>/api/v3/…` for REST and `https://<host>/api/graphql` for
 * GraphQL. This answers both from a {@link World}. GraphQL runs through
 * `graphql-lite.ts`, which reads fields off plain objects, so the queries of
 * every gh release work without a schema.
 *
 * It is a test double, not a model of GitHub: it holds what the verbs of
 * `@osdlc/typed-gh`, the `typed-gh` crate and `@osdlc/code-host` read and
 * write, and answers the way api.github.com does where they depend on it.
 *
 * Two routes are its own: `GET /__fake/world` returns the world as JSON, and
 * `POST /__fake/reset` starts it again from the seed.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'

import { execute, GraphqlError, parseDocument, type Resolver } from './graphql-lite.ts'
import {
  at,
  seedWorld,
  sha,
  type Account,
  type CheckRecord,
  type CommentRecord,
  type IssueRecord,
  type LabelRecord,
  type PullRecord,
  type RepoRecord,
  type ReviewCommentRecord,
  type ReviewRecord,
  type World,
} from './world.ts'

/** One request the fake answered: for a failing test to show what gh asked. */
export interface LoggedRequest {
  method: string
  path: string
  status: number
  /** The GraphQL operation's name, or its first line. */
  operation?: string
  /** Fields a GraphQL query asked for that the world has no value for. */
  missing?: string[]
}

/**
 * The host a clone of the fake's repositories names in its remote
 * (`https://fake-github.test/acme/widgets.git`). gh reaches it through the
 * proxy `serve.ts` runs.
 */
export const CLONE_HOST = 'fake-github.test'

export interface FakeGithub {
  /** `127.0.0.1:<port>`: the host to give gh. */
  host: string
  readonly world: World
  readonly log: LoggedRequest[]
  reset(): void
  close(): Promise<void>
}

/** Start the fake on a free port with the given certificate. */
export function startFakeGithub(tls: { key: string; cert: string }): Promise<FakeGithub> {
  let world = seedWorld()
  const log: LoggedRequest[] = []
  let host = ''
  const server: Server = createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const entry: LoggedRequest = { method: req.method ?? 'GET', path: req.url ?? '/', status: 0 }
      // The control routes are the test's own calls, not gh's.
      if (!entry.path.startsWith('/__fake/')) log.push(entry)
      try {
        // The host gh asked for: `127.0.0.1:<port>`, or the clone host
        // through the proxy (see `serve.ts`). Its URLs name the same host.
        const answer = route(world, req.headers.host ?? host, req, body, entry, {
          log,
          reset() {
            world = seedWorld()
            log.length = 0
          },
        })
        entry.status = answer.status
        send(res, answer)
      } catch (error) {
        entry.status = 500
        send(res, { status: 500, json: { message: String(error) } })
      }
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      host = `127.0.0.1:${port}`
      resolve({
        host,
        get world() {
          return world
        },
        log,
        reset() {
          world = seedWorld()
          log.length = 0
        },
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections()
            server.close(() => done())
          }),
      })
    })
  })
}

interface Answer {
  status: number
  json?: unknown
  text?: string
  headers?: Record<string, string>
}

function send(res: ServerResponse, answer: Answer): void {
  const headers: Record<string, string> = {
    'x-oauth-scopes': 'repo, read:org, workflow, gist',
    'x-github-media-type': 'github.v3; format=json',
    ...answer.headers,
  }
  if (answer.text !== undefined) {
    res.writeHead(answer.status, { 'content-type': 'text/plain; charset=utf-8', ...headers })
    res.end(answer.text)
    return
  }
  res.writeHead(answer.status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(answer.json === undefined ? '' : JSON.stringify(answer.json))
}

const NOT_FOUND: Answer = {
  status: 404,
  json: { message: 'Not Found', documentation_url: 'https://docs.github.com/rest' },
}

function route(
  world: World,
  host: string,
  req: IncomingMessage,
  body: string,
  entry: LoggedRequest,
  control: { log: LoggedRequest[]; reset(): void },
): Answer {
  const url = new URL(req.url ?? '/', `https://${host}`)
  const method = req.method ?? 'GET'
  if (url.pathname === '/__fake/world') return { status: 200, json: world }
  if (url.pathname === '/__fake/reset' && method === 'POST') {
    control.reset()
    return { status: 204 }
  }
  if (url.pathname === '/__fake/log') return { status: 200, json: control.log }
  if (url.pathname === '/api/graphql' && method === 'POST') return graphql(world, host, body, entry)
  if (!url.pathname.startsWith('/api/v3')) return NOT_FOUND
  const path = url.pathname.slice('/api/v3'.length).replace(/\/+$/, '') || '/'
  return rest(world, host, method, path, url.searchParams, body, req.headers['accept'] ?? '')
}

// ── GraphQL ────────────────────────────────────────────────────────────────

function graphql(world: World, host: string, body: string, entry: LoggedRequest): Answer {
  let request: { query?: unknown; variables?: unknown; operationName?: unknown }
  try {
    request = JSON.parse(body) as typeof request
  } catch {
    return { status: 400, json: { message: 'Problems parsing JSON' } }
  }
  const query = typeof request.query === 'string' ? request.query : ''
  const operationName = typeof request.operationName === 'string' ? request.operationName : null
  const match = /(?:query|mutation)\s+([_A-Za-z][_0-9A-Za-z]*)/.exec(query)
  entry.operation = operationName ?? match?.[1] ?? query.trim().split('\n')[0]?.slice(0, 60) ?? ''
  try {
    const doc = parseDocument(query)
    const variables =
      request.variables !== null && typeof request.variables === 'object'
        ? (request.variables as Record<string, unknown>)
        : {}
    const result = execute(doc, roots(world, host), variables, operationName, null)
    if (result.missing.size > 0) entry.missing = [...result.missing].sort()
    return {
      status: 200,
      json:
        result.errors.length > 0
          ? { data: result.data, errors: result.errors }
          : { data: result.data },
    }
  } catch (error) {
    if (!(error instanceof GraphqlError)) throw error
    return { status: 200, json: { errors: [{ message: error.message }] } }
  }
}

/** A connection over `items`: `first`, `last`, `after` and `before`, with numeric cursors. */
function connection<T>(
  items: readonly T[],
  args: Record<string, unknown>,
  node: (item: T) => unknown,
) {
  let start = 0
  let end = items.length
  const cursor = (i: number) => Buffer.from(`cursor:${i}`).toString('base64')
  const index = (c: unknown) =>
    typeof c === 'string' ? Number(Buffer.from(c, 'base64').toString('utf8').slice(7)) : null
  const after = index(args['after'])
  const before = index(args['before'])
  if (after !== null) start = after + 1
  if (before !== null) end = before
  if (typeof args['first'] === 'number') end = Math.min(end, start + args['first'])
  if (typeof args['last'] === 'number') start = Math.max(start, end - args['last'])
  const slice = items.slice(start, end).map((item, i) => ({ item, i: start + i }))
  return {
    __typename: 'Connection',
    totalCount: items.length,
    nodes: slice.map(({ item }) => node(item)),
    edges: slice.map(({ item, i }) => ({ cursor: cursor(i), node: node(item) })),
    pageInfo: {
      hasNextPage: end < items.length,
      hasPreviousPage: start > 0,
      endCursor: slice.length > 0 ? cursor(end - 1) : null,
      startCursor: slice.length > 0 ? cursor(start) : null,
    },
  }
}

const EMPTY = (args: Record<string, unknown>) => connection([], args, (x) => x)

function nodeId(prefix: string, key: string | number): string {
  return `${prefix}_${Buffer.from(String(key)).toString('base64url')}`
}

function actor(a: Account | null, host: string): Record<string, unknown> | null {
  if (a === null) return null
  return {
    __typename: a.type,
    id: nodeId(a.type === 'Bot' ? 'BOT' : a.type === 'User' ? 'U' : 'O', a.login),
    login: a.login,
    databaseId: a.databaseId,
    name: a.type === 'User' ? a.login.toUpperCase() : null,
    url: `https://${host}/${a.type === 'Bot' ? `apps/${a.login}` : a.login}`,
  }
}

/** The REST form of an account: a bot's login ends in `[bot]`. */
function restUser(a: Account, host: string) {
  return {
    login: a.type === 'Bot' ? `${a.login}[bot]` : a.login,
    id: a.databaseId,
    node_id: nodeId('U', a.login),
    type: a.type,
    site_admin: false,
    html_url: `https://${host}/${a.login}`,
  }
}

function findRepo(world: World, owner: unknown, name: unknown): RepoRecord | undefined {
  if (typeof owner !== 'string' || typeof name !== 'string') return undefined
  return world.repos.find(
    (r) =>
      r.owner.login.toLowerCase() === owner.toLowerCase() &&
      r.name.toLowerCase() === name.toLowerCase(),
  )
}

function slug(repo: RepoRecord): string {
  return `${repo.owner.login}/${repo.name}`
}

/** Every pull request and issue node id, to its record. */
function byNodeId(world: World, id: unknown) {
  for (const repo of world.repos) {
    for (const pr of repo.pulls)
      if (nodeId('PR', `${slug(repo)}#${pr.number}`) === id) return { repo, pr }
    for (const issue of repo.issues) {
      if (nodeId('I', `${slug(repo)}#${issue.number}`) === id) return { repo, issue }
    }
  }
  return undefined
}

function repoObject(world: World, host: string, repo: RepoRecord): Record<string, unknown> {
  const prs = (states: unknown) =>
    repo.pulls.filter(
      (p) => !Array.isArray(states) || states.length === 0 || states.includes(p.state),
    )
  const newestFirst = (items: PullRecord[], args: Record<string, unknown>) => {
    const order = args['orderBy'] as { field?: string; direction?: string } | null | undefined
    const sorted = [...items].sort((a, b) => a.number - b.number)
    return order?.direction === 'ASC' ? sorted : sorted.reverse()
  }
  return {
    __typename: 'Repository',
    id: nodeId('R', slug(repo)),
    databaseId: 7000 + world.repos.indexOf(repo),
    name: repo.name,
    nameWithOwner: slug(repo),
    owner: actor(repo.owner, host),
    description: repo.description,
    url: `https://${host}/${slug(repo)}`,
    sshUrl: `git@${host.split(':')[0]}:${slug(repo)}.git`,
    homepageUrl: '',
    visibility: repo.visibility,
    isPrivate: repo.visibility !== 'PUBLIC',
    isArchived: repo.isArchived,
    isFork: false,
    isEmpty: repo.defaultBranch === null,
    isTemplate: false,
    isMirror: false,
    isInOrganization: repo.owner.type === 'Organization',
    hasIssuesEnabled: true,
    hasWikiEnabled: false,
    hasProjectsEnabled: false,
    hasDiscussionsEnabled: false,
    mergeCommitAllowed: true,
    squashMergeAllowed: true,
    rebaseMergeAllowed: true,
    deleteBranchOnMerge: false,
    viewerPermission: 'ADMIN',
    viewerCanAdminister: true,
    viewerDefaultMergeMethod: 'MERGE',
    viewerHasStarred: false,
    viewerSubscription: 'SUBSCRIBED',
    stargazerCount: 0,
    forkCount: 0,
    pushedAt: repo.pushedAt,
    createdAt: at(0),
    updatedAt: repo.pushedAt,
    parent: null,
    primaryLanguage: null,
    licenseInfo: null,
    defaultBranchRef:
      repo.defaultBranch === null
        ? null
        : {
            __typename: 'Ref',
            name: repo.defaultBranch,
            target: { __typename: 'Commit', oid: sha('main') },
          },
    repositoryTopics: EMPTY,
    languages: EMPTY,
    assignableUsers: EMPTY,
    mentionableUsers: EMPTY,
    milestones: EMPTY,
    projects: EMPTY,
    projectsV2: EMPTY,
    pullRequestTemplates: [],
    issueTemplates: [],
    pullRequest(args: Record<string, unknown>) {
      const pr = repo.pulls.find((p) => p.number === args['number'])
      if (pr === undefined) {
        throw new GraphqlError(
          `Could not resolve to a PullRequest with the number of ${String(args['number'])}.`,
          'NOT_FOUND',
        )
      }
      return pullObject(world, host, repo, pr)
    },
    pullRequests(args: Record<string, unknown>) {
      let items = prs(args['states'])
      if (typeof args['headRefName'] === 'string')
        items = items.filter((p) => p.headRefName === args['headRefName'])
      if (typeof args['baseRefName'] === 'string')
        items = items.filter((p) => p.baseRefName === args['baseRefName'])
      if (Array.isArray(args['labels'])) {
        const want = args['labels'] as string[]
        items = items.filter((p) => want.every((l) => p.labels.includes(l)))
      }
      return connection(newestFirst(items, args), args, (p) => pullObject(world, host, repo, p))
    },
    issue(args: Record<string, unknown>) {
      const issue = repo.issues.find((i) => i.number === args['number'])
      if (issue === undefined) {
        throw new GraphqlError(
          `Could not resolve to an Issue with the number of ${String(args['number'])}.`,
          'NOT_FOUND',
        )
      }
      return issueObject(world, host, repo, issue)
    },
    issueOrPullRequest(args: Record<string, unknown>) {
      const issue = repo.issues.find((i) => i.number === args['number'])
      if (issue !== undefined) return issueObject(world, host, repo, issue)
      const pr = repo.pulls.find((p) => p.number === args['number'])
      if (pr !== undefined) return pullObject(world, host, repo, pr)
      throw new GraphqlError(
        `Could not resolve to an issue or pull request with the number of ${String(args['number'])}.`,
        'NOT_FOUND',
      )
    },
    issues(args: Record<string, unknown>) {
      const states = args['states']
      let items = repo.issues.filter(
        (i) => !Array.isArray(states) || states.length === 0 || states.includes(i.state),
      )
      const filter = args['filterBy'] as { labels?: unknown; states?: unknown } | null | undefined
      const labels = (Array.isArray(args['labels']) ? args['labels'] : filter?.labels) as unknown
      if (Array.isArray(labels))
        items = items.filter((i) => labels.every((l) => i.labels.includes(String(l))))
      if (Array.isArray(filter?.states)) {
        const s = filter.states as string[]
        items = items.filter((i) => s.includes(i.state))
      }
      const sorted = [...items].sort((a, b) => b.number - a.number)
      return connection(sorted, args, (i) => issueObject(world, host, repo, i))
    },
    labels(args: Record<string, unknown>) {
      const query = typeof args['query'] === 'string' ? args['query'].toLowerCase() : null
      const items = repo.labels.filter(
        (l) => query === null || l.name.toLowerCase().includes(query),
      )
      return connection(items, args, (l) => labelObject(repo, l))
    },
    label(args: Record<string, unknown>) {
      const label = repo.labels.find(
        (l) => l.name.toLowerCase() === String(args['name']).toLowerCase(),
      )
      return label === undefined ? null : labelObject(repo, label)
    },
    ref(args: Record<string, unknown>) {
      const name = String(args['qualifiedName']).replace(/^refs\/heads\//, '')
      return { __typename: 'Ref', name, target: { __typename: 'Commit', oid: sha(name) } }
    },
  }
}

function labelObject(repo: RepoRecord, l: LabelRecord) {
  return {
    __typename: 'Label',
    id: nodeId('LA', `${slug(repo)}:${l.name}`),
    name: l.name,
    color: l.color,
    description: l.description,
    isDefault: false,
    createdAt: at(0),
    updatedAt: at(0),
    url: '',
  }
}

function commentObject(host: string, repo: RepoRecord, number: number, c: CommentRecord) {
  return {
    __typename: 'IssueComment',
    id: nodeId('IC', c.databaseId),
    databaseId: c.databaseId,
    fullDatabaseId: String(c.databaseId),
    author: actor(c.author, host),
    authorAssociation: 'MEMBER',
    body: c.body,
    createdAt: c.createdAt,
    lastEditedAt: c.lastEditedAt,
    includesCreatedEdit: c.lastEditedAt !== null,
    isMinimized: false,
    minimizedReason: '',
    reactionGroups: [],
    url: `https://${host}/${slug(repo)}/pull/${number}#issuecomment-${c.databaseId}`,
    viewerDidAuthor: false,
  }
}

function reviewOf(pr: PullRecord, commentId: number): ReviewRecord | undefined {
  return pr.reviews.find((r) => r.comments.some((c) => c.databaseId === commentId))
}

function reviewCommentObject(
  host: string,
  repo: RepoRecord,
  pr: PullRecord,
  c: ReviewCommentRecord,
): Record<string, unknown> {
  return {
    __typename: 'PullRequestReviewComment',
    id: nodeId('PRRC', c.databaseId),
    databaseId: c.databaseId,
    fullDatabaseId: String(c.databaseId),
    author: actor(c.author, host),
    body: c.body,
    createdAt: c.createdAt,
    lastEditedAt: null,
    url: `https://${host}/${slug(repo)}/pull/${pr.number}#discussion_r${c.databaseId}`,
    path: c.path,
    line: c.line,
    originalLine: c.originalLine,
    outdated: c.line === null,
    replyTo:
      c.replyTo === null
        ? null
        : { id: nodeId('PRRC', c.replyTo), fullDatabaseId: String(c.replyTo) },
    pullRequestReview() {
      const review = reviewOf(pr, c.databaseId)
      return review === undefined ? null : reviewObject(host, repo, pr, review)
    },
  }
}

function reviewObject(
  host: string,
  repo: RepoRecord,
  pr: PullRecord,
  r: ReviewRecord,
): Record<string, unknown> {
  return {
    __typename: 'PullRequestReview',
    id: nodeId('PRR', r.databaseId),
    databaseId: r.databaseId,
    fullDatabaseId: String(r.databaseId),
    author: actor(r.author, host),
    authorAssociation: 'MEMBER',
    body: r.body,
    state: r.state,
    submittedAt: r.submittedAt,
    createdAt: r.submittedAt,
    lastEditedAt: null,
    includesCreatedEdit: false,
    url: `https://${host}/${slug(repo)}/pull/${pr.number}#pullrequestreview-${r.databaseId}`,
    commit: { oid: r.commitId },
    reactionGroups: [],
    comments: (args: Record<string, unknown>) =>
      connection(r.comments, args, (c) => reviewCommentObject(host, repo, pr, c)),
  }
}

function checkObject(c: CheckRecord, index: number): Record<string, unknown> {
  if (c.kind === 'StatusContext') {
    return {
      __typename: 'StatusContext',
      context: c.name,
      state: c.status,
      targetUrl: c.url,
      description: '',
      createdAt: at(90),
      isRequired: () => false,
    }
  }
  return {
    __typename: 'CheckRun',
    name: c.name,
    status: c.status,
    conclusion: c.conclusion,
    detailsUrl: c.url,
    startedAt: at(90),
    completedAt: at(91),
    databaseId: 9000 + index,
    isRequired: () => false,
    checkSuite: { workflowRun: { event: 'pull_request', workflow: { name: 'CI' } } },
  }
}

function rollup(pr: PullRecord) {
  const failed = pr.checks.some((c) => c.conclusion === 'FAILURE' || c.status === 'FAILURE')
  const counts = (kind: string, of: (c: CheckRecord) => string) => {
    const tally = new Map<string, number>()
    for (const c of pr.checks) if (c.kind === kind) tally.set(of(c), (tally.get(of(c)) ?? 0) + 1)
    return [...tally].map(([state, count]) => ({ state, count }))
  }
  return {
    __typename: 'StatusCheckRollup',
    state: pr.checks.length === 0 ? null : failed ? 'FAILURE' : 'SUCCESS',
    contexts(args: Record<string, unknown>) {
      return {
        ...connection(pr.checks, args, (c) => checkObject(c, pr.checks.indexOf(c))),
        __typename: 'StatusCheckRollupContextConnection',
        checkRunCount: pr.checks.filter((c) => c.kind === 'CheckRun').length,
        statusContextCount: pr.checks.filter((c) => c.kind === 'StatusContext').length,
        checkRunCountsByState: counts('CheckRun', (c) => c.conclusion ?? c.status),
        statusContextCountsByState: counts('StatusContext', (c) => c.status),
      }
    },
  }
}

/** The timeline GitHub shows: a review that only replies in a thread is left out. */
function timeline(host: string, repo: RepoRecord, pr: PullRecord) {
  const items: { at: string; type: string; node: Record<string, unknown> }[] = []
  for (const c of pr.comments) {
    items.push({
      at: c.createdAt,
      type: 'ISSUE_COMMENT',
      node: commentObject(host, repo, pr.number, c),
    })
  }
  for (const r of pr.reviews) {
    const onlyReplies =
      r.body === '' && r.comments.length > 0 && r.comments.every((c) => c.replyTo !== null)
    if (onlyReplies) continue
    items.push({
      at: r.submittedAt,
      type: 'PULL_REQUEST_REVIEW',
      node: reviewObject(host, repo, pr, r),
    })
  }
  for (const c of pr.commits) {
    items.push({
      at: c.committedDate,
      type: 'PULL_REQUEST_COMMIT',
      node: {
        __typename: 'PullRequestCommit',
        id: nodeId('PURC', c.oid),
        commit: {
          oid: c.oid,
          committedDate: c.committedDate,
          messageHeadline: c.headline,
          author: { user: actor(c.author, host) },
        },
      },
    })
  }
  if (pr.mergedAt !== null) {
    items.push({
      at: pr.mergedAt,
      type: 'MERGED_EVENT',
      node: {
        __typename: 'MergedEvent',
        id: nodeId('ME', pr.number),
        actor: actor(pr.author, host),
        createdAt: pr.mergedAt,
        mergeCommit: { oid: sha(`merge-${pr.number}`) },
      },
    })
  }
  return items.sort((a, b) => a.at.localeCompare(b.at))
}

function pullObject(
  world: World,
  host: string,
  repo: RepoRecord,
  pr: PullRecord,
): Record<string, unknown> {
  const head = world.accounts[pr.headOwner] ?? repo.owner
  const threads = pr.threads.map((t, i) => {
    const comments = t.comments
      .map((id) => pr.reviews.flatMap((r) => r.comments).find((c) => c.databaseId === id))
      .filter((c): c is ReviewCommentRecord => c !== undefined)
    // A thread is on the line of its first comment.
    const first = comments[0]
    return {
      __typename: 'PullRequestReviewThread',
      id: nodeId('PRRT', `${pr.number}-${i}`),
      isResolved: t.isResolved,
      isOutdated: t.isOutdated,
      path: first?.path ?? null,
      line: first?.line ?? null,
      originalLine: first?.originalLine ?? null,
      comments: (args: Record<string, unknown>) =>
        connection(comments, args, (c) => reviewCommentObject(host, repo, pr, c)),
    }
  })
  const commitNode = (c: PullRecord['commits'][number], i: number) => ({
    __typename: 'PullRequestCommit',
    id: nodeId('PURC', c.oid),
    commit: {
      __typename: 'Commit',
      oid: c.oid,
      messageHeadline: c.headline,
      messageBody: '',
      committedDate: c.committedDate,
      authoredDate: c.committedDate,
      authors: EMPTY,
      statusCheckRollup: i === pr.commits.length - 1 ? rollup(pr) : null,
    },
  })
  return {
    __typename: 'PullRequest',
    id: nodeId('PR', `${slug(repo)}#${pr.number}`),
    databaseId: 100_000 + pr.number,
    fullDatabaseId: String(100_000 + pr.number),
    number: pr.number,
    title: pr.title,
    body: pr.body,
    url: `https://${host}/${slug(repo)}/pull/${pr.number}`,
    state: pr.state,
    closed: pr.state !== 'OPEN',
    isDraft: pr.isDraft,
    locked: false,
    maintainerCanModify: true,
    baseRefName: pr.baseRefName,
    baseRefOid: pr.baseRefOid,
    headRefName: pr.headRefName,
    headRefOid: pr.headRefOid,
    isCrossRepository: pr.headOwner !== repo.owner.login,
    headRepositoryOwner: actor(head, host),
    headRepository: {
      __typename: 'Repository',
      id: nodeId('R', `${head.login}/${repo.name}`),
      name: repo.name,
      nameWithOwner: `${head.login}/${repo.name}`,
    },
    baseRepository: {
      __typename: 'Repository',
      name: repo.name,
      nameWithOwner: slug(repo),
      owner: actor(repo.owner, host),
    },
    repository: {
      __typename: 'Repository',
      name: repo.name,
      nameWithOwner: slug(repo),
      owner: actor(repo.owner, host),
    },
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeStateStatus,
    reviewDecision: pr.reviewDecision,
    author: actor(pr.author, host),
    mergedBy: pr.state === 'MERGED' ? actor(world.viewer, host) : null,
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    mergedAt: pr.mergedAt,
    closedAt: pr.closedAt,
    additions: 3,
    deletions: 1,
    changedFiles: 1,
    isInMergeQueue: pr.isInMergeQueue,
    isMergeQueueEnabled: repo.mergeQueue,
    autoMergeRequest: null,
    mergeCommit: pr.state === 'MERGED' ? { oid: sha(`merge-${pr.number}`) } : null,
    potentialMergeCommit: null,
    milestone: null,
    viewerCanEditFiles: true,
    reactionGroups: [],
    baseRef: {
      __typename: 'Ref',
      name: pr.baseRefName,
      target: { __typename: 'Commit', oid: pr.baseRefOid },
      branchProtectionRule: null,
      compare: () => ({
        __typename: 'Comparison',
        aheadBy: 1,
        behindBy: pr.behindBy,
        status: pr.behindBy > 0 ? 'DIVERGED' : 'AHEAD',
      }),
    },
    headRef: {
      __typename: 'Ref',
      name: pr.headRefName,
      target: { __typename: 'Commit', oid: pr.headRefOid },
    },
    labels: (args: Record<string, unknown>) =>
      connection(
        pr.labels.map(
          (n) => repo.labels.find((l) => l.name === n) ?? { name: n, color: '', description: '' },
        ),
        args,
        (l) => labelObject(repo, l),
      ),
    comments: (args: Record<string, unknown>) =>
      connection(pr.comments, args, (c) => commentObject(host, repo, pr.number, c)),
    reviews: (args: Record<string, unknown>) =>
      connection(pr.reviews, args, (r) => reviewObject(host, repo, pr, r)),
    latestReviews: EMPTY,
    reviewRequests: EMPTY,
    assignees: EMPTY,
    participants: EMPTY,
    projectCards: EMPTY,
    projectItems: EMPTY,
    closingIssuesReferences: EMPTY,
    files: EMPTY,
    commits(args: Record<string, unknown>) {
      if (Object.keys(args).length === 0) {
        return { totalCount: pr.commits.length }
      }
      return connection(pr.commits, args, (c) => commitNode(c, pr.commits.indexOf(c)))
    },
    statusCheckRollup: rollup(pr),
    reviewThreads: (args: Record<string, unknown>) => connection(threads, args, (t) => t),
    timelineItems(args: Record<string, unknown>) {
      let items = timeline(host, repo, pr)
      const since = typeof args['since'] === 'string' ? Date.parse(args['since']) : null
      if (since !== null) items = items.filter((i) => Date.parse(i.at) >= since)
      if (Array.isArray(args['itemTypes'])) {
        const types = args['itemTypes'] as string[]
        items = items.filter((i) => types.includes(i.type))
      }
      return connection(items, args, (i) => i.node)
    },
  }
}

function issueObject(
  world: World,
  host: string,
  repo: RepoRecord,
  issue: IssueRecord,
): Record<string, unknown> {
  return {
    __typename: 'Issue',
    id: nodeId('I', `${slug(repo)}#${issue.number}`),
    databaseId: 200_000 + issue.number,
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: issue.state,
    stateReason: null,
    closed: issue.state === 'CLOSED',
    url: `https://${host}/${slug(repo)}/issues/${issue.number}`,
    author: actor(issue.author, host),
    createdAt: issue.createdAt,
    updatedAt: issue.createdAt,
    closedAt: issue.state === 'CLOSED' ? issue.createdAt : null,
    isPinned: false,
    locked: false,
    milestone: null,
    issueType: null,
    parent: null,
    reactionGroups: [],
    repository: repoObject(world, host, repo),
    labels: (args: Record<string, unknown>) =>
      connection(
        issue.labels.map(
          (n) => repo.labels.find((l) => l.name === n) ?? { name: n, color: '', description: '' },
        ),
        args,
        (l) => labelObject(repo, l),
      ),
    comments: EMPTY,
    assignees: EMPTY,
    projectCards: EMPTY,
    projectItems: EMPTY,
    blockedBy: EMPTY,
    blocking: EMPTY,
    subIssues: EMPTY,
    subIssuesSummary: { total: 0, completed: 0, percentCompleted: 0 },
    closedByPullRequestsReferences: EMPTY,
  }
}

/** The fields `__type` lists, for gh's feature detection: those of a recent GitHub Enterprise Server. */
const TYPE_FIELDS: Record<string, string[]> = {
  PullRequest: [
    'autoMergeRequest',
    'closingIssuesReferences',
    'isInMergeQueue',
    'isMergeQueueEnabled',
    'mergeQueueEntry',
    'viewerCanEnableAutoMerge',
  ],
  StatusCheckRollupContextConnection: [
    'checkRunCount',
    'checkRunCountsByState',
    'statusContextCount',
    'statusContextCountsByState',
  ],
  WorkflowRun: ['event', 'workflow'],
  Repository: ['visibility', 'autoMergeAllowed', 'issueTemplates', 'pullRequestTemplates'],
  Issue: ['stateReason'],
  ProjectV2: ['items'],
  Release: ['isImmutable'],
}

function search(world: World, host: string, args: Record<string, unknown>) {
  if (args['type'] === 'REPOSITORY') {
    return connection(searchRepos(world, String(args['query'] ?? '')), args, (repo) =>
      repoObject(world, host, repo),
    )
  }
  const hits = searchIssues(world, String(args['query'] ?? ''))
  return connection(hits, args, ({ repo, pr, issue }) =>
    pr !== undefined ? pullObject(world, host, repo, pr) : issueObject(world, host, repo, issue!),
  )
}

/**
 * What GitHub's repository search finds for `q`, most recently pushed first:
 * `user:`, `org:`, `archived:` and `is:public|private|internal`. Other
 * qualifiers (`fork:`, `sort:`) change nothing here.
 */
function searchRepos(world: World, q: string): RepoRecord[] {
  let repos = [...world.repos]
  for (const term of q.split(/\s+/)) {
    const m = /^([a-z]+):(.*)$/.exec(term)
    if (m === null) continue
    const [, key, value] = m as unknown as [string, string, string]
    if (key === 'user' || key === 'org') {
      repos = repos.filter((r) => r.owner.login.toLowerCase() === value.toLowerCase())
    } else if (key === 'archived') {
      repos = repos.filter((r) => r.isArchived === (value === 'true'))
    } else if (key === 'is' && ['public', 'private', 'internal'].includes(value)) {
      repos = repos.filter((r) => r.visibility === value.toUpperCase())
    }
  }
  return repos.sort((a, b) => b.pushedAt.localeCompare(a.pushedAt))
}

/**
 * What GitHub's issue search finds for `q`, newest first: `repo:`, `user:`,
 * `org:`, `is:`, `state:`, `type:`, `author:`, `head:` (a prefix, as GitHub
 * matches it, ignoring case), `base:`, `label:` and `draft:`. Other words must
 * appear in the title or body. Parentheses are ignored.
 */
function searchIssues(world: World, q: string) {
  const terms = q.match(/(?:[^\s"()]+:"[^"]*"|"[^"]*"|[^\s()]+)/g) ?? []
  const filters: ((x: { repo: RepoRecord; pr?: PullRecord; issue?: IssueRecord }) => boolean)[] = []
  for (const term of terms) {
    const m = /^(-?)([a-z]+):(.*)$/.exec(term)
    const value = (m?.[3] ?? '').replace(/^"|"$/g, '')
    const not = m?.[1] === '-'
    const add = (f: (x: { repo: RepoRecord; pr?: PullRecord; issue?: IssueRecord }) => boolean) =>
      filters.push(not ? (x) => !f(x) : f)
    const state = (x: { pr?: PullRecord; issue?: IssueRecord }) =>
      x.pr?.state ?? x.issue?.state ?? ''
    switch (m?.[2]) {
      case 'repo':
        add((x) => slug(x.repo).toLowerCase() === value.toLowerCase())
        break
      case 'user':
      case 'org':
        add((x) => x.repo.owner.login.toLowerCase() === value.toLowerCase())
        break
      case 'is':
      case 'type':
      case 'state':
        if (value === 'pr') add((x) => x.pr !== undefined)
        else if (value === 'issue') add((x) => x.issue !== undefined)
        else if (value === 'open') add((x) => state(x) === 'OPEN')
        else if (value === 'closed') add((x) => state(x) !== 'OPEN')
        else if (value === 'merged') add((x) => state(x) === 'MERGED')
        else if (value === 'unmerged') add((x) => state(x) === 'CLOSED')
        else if (value === 'draft') add((x) => x.pr?.isDraft === true)
        break
      case 'author':
        add(
          (x) =>
            (x.pr?.author ?? x.issue?.author)?.login.toLowerCase() ===
            value.toLowerCase().replace(/^app\//, ''),
        )
        break
      case 'head':
        add((x) => x.pr?.headRefName.toLowerCase().startsWith(value.toLowerCase()) === true)
        break
      case 'base':
        add((x) => x.pr?.baseRefName === value)
        break
      case 'label':
        add((x) => (x.pr?.labels ?? x.issue?.labels ?? []).includes(value))
        break
      case 'draft':
        add((x) => x.pr?.isDraft === (value === 'true'))
        break
      case 'sort':
      case 'in':
        break
      default: {
        if (term === 'OR' || term === 'AND') break
        const word = term.replace(/^"|"$/g, '').toLowerCase()
        add((x) =>
          `${x.pr?.title ?? x.issue?.title} ${x.pr?.body ?? x.issue?.body}`
            .toLowerCase()
            .includes(word),
        )
      }
    }
  }
  const all: { repo: RepoRecord; pr?: PullRecord; issue?: IssueRecord; created: string }[] = []
  for (const repo of world.repos) {
    for (const pr of repo.pulls) all.push({ repo, pr, created: pr.createdAt })
    for (const issue of repo.issues) all.push({ repo, issue, created: issue.createdAt })
  }
  return all
    .filter((x) => filters.every((f) => f(x)))
    .sort((a, b) => b.created.localeCompare(a.created) || slug(a.repo).localeCompare(slug(b.repo)))
}

function roots(
  world: World,
  host: string,
): { query: Record<string, unknown>; mutation: Record<string, unknown> } {
  const pullById = (id: unknown) => {
    const found = byNodeId(world, id)
    if (found?.pr === undefined) {
      throw new GraphqlError(
        `Could not resolve to a node with the global id of '${String(id)}'`,
        'NOT_FOUND',
      )
    }
    return found as { repo: RepoRecord; pr: PullRecord }
  }
  const input = (args: Record<string, unknown>) => (args['input'] ?? {}) as Record<string, unknown>
  const labelIds = (repo: RepoRecord, ids: unknown) =>
    (Array.isArray(ids) ? ids : []).map((id) => {
      const label = repo.labels.find((l) => nodeId('LA', `${slug(repo)}:${l.name}`) === id)
      if (label === undefined)
        throw new GraphqlError(`Could not resolve to a node with the global id of '${String(id)}'`)
      return label.name
    })
  const labelable = (id: unknown) => {
    const found = byNodeId(world, id)
    if (found === undefined)
      throw new GraphqlError(`Could not resolve to a node with the global id of '${String(id)}'`)
    return { repo: found.repo, record: (found.pr ?? found.issue)! }
  }

  const query: Record<string, Resolver | unknown> = {
    __typename: 'Query',
    viewer: actor(world.viewer, host),
    repository(args: Record<string, unknown>) {
      const repo = findRepo(world, args['owner'], args['name'])
      if (repo === undefined) {
        throw new GraphqlError(
          `Could not resolve to a Repository with the name '${String(args['owner'])}/${String(args['name'])}'.`,
          'NOT_FOUND',
        )
      }
      return repoObject(world, host, repo)
    },
    repositoryOwner(args: Record<string, unknown>) {
      const login = String(args['login']).toLowerCase()
      const owner = Object.values(world.accounts).find((a) => a.login.toLowerCase() === login)
      if (owner === undefined) return null
      return { ...actor(owner, host), repositories: ownerRepositories(world, host, owner) }
    },
    user(args: Record<string, unknown>) {
      const owner = world.accounts[String(args['login'])]
      if (owner === undefined || owner.type !== 'User') {
        throw new GraphqlError(
          `Could not resolve to a User with the login of '${String(args['login'])}'.`,
          'NOT_FOUND',
        )
      }
      return { ...actor(owner, host), repositories: ownerRepositories(world, host, owner) }
    },
    organization(args: Record<string, unknown>) {
      const owner = world.accounts[String(args['login'])]
      if (owner === undefined || owner.type !== 'Organization') {
        throw new GraphqlError(
          `Could not resolve to an Organization with the login of '${String(args['login'])}'.`,
          'NOT_FOUND',
        )
      }
      return { ...actor(owner, host), repositories: ownerRepositories(world, host, owner) }
    },
    node(args: Record<string, unknown>) {
      const found = byNodeId(world, args['id'])
      if (found?.pr !== undefined) return pullObject(world, host, found.repo, found.pr)
      if (found?.issue !== undefined) return issueObject(world, host, found.repo, found.issue)
      return null
    },
    search: (args: Record<string, unknown>) => search(world, host, args),
    __type(args: Record<string, unknown>) {
      const name = String(args['name'])
      if (name === 'SearchType') {
        return {
          name,
          enumValues: ['ISSUE', 'REPOSITORY', 'USER', 'DISCUSSION'].map((n) => ({ name: n })),
        }
      }
      return { name, fields: (TYPE_FIELDS[name] ?? []).map((n) => ({ name: n })) }
    },
  }

  const mutation: Record<string, Resolver | unknown> = {
    __typename: 'Mutation',
    markPullRequestReadyForReview(args: Record<string, unknown>) {
      const { repo, pr } = pullById(input(args)['pullRequestId'])
      pr.isDraft = false
      pr.log.push('ready')
      return { clientMutationId: null, pullRequest: pullObject(world, host, repo, pr) }
    },
    convertPullRequestToDraft(args: Record<string, unknown>) {
      const { repo, pr } = pullById(input(args)['pullRequestId'])
      pr.isDraft = true
      pr.log.push('draft')
      return { clientMutationId: null, pullRequest: pullObject(world, host, repo, pr) }
    },
    updatePullRequestBranch(args: Record<string, unknown>) {
      const i = input(args)
      const { repo, pr } = pullById(i['pullRequestId'])
      if (
        i['expectedHeadOid'] !== undefined &&
        i['expectedHeadOid'] !== null &&
        i['expectedHeadOid'] !== pr.headRefOid
      ) {
        throw new GraphqlError(
          `Expected head oid ${String(i['expectedHeadOid'])} does not match the head`,
        )
      }
      if (pr.mergeable === 'CONFLICTING')
        throw new GraphqlError('merge conflict between base and head')
      const method = String(i['updateMethod'] ?? 'MERGE')
      pr.headRefOid = sha(`${pr.headRefOid}:${method}`)
      pr.behindBy = 0
      pr.log.push(`update-branch:${method}`)
      return { clientMutationId: null, pullRequest: pullObject(world, host, repo, pr) }
    },
    mergePullRequest(args: Record<string, unknown>) {
      const i = input(args)
      const { repo, pr } = pullById(i['pullRequestId'])
      if (pr.state !== 'OPEN') throw new GraphqlError('Pull request is not mergeable')
      if (
        i['expectedHeadOid'] !== undefined &&
        i['expectedHeadOid'] !== null &&
        i['expectedHeadOid'] !== pr.headRefOid
      ) {
        throw new GraphqlError('Head branch was modified. Review and try the merge again.')
      }
      if (pr.mergeable === 'CONFLICTING') throw new GraphqlError('Pull request is not mergeable')
      pr.state = 'MERGED'
      pr.mergedAt = at(5000)
      pr.closedAt = pr.mergedAt
      pr.log.push(`merge:${String(i['mergeMethod'] ?? 'MERGE')}`)
      return { clientMutationId: null, pullRequest: pullObject(world, host, repo, pr) }
    },
    enablePullRequestAutoMerge(args: Record<string, unknown>) {
      const i = input(args)
      const { repo, pr } = pullById(i['pullRequestId'])
      if (
        i['expectedHeadOid'] !== undefined &&
        i['expectedHeadOid'] !== null &&
        i['expectedHeadOid'] !== pr.headRefOid
      ) {
        throw new GraphqlError('Head branch was modified. Review and try the merge again.')
      }
      if (repo.mergeQueue) pr.isInMergeQueue = true
      pr.log.push(`auto-merge:${String(i['mergeMethod'] ?? 'MERGE')}`)
      return { clientMutationId: null, pullRequest: pullObject(world, host, repo, pr) }
    },
    createPullRequest(args: Record<string, unknown>) {
      const i = input(args)
      const repo = world.repos.find((r) => nodeId('R', slug(r)) === i['repositoryId'])
      if (repo === undefined) throw new GraphqlError('Could not resolve to a Repository')
      const head = String(i['headRefName'])
      const existing = repo.pulls.find((p) => p.headRefName === head && p.state === 'OPEN')
      if (existing !== undefined) {
        throw new GraphqlError(`A pull request already exists for ${repo.owner.login}:${head}.`)
      }
      const number = Math.max(...repo.pulls.map((p) => p.number), 0) + 1
      const created: PullRecord = {
        number,
        title: String(i['title'] ?? ''),
        body: String(i['body'] ?? ''),
        state: 'OPEN',
        isDraft: i['draft'] === true,
        headRefName: head,
        headRefOid: sha(`created-${head}`),
        baseRefName: String(i['baseRefName']),
        baseRefOid: sha('main'),
        headOwner: repo.owner.login,
        author: world.viewer,
        labels: [],
        mergeable: 'UNKNOWN',
        mergeStateStatus: 'UNKNOWN',
        reviewDecision: null,
        comments: [],
        reviews: [],
        checks: [],
        commits: [],
        threads: [],
        createdAt: at(6000),
        updatedAt: at(6000),
        mergedAt: null,
        closedAt: null,
        isInMergeQueue: false,
        behindBy: 0,
        log: ['created'],
      }
      repo.pulls.push(created)
      return { clientMutationId: null, pullRequest: pullObject(world, host, repo, created) }
    },
    updatePullRequest(args: Record<string, unknown>) {
      const i = input(args)
      const { repo, pr } = pullById(i['pullRequestId'])
      if (typeof i['title'] === 'string') pr.title = i['title']
      if (typeof i['body'] === 'string') pr.body = i['body']
      if (Array.isArray(i['labelIds'])) pr.labels = labelIds(repo, i['labelIds'])
      pr.log.push('edit')
      return { clientMutationId: null, pullRequest: pullObject(world, host, repo, pr) }
    },
    addComment(args: Record<string, unknown>) {
      const i = input(args)
      const found = byNodeId(world, i['subjectId'])
      if (found === undefined) throw new GraphqlError('Could not resolve to a node')
      const record: CommentRecord = {
        databaseId: (world.nextId += 1),
        author: world.viewer,
        body: String(i['body'] ?? ''),
        createdAt: at(6000),
        lastEditedAt: null,
      }
      const number = found.pr?.number ?? found.issue!.number
      if (found.pr !== undefined) found.pr.comments.push(record)
      const node = commentObject(host, found.repo, number, record)
      return { clientMutationId: null, commentEdge: { node }, subject: { id: i['subjectId'] } }
    },
    updateIssue(args: Record<string, unknown>) {
      const i = input(args)
      const found = byNodeId(world, i['id'])
      if (found?.issue === undefined) throw new GraphqlError('Could not resolve to an Issue')
      if (Array.isArray(i['labelIds'])) found.issue.labels = labelIds(found.repo, i['labelIds'])
      if (typeof i['title'] === 'string') found.issue.title = i['title']
      if (typeof i['body'] === 'string') found.issue.body = i['body']
      return { clientMutationId: null, issue: issueObject(world, host, found.repo, found.issue) }
    },
    addLabelsToLabelable(args: Record<string, unknown>) {
      const i = input(args)
      const { repo, record } = labelable(i['labelableId'])
      for (const name of labelIds(repo, i['labelIds']))
        if (!record.labels.includes(name)) record.labels.push(name)
      return { clientMutationId: null }
    },
    removeLabelsFromLabelable(args: Record<string, unknown>) {
      const i = input(args)
      const { repo, record } = labelable(i['labelableId'])
      const gone = labelIds(repo, i['labelIds'])
      record.labels = record.labels.filter((l) => !gone.includes(l))
      return { clientMutationId: null }
    },
  }
  return { query, mutation }
}

function ownerRepositories(world: World, host: string, owner: Account) {
  return (args: Record<string, unknown>) => {
    let repos = world.repos.filter((r) => r.owner.login === owner.login)
    if (args['privacy'] === 'PUBLIC') repos = repos.filter((r) => r.visibility === 'PUBLIC')
    if (args['privacy'] === 'PRIVATE') repos = repos.filter((r) => r.visibility !== 'PUBLIC')
    if (typeof args['isArchived'] === 'boolean')
      repos = repos.filter((r) => r.isArchived === args['isArchived'])
    if (args['isFork'] === true) repos = []
    const sorted = [...repos].sort((a, b) => b.pushedAt.localeCompare(a.pushedAt))
    return connection(sorted, args, (r) => repoObject(world, host, r))
  }
}

// ── REST ───────────────────────────────────────────────────────────────────

/** A REST list, paged as GitHub pages it: `per_page` (30 by default, at most 100) and `page`, with a `Link` header. */
function paged(
  host: string,
  path: string,
  query: URLSearchParams,
  items: readonly unknown[],
): Answer {
  const perPage = Math.min(Number(query.get('per_page') ?? 30) || 30, 100)
  const page = Math.max(Number(query.get('page') ?? 1) || 1, 1)
  const slice = items.slice((page - 1) * perPage, page * perPage)
  const pages = Math.max(1, Math.ceil(items.length / perPage))
  const link = (p: number) => {
    const q = new URLSearchParams(query)
    q.set('per_page', String(perPage))
    q.set('page', String(p))
    return `https://${host}/api/v3${path}?${q.toString()}`
  }
  const links: string[] = []
  if (page < pages) links.push(`<${link(page + 1)}>; rel="next"`, `<${link(pages)}>; rel="last"`)
  if (page > 1) links.push(`<${link(1)}>; rel="first"`, `<${link(page - 1)}>; rel="prev"`)
  return { status: 200, json: slice, headers: links.length > 0 ? { link: links.join(', ') } : {} }
}

function restPull(world: World, host: string, repo: RepoRecord, pr: PullRecord) {
  const head = world.accounts[pr.headOwner] ?? repo.owner
  return {
    url: `https://${host}/api/v3/repos/${slug(repo)}/pulls/${pr.number}`,
    id: 100_000 + pr.number,
    node_id: nodeId('PR', `${slug(repo)}#${pr.number}`),
    html_url: `https://${host}/${slug(repo)}/pull/${pr.number}`,
    number: pr.number,
    state: pr.state === 'OPEN' ? 'open' : 'closed',
    merged: pr.state === 'MERGED',
    draft: pr.isDraft,
    title: pr.title,
    body: pr.body,
    user: restUser(pr.author, host),
    head: { ref: pr.headRefName, sha: pr.headRefOid, label: `${head.login}:${pr.headRefName}` },
    base: {
      ref: pr.baseRefName,
      sha: pr.baseRefOid,
      label: `${repo.owner.login}:${pr.baseRefName}`,
    },
    created_at: pr.createdAt,
    updated_at: pr.updatedAt,
    merged_at: pr.mergedAt,
    closed_at: pr.closedAt,
  }
}

function restComment(host: string, repo: RepoRecord, number: number, c: CommentRecord) {
  return {
    id: c.databaseId,
    node_id: nodeId('IC', c.databaseId),
    html_url: `https://${host}/${slug(repo)}/pull/${number}#issuecomment-${c.databaseId}`,
    body: c.body,
    user: restUser(c.author, host),
    created_at: c.createdAt,
    updated_at: c.lastEditedAt ?? c.createdAt,
    author_association: 'MEMBER',
  }
}

function json(body: string): Record<string, unknown> {
  if (body.trim() === '') return {}
  const parsed: unknown = JSON.parse(body)
  return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
}

function rest(
  world: World,
  host: string,
  method: string,
  path: string,
  query: URLSearchParams,
  body: string,
  accept: string,
): Answer {
  if (path === '/' && method === 'GET')
    return { status: 200, json: { current_user_url: `https://${host}/api/v3/user` } }
  if (path === '/user' && method === 'GET')
    return { status: 200, json: restUser(world.viewer, host) }
  if (path === '/meta' && method === 'GET')
    return { status: 200, json: { installed_version: '3.18.0' } }

  if (path === '/search/issues' && method === 'GET') {
    const hits = searchIssues(world, query.get('q') ?? '')
    const perPage = Math.min(Number(query.get('per_page') ?? 30) || 30, 100)
    const page = Math.max(Number(query.get('page') ?? 1) || 1, 1)
    const items = hits.slice((page - 1) * perPage, page * perPage).map(({ repo, pr, issue }) => {
      const record = (pr ?? issue)!
      return {
        number: record.number,
        title: record.title,
        state: record.state === 'OPEN' ? 'open' : 'closed',
        html_url: `https://${host}/${slug(repo)}/${pr === undefined ? 'issues' : 'pull'}/${record.number}`,
        repository_url: `https://${host}/api/v3/repos/${slug(repo)}`,
        draft: pr?.isDraft ?? false,
        user: restUser(record.author, host),
        labels: record.labels.map((n) => repo.labels.find((l) => l.name === n) ?? { name: n }),
        body: record.body,
        created_at: record.createdAt,
        updated_at: pr?.updatedAt ?? record.createdAt,
        closed_at: pr?.closedAt ?? null,
        locked: false,
        comments: 0,
        author_association: 'MEMBER',
        ...(pr === undefined
          ? {}
          : {
              pull_request: {
                url: `https://${host}/api/v3/repos/${slug(repo)}/pulls/${pr.number}`,
                merged_at: pr.mergedAt,
              },
            }),
      }
    })
    const pages = Math.ceil(hits.length / perPage)
    const next = new URLSearchParams(query)
    next.set('page', String(page + 1))
    return {
      status: 200,
      json: { total_count: hits.length, incomplete_results: false, items },
      headers:
        page < pages
          ? { link: `<https://${host}/api/v3/search/issues?${next.toString()}>; rel="next"` }
          : {},
    }
  }

  const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path)
  if (m === null) return NOT_FOUND
  const repo = findRepo(world, decodeURIComponent(m[1]!), decodeURIComponent(m[2]!))
  if (repo === undefined) return NOT_FOUND
  const rest = m[3] ?? ''
  const base = `/repos/${m[1]}/${m[2]}`

  if (rest === '' && method === 'GET') {
    return {
      status: 200,
      json: {
        id: 7000 + world.repos.indexOf(repo),
        node_id: nodeId('R', slug(repo)),
        name: repo.name,
        full_name: slug(repo),
        owner: restUser(repo.owner, host),
        private: repo.visibility !== 'PUBLIC',
        visibility: repo.visibility.toLowerCase(),
        archived: repo.isArchived,
        description: repo.description,
        html_url: `https://${host}/${slug(repo)}`,
        default_branch: repo.defaultBranch,
      },
    }
  }

  let p = /^\/pulls\/(\d+)$/.exec(rest)
  if (p !== null && method === 'GET') {
    const pr = repo.pulls.find((x) => x.number === Number(p![1]))
    if (pr === undefined) return NOT_FOUND
    if (accept.includes('diff')) {
      return {
        status: 200,
        text: `diff --git a/src/fetch.ts b/src/fetch.ts\n--- a/src/fetch.ts\n+++ b/src/fetch.ts\n@@ -1 +1 @@\n-old ${pr.number}\n+new ${pr.number}\n`,
      }
    }
    return { status: 200, json: restPull(world, host, repo, pr) }
  }

  p = /^\/pulls\/(\d+)\/(commits|reviews)$/.exec(rest)
  if (p !== null) {
    const pr = repo.pulls.find((x) => x.number === Number(p![1]))
    if (pr === undefined) return NOT_FOUND
    if (p[2] === 'commits' && method === 'GET') {
      return paged(
        host,
        `${base}${rest}`,
        query,
        pr.commits.map((c) => ({
          sha: c.oid,
          commit: {
            message: c.headline,
            author: {
              name: c.author.login,
              email: `${c.author.login}@example.com`,
              date: c.committedDate,
            },
            committer: {
              name: c.author.login,
              email: `${c.author.login}@example.com`,
              date: c.committedDate,
            },
          },
          author: restUser(c.author, host),
          parents: [],
        })),
      )
    }
    if (p[2] === 'reviews' && method === 'GET') {
      return paged(
        host,
        `${base}${rest}`,
        query,
        pr.reviews.map((r) => ({
          id: r.databaseId,
          node_id: nodeId('PRR', r.databaseId),
          user: restUser(r.author, host),
          body: r.body,
          state: r.state,
          submitted_at: r.submittedAt,
          commit_id: r.commitId,
          html_url: `https://${host}/${slug(repo)}/pull/${pr.number}#pullrequestreview-${r.databaseId}`,
        })),
      )
    }
    if (p[2] === 'reviews' && method === 'POST') {
      const payload = json(body)
      const review: ReviewRecord = {
        databaseId: (world.nextId += 1),
        author: world.viewer,
        body: String(payload['body'] ?? ''),
        state: String(payload['event'] ?? 'PENDING') === 'COMMENT' ? 'COMMENTED' : 'PENDING',
        submittedAt: at(6000),
        commitId: String(payload['commit_id'] ?? pr.headRefOid),
        comments: (Array.isArray(payload['comments']) ? payload['comments'] : []).map((c) => {
          const comment = c as Record<string, unknown>
          return {
            databaseId: (world.nextId += 1),
            author: world.viewer,
            body: String(comment['body'] ?? ''),
            path: String(comment['path'] ?? ''),
            line: Number(comment['line'] ?? 0),
            originalLine: Number(comment['line'] ?? 0),
            createdAt: at(6000),
            replyTo: null,
          }
        }),
      }
      pr.reviews.push(review)
      pr.log.push(`review:${review.state}:${review.comments.length}`)
      return {
        status: 200,
        json: {
          id: review.databaseId,
          state: review.state,
          html_url: `https://${host}/${slug(repo)}/pull/${pr.number}#pullrequestreview-${review.databaseId}`,
        },
      }
    }
  }

  p = /^\/issues\/(\d+)\/comments$/.exec(rest)
  if (p !== null) {
    const number = Number(p[1])
    const pr = repo.pulls.find((x) => x.number === number)
    if (pr === undefined && !repo.issues.some((i) => i.number === number)) return NOT_FOUND
    if (method === 'GET') {
      return paged(
        host,
        `${base}${rest}`,
        query,
        (pr?.comments ?? []).map((c) => restComment(host, repo, number, c)),
      )
    }
    if (method === 'POST') {
      const record: CommentRecord = {
        databaseId: (world.nextId += 1),
        author: world.viewer,
        body: String(json(body)['body'] ?? ''),
        createdAt: at(6000),
        lastEditedAt: null,
      }
      pr?.comments.push(record)
      return { status: 201, json: restComment(host, repo, number, record) }
    }
  }

  p = /^\/issues\/comments\/(\d+)$/.exec(rest)
  if (p !== null && method === 'PATCH') {
    for (const pr of repo.pulls) {
      const c = pr.comments.find((x) => x.databaseId === Number(p![1]))
      if (c === undefined) continue
      c.body = String(json(body)['body'] ?? '')
      c.lastEditedAt = at(6000)
      return { status: 200, json: restComment(host, repo, pr.number, c) }
    }
    return NOT_FOUND
  }

  p = /^\/statuses\/([0-9a-f]+)$/.exec(rest)
  if (p !== null && method === 'POST') {
    const payload = json(body)
    if (!['error', 'failure', 'pending', 'success'].includes(String(payload['state']))) {
      return { status: 422, json: { message: 'Validation Failed' } }
    }
    repo.statuses.push({
      sha: p[1]!,
      state: String(payload['state']),
      context: String(payload['context'] ?? 'default'),
      description: String(payload['description'] ?? ''),
    })
    return {
      status: 201,
      json: { id: (world.nextId += 1), state: payload['state'], context: payload['context'] },
    }
  }

  p = /^\/check-runs\/(\d+)\/annotations$/.exec(rest)
  if (p !== null && method === 'GET') {
    for (const pr of repo.pulls) {
      const check = pr.checks.find((c) => c.url.endsWith(`/job/${p![1]}`))
      if (check !== undefined) return paged(host, `${base}${rest}`, query, check.annotations ?? [])
    }
    return NOT_FOUND
  }

  if (rest === '/labels') {
    if (method === 'GET')
      return paged(
        host,
        `${base}${rest}`,
        query,
        repo.labels.map((l) => ({ ...l, default: false })),
      )
    if (method === 'POST') {
      const payload = json(body)
      const name = String(payload['name'] ?? '')
      if (repo.labels.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
        return {
          status: 422,
          json: {
            message: 'Validation Failed',
            errors: [{ resource: 'Label', code: 'already_exists', field: 'name' }],
          },
        }
      }
      const label = {
        name,
        color: String(payload['color'] ?? ''),
        description: String(payload['description'] ?? ''),
      }
      repo.labels.push(label)
      return { status: 201, json: label }
    }
  }

  p = /^\/labels\/(.+)$/.exec(rest)
  if (p !== null) {
    const name = decodeURIComponent(p[1]!)
    const label = repo.labels.find((l) => l.name.toLowerCase() === name.toLowerCase())
    if (label === undefined) return NOT_FOUND
    if (method === 'GET') return { status: 200, json: label }
    if (method === 'PATCH') {
      const payload = json(body)
      if (typeof payload['new_name'] === 'string') label.name = payload['new_name']
      if (typeof payload['color'] === 'string') label.color = payload['color']
      if (typeof payload['description'] === 'string') label.description = payload['description']
      return { status: 200, json: label }
    }
  }

  return NOT_FOUND
}
