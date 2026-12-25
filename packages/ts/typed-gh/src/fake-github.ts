/**
 * A fake GitHub API for tests, part of `@osdlc/typed-gh/testing`: it answers
 * the `gh api` calls the library makes from rows the builders in `testing.ts`
 * make.
 *
 * Most reads and writes go through `gh api graphql` and `gh api`, so a fake
 * that answers `gh pr list --json …` with rows no longer reaches them. This
 * fake takes the same rows (`prRow`, `repoRow`, `labelRow`, `searchPrRow`)
 * and answers the queries in GitHub's shape, so a test still exercises the
 * real parsing. Calls the library makes through gh's own commands (`pr diff`,
 * `pr comment`, `issue list`, `auth status`, …) are not its business: hand
 * those to `fallback`.
 *
 * It does what GitHub does closely enough for a test, not exactly:
 *
 *   - Pull requests and labels belong to `repo`. A call about any other
 *     repository fails as GitHub's "Could not resolve to a Repository" does,
 *     except that `repoView` and `repoList` also read `repos`.
 *   - Lists keep the order the rows were given in: give them newest first.
 *   - Search reads the qualifiers the library sends (`repo:`, `state:`,
 *     `is:merged`, `base:`, `head:` as a prefix, `author:`, `user:`,
 *     `archived:`, `is:<visibility>`) and matches any other word against a
 *     title and body. It treats `OR` and parentheses as if absent.
 *   - Writes change the fake's own copy of the rows: a merge leaves the PR
 *     `MERGED`, `prSetDraft` sets `isDraft`, `prUpdateBranch` makes a
 *     `BEHIND` PR `CLEAN`, `createPr` adds a mergeable PR with no review
 *     decision, `createLabel` and `editLabel` change `labels`. A PR is behind
 *     its base when its `mergeStateStatus` is `BEHIND`.
 *   - A merge-queue repository is one `mergeQueue` names.
 */

import type {
  AsyncCommandRunner,
  AsyncCommandRunOptions,
  CommandResult,
  CommandRunner,
  CommandRunOptions,
} from '@osdlc/command-seam'

import type {
  GhActorJson,
  GhCommentAuthorJson,
  GhLabelJson,
  GhPrJson,
  GhRepoJson,
  GhSearchPrJson,
} from './testing.ts'

/**
 * What {@link fakeGitHub} answers from. Each list is copied, so a write leaves the caller's rows alone.
 *
 * @experimental
 */
export interface FakeGitHubData {
  /**
   * The repository the pull requests and labels belong to, and the one a
   * clone is (`gh repo view` in the client's cwd). Default
   * `octo-org/hello-world` on github.com.
   */
  repo?: GhRepoJson | undefined
  /** `repo`'s pull requests, newest first. */
  prs?: readonly GhPrJson[] | undefined
  /** `repo`'s labels, oldest first. */
  labels?: readonly GhLabelJson[] | undefined
  /** Other repositories, for `repoView` and `repoList` (by the owner in `nameWithOwner`). */
  repos?: readonly GhRepoJson[] | undefined
  /** What `searchPrs` searches, newest first. */
  searchHits?: readonly GhSearchPrJson[] | undefined
  /** Repositories (`owner/name`) whose base branches need a merge queue. */
  mergeQueue?: readonly string[] | undefined
}

/**
 * One call a {@link FakeGitHub} runner was given.
 *
 * @experimental
 */
export interface FakeGitHubCall {
  argv: string[]
  /**
   * The GraphQL operation (`PullRequestList`, `PullRequestMerge`, …), or
   * `METHOD path` for a REST call (`POST repos/o/r/labels`). Undefined for a
   * call that is not to the API, such as `pr diff`.
   */
  operation: string | undefined
  /** The GraphQL variables, or the REST call's JSON body or `-f` fields. */
  variables: Record<string, unknown>
  /** The environment the call was run with, such as `GH_HOST`. */
  env: Record<string, string | undefined> | undefined
}

/**
 * A fake GitHub API, with runners that answer the library's `gh api` calls from it.
 *
 * @experimental
 */
export interface FakeGitHub {
  /**
   * gh's result for `argv`, or `undefined` when it is not a call the fake
   * answers. Does not record the call.
   */
  answer(argv: readonly string[], input?: string): CommandResult | undefined
  /** A runner that answers from the fake, else from `fallback`, else fails. Records each call. */
  runner: CommandRunner
  /** The same, for `AsyncGh`. */
  asyncRunner: AsyncCommandRunner
  /** Every call either runner was given, in order. */
  calls: FakeGitHubCall[]
  /** The calls that change something on GitHub: mutations and REST writes. */
  writes(): FakeGitHubCall[]
  /** The pull requests as they stand after the writes so far. */
  prs(): GhPrJson[]
  /** The labels as they stand after the writes so far. */
  labels(): GhLabelJson[]
}

/**
 * A fake GitHub holding `data`. `fallback` answers a call the fake does not;
 * without one, or when it returns `undefined`, the call fails with exit code
 * 1 and a message naming it.
 *
 * @experimental
 */
export function fakeGitHub(
  data: FakeGitHubData = {},
  fallback?: (argv: string[], input: string | undefined) => CommandResult | undefined,
): FakeGitHub {
  const repo = data.repo ?? {
    nameWithOwner: 'octo-org/hello-world',
    description: 'My first repository on GitHub.',
    defaultBranchRef: { name: 'main' },
    visibility: 'PUBLIC',
    isArchived: false,
    url: 'https://github.com/octo-org/hello-world',
  }
  const state: State = {
    repo,
    prs: (data.prs ?? []).map((pr) => ({ ...pr })),
    labels: (data.labels ?? []).map((l) => ({ ...l })),
    repos: [...(data.repos ?? [])],
    hits: [...(data.searchHits ?? [])],
    queues: new Set((data.mergeQueue ?? []).map((r) => r.toLowerCase())),
  }
  const calls: FakeGitHubCall[] = []
  const respond = (
    argv: string[],
    opts: { input?: string | undefined; env?: Record<string, string | undefined> | undefined },
  ): CommandResult => {
    const call = describe(argv, opts.input)
    calls.push({ argv: [...argv], ...call, env: opts.env })
    return (
      answer(state, argv, opts.input) ??
      fallback?.(argv, opts.input) ?? {
        exitCode: 1,
        stdout: '',
        stderr: `fake gh: no answer for gh ${argv.join(' ')}\n`,
      }
    )
  }
  return {
    answer: (argv, input) => answer(state, argv, input),
    runner: {
      run: (argv: string[], opts?: CommandRunOptions) => respond(argv, opts ?? {}),
    },
    asyncRunner: {
      run: (argv: string[], opts: AsyncCommandRunOptions) => Promise.resolve(respond(argv, opts)),
    },
    calls,
    writes: () => calls.filter((c) => isWrite(c)),
    prs: () => state.prs.map((pr) => ({ ...pr })),
    labels: () => state.labels.map((l) => ({ ...l })),
  }
}

interface State {
  repo: GhRepoJson
  prs: GhPrJson[]
  labels: GhLabelJson[]
  repos: GhRepoJson[]
  hits: GhSearchPrJson[]
  queues: Set<string>
}

function isWrite(call: FakeGitHubCall): boolean {
  const op = call.operation
  if (op === undefined) return false
  if (/^(POST|PATCH|PUT|DELETE) /.test(op)) return true
  return call.argv.some((a) => a.startsWith('query=mutation'))
}

// ── reading a call ──────────────────────────────────────────────────────────

/** A `gh api graphql` call's operation and variables, or a REST call's method, path and body. */
interface ApiCall {
  kind: 'graphql' | 'rest' | 'other'
  operation: string | undefined
  variables: Record<string, unknown>
  document: string
  method: string
  path: string
}

function describe(
  argv: readonly string[],
  input: string | undefined,
): { operation: string | undefined; variables: Record<string, unknown> } {
  const call = read(argv, input)
  return { operation: call.operation, variables: call.variables }
}

/** A `-F` value as gh types it: a number, `true`, `false` or `null`, else the string. */
function typed(value: string): unknown {
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null') return null
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  return value
}

/** `gh api` flags that take a value, which is not the endpoint. */
const VALUE_FLAGS = new Set([
  '--hostname',
  '-H',
  '--header',
  '-q',
  '--jq',
  '-t',
  '--template',
  '-p',
  '--preview',
  '--cache',
])

function read(argv: readonly string[], input: string | undefined): ApiCall {
  const none: ApiCall = {
    kind: 'other',
    operation: undefined,
    variables: {},
    document: '',
    method: '',
    path: '',
  }
  if (argv[0] !== 'api') return none
  const fields: Record<string, unknown> = {}
  let method = 'GET'
  let path = ''
  let stdin = false
  for (let i = 1; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a === '-X' || a === '--method') method = argv[++i] ?? method
    else if (a === '-f' || a === '--raw-field' || a === '-F' || a === '--field') {
      const pair = argv[++i] ?? ''
      const eq = pair.indexOf('=')
      const key = pair.slice(0, eq)
      const value = pair.slice(eq + 1)
      fields[key] = a === '-f' || a === '--raw-field' ? value : typed(value)
    } else if (a === '--input') {
      stdin = argv[++i] === '-'
    } else if (VALUE_FLAGS.has(a)) i += 1
    else if (!a.startsWith('-') && path === '') path = a
  }
  if (path === 'graphql') {
    const document = typeof fields['query'] === 'string' ? fields['query'] : ''
    delete fields['query']
    const name = /^\s*(?:query|mutation)\s+(\w+)/.exec(document)?.[1]
    return { kind: 'graphql', operation: name, variables: fields, document, method, path }
  }
  let variables = fields
  if (stdin && input !== undefined) {
    try {
      variables = JSON.parse(input) as Record<string, unknown>
    } catch {
      variables = {}
    }
  }
  return { kind: 'rest', operation: `${method} ${path}`, variables, document: '', method, path }
}

// ── answers ─────────────────────────────────────────────────────────────────

function ok(payload: unknown): CommandResult {
  return { exitCode: 0, stdout: `${JSON.stringify(payload)}\n`, stderr: '' }
}

/** gh's result for a GraphQL error: the response on stdout, gh's line on stderr, exit 1. */
function graphqlError(message: string, path: string): CommandResult {
  return {
    exitCode: 1,
    stdout: `${JSON.stringify({ data: null, errors: [{ type: 'NOT_FOUND', path: [path], message }] })}\n`,
    stderr: `GraphQL: ${message} (${path})\n`,
  }
}

/** gh's result for a REST error: the body on stdout, gh's line on stderr, exit 1. */
function restError(status: number, message: string, body: unknown = { message }): CommandResult {
  return {
    exitCode: 1,
    stdout: `${JSON.stringify(body)}\n`,
    stderr: `gh: ${message} (HTTP ${status})\n`,
  }
}

function answer(
  state: State,
  argv: readonly string[],
  input: string | undefined,
): CommandResult | undefined {
  // The clone's repository, as `locate` in gh-api.ts asks for it.
  if (argv[0] === 'repo' && argv[1] === 'view' && argv.length === 4 && argv[2] === '--json') {
    return ok({ nameWithOwner: state.repo.nameWithOwner, url: state.repo.url })
  }
  const call = read(argv, input)
  if (call.kind === 'graphql') return graphql(state, call)
  if (call.kind === 'rest') return restCall(state, call)
  return undefined
}

function same(a: string, b: unknown): boolean {
  return typeof b === 'string' && a.toLowerCase() === b.toLowerCase()
}

function ownerOf(nameWithOwner: string): string {
  return nameWithOwner.split('/')[0] ?? ''
}

/** A page of `items` for `first` and `after`, with a cursor that is the next index. */
function page<T>(items: readonly T[], vars: Record<string, unknown>) {
  const start = typeof vars['after'] === 'string' ? Number(vars['after']) : 0
  const first = typeof vars['first'] === 'number' ? vars['first'] : 100
  const nodes = items.slice(start, start + first)
  const end = start + nodes.length
  return {
    nodes,
    pageInfo: {
      hasNextPage: end < items.length,
      endCursor: end < items.length ? String(end) : null,
    },
  }
}

function graphql(state: State, call: ApiCall): CommandResult | undefined {
  const vars = call.variables
  const named = `${String(vars['owner'])}/${String(vars['name'])}`
  const ours = same(state.repo.nameWithOwner, named)
  const noRepo = (): CommandResult =>
    graphqlError(`Could not resolve to a Repository with the name '${named}'.`, 'repository')
  const prNumber = (): GhPrJson | undefined => state.prs.find((pr) => pr.number === vars['number'])
  const noPr = (): CommandResult =>
    graphqlError(
      `Could not resolve to a PullRequest with the number of ${String(vars['number'])}.`,
      'repository.pullRequest',
    )
  const withRepository = (repository: unknown): CommandResult => ok({ data: { repository } })

  switch (call.operation) {
    case 'RepositoryInfo': {
      const found = [state.repo, ...state.repos].find((r) => same(r.nameWithOwner, named))
      return found === undefined ? noRepo() : withRepository(repoNode(found))
    }
    case 'RepositoryId':
      return ours ? withRepository({ id: repoId(state.repo) }) : noRepo()
    case 'LabelList':
      return ours ? withRepository({ labels: page(state.labels, vars) }) : noRepo()
    case 'PullRequestList': {
      if (!ours) return noRepo()
      const states = /states:\[([A-Z,]+)\]/.exec(call.document)?.[1]?.split(',') ?? ['OPEN']
      const prs = state.prs.filter(
        (pr) =>
          states.includes(pr.state) &&
          (vars['base'] === undefined || pr.baseRefName === vars['base']) &&
          (vars['head'] === undefined || pr.headRefName === vars['head']),
      )
      return withRepository({ pullRequests: page(prs.map(prNode(state)), vars) })
    }
    case 'PullRequestByNumber':
    case 'PullRequestForChange': {
      if (!ours) return noRepo()
      const pr = prNumber()
      if (pr === undefined) return noPr()
      const queued = state.queues.has(state.repo.nameWithOwner.toLowerCase())
      const node = { ...prNode(state)(pr), isInMergeQueue: false, isMergeQueueEnabled: queued }
      const type = {
        fields: [...Object.keys(node), 'isInMergeQueue', 'isMergeQueueEnabled'].map((name) => ({
          name,
        })),
      }
      return ok({ data: { repository: { pullRequest: node }, __type: type } })
    }
    case 'PullRequestForBranch': {
      if (!ours) return noRepo()
      const prs = state.prs.filter((pr) => pr.headRefName === vars['head']).slice(0, 30)
      return withRepository({
        pullRequests: { nodes: prs.map(prNode(state)) },
        defaultBranchRef: state.repo.defaultBranchRef,
      })
    }
    case 'PullRequestMore':
      // The first page holds every comment, review and check the rows have.
      return ok({ data: { node: {} } })
    case 'PullRequestSearch': {
      const prs = state.prs.filter((pr) => matches(vars['q'], prTerms(state.repo, pr)))
      return ok({ data: { search: page(prs.map(prNode(state)), vars) } })
    }
    case 'RepositoryList': {
      const owner = vars['owner']
      const all = [state.repo, ...state.repos].filter((r) => same(ownerOf(r.nameWithOwner), owner))
      if (all.length === 0) return ok({ data: { repositoryOwner: null } })
      const rows = all.filter(
        (r) => vars['privacy'] === undefined || r.visibility === vars['privacy'],
      )
      return ok({ data: { repositoryOwner: { repositories: page(rows.map(repoNode), vars) } } })
    }
    case 'RepositoryListSearch': {
      const rows = [state.repo, ...state.repos].filter((r) => matches(vars['q'], repoTerms(r)))
      return ok({ data: { search: page(rows.map(repoNode), vars) } })
    }
    case 'ComparePullRequestBaseBranchWith': {
      if (!ours) return noRepo()
      const pr = prNumber()
      if (pr === undefined) return noPr()
      const behindBy = pr.mergeStateStatus === 'BEHIND' ? 1 : 0
      return withRepository({
        pullRequest: { baseRef: { compare: { aheadBy: 1, behindBy, status: 'DIVERGED' } } },
      })
    }
    case 'PullRequestCreate':
      return createPr(state, vars)
    case 'PullRequestMerge':
    case 'PullRequestDraft':
    case 'PullRequestUpdateBranch':
      return change(state, call)
    default:
      return undefined
  }
}

// ── writes ──────────────────────────────────────────────────────────────────

function byId(state: State, id: unknown): GhPrJson | undefined {
  return state.prs.find((pr) => prId(pr) === id)
}

function createPr(state: State, vars: Record<string, unknown>): CommandResult {
  const number = Math.max(0, ...state.prs.map((pr) => pr.number)) + 1
  const url = `${state.repo.url}/pull/${number}`
  // A fork's head is given as `owner:branch`.
  const head = String(vars['head'])
  const colon = head.indexOf(':')
  const owner = colon < 0 ? ownerOf(state.repo.nameWithOwner) : head.slice(0, colon)
  state.prs.unshift({
    ...emptyPr(),
    number,
    url,
    state: 'OPEN',
    title: String(vars['title']),
    body: String(vars['body']),
    baseRefName: String(vars['base']),
    headRefName: head.slice(colon + 1),
    headRepositoryOwner: { id: `O_${owner}`, login: owner },
    isCrossRepository: !same(owner, ownerOf(state.repo.nameWithOwner)),
    isDraft: vars['draft'] === true,
  })
  return ok({ data: { createPullRequest: { pullRequest: { url } } } })
}

function change(state: State, call: ApiCall): CommandResult {
  const operation = /\{\s*(\w+)\s*\(/.exec(call.document.slice(call.document.indexOf('{')))?.[1]
  const pr = byId(state, call.variables['id'])
  if (pr === undefined || operation === undefined) {
    return graphqlError(
      `Could not resolve to a node with the global id of '${String(call.variables['id'])}'`,
      operation ?? 'node',
    )
  }
  switch (operation) {
    case 'mergePullRequest':
      if (call.variables['head'] !== pr.headRefOid) {
        return graphqlError('Head branch was modified. Review and try the merge again.', operation)
      }
      pr.state = 'MERGED'
      pr.mergedAt = '2024-01-17T10:00:00Z'
      pr.closedAt = pr.mergedAt
      break
    case 'enablePullRequestAutoMerge':
      break
    case 'markPullRequestReadyForReview':
      pr.isDraft = false
      break
    case 'convertPullRequestToDraft':
      pr.isDraft = true
      break
    case 'updatePullRequestBranch':
      if (pr.mergeable === 'CONFLICTING') {
        return graphqlError('There is a merge conflict between base and head', operation)
      }
      pr.mergeStateStatus = 'CLEAN'
      break
  }
  return ok({ data: { [operation]: { clientMutationId: null } } })
}

function restCall(state: State, call: ApiCall): CommandResult | undefined {
  const labelsPath = `repos/${state.repo.nameWithOwner}/labels`
  if (call.method === 'GET' && call.path === 'search/issues') {
    const q = call.variables['q']
    const perPage = Number(call.variables['per_page'] ?? 30)
    const pageNo = Number(call.variables['page'] ?? 1)
    const all = state.hits.filter((h) => matches(q, hitTerms(h)))
    const items = all.slice((pageNo - 1) * perPage, pageNo * perPage).map(searchItem)
    return ok({ total_count: all.length, incomplete_results: false, items })
  }
  if (call.method === 'POST' && same(labelsPath, call.path)) {
    const body = call.variables
    if (state.labels.some((l) => same(l.name, body['name']))) {
      return restError(422, 'Validation Failed', {
        message: 'Validation Failed',
        errors: [{ resource: 'Label', code: 'already_exists', field: 'name' }],
      })
    }
    const label = {
      name: String(body['name']),
      color: String(body['color'] ?? 'ededed'),
      description: String(body['description'] ?? ''),
    }
    state.labels.push(label)
    return ok(label)
  }
  if (
    call.method === 'PATCH' &&
    call.path.toLowerCase().startsWith(`${labelsPath}/`.toLowerCase())
  ) {
    const name = decodeURIComponent(call.path.slice(labelsPath.length + 1))
    const label = state.labels.find((l) => same(l.name, name))
    if (label === undefined) return restError(404, 'Not Found')
    if (typeof call.variables['color'] === 'string') label.color = call.variables['color']
    if (typeof call.variables['description'] === 'string') {
      label.description = call.variables['description']
    }
    return ok(label)
  }
  return undefined
}

// ── GitHub's shapes ─────────────────────────────────────────────────────────

function repoId(repo: GhRepoJson): string {
  return `R_${repo.nameWithOwner}`
}

function prId(pr: GhPrJson): string {
  return `PR_${pr.number}`
}

function repoNode(repo: GhRepoJson): Record<string, unknown> {
  return { ...repo, id: repoId(repo) }
}

/** A pull request or search author: gh prints a bot as `app/<login>`, GitHub's GraphQL bare. */
function actorNode(actor: GhActorJson | null): Record<string, unknown> | null {
  if (actor === null) return null
  const bot = actor.is_bot === true || actor.login.startsWith('app/')
  return { __typename: bot ? 'Bot' : 'User', login: actor.login.replace(/^app\//, '') }
}

/** A comment or review author: a `[bot]` login is a bot. */
function commentAuthor(author: GhCommentAuthorJson | null): Record<string, unknown> | null {
  if (author === null) return null
  const bot = author.login.endsWith('[bot]')
  return { __typename: bot ? 'Bot' : 'User', login: author.login.replace(/\[bot\]$/, '') }
}

const DONE = { hasNextPage: false, endCursor: null }

/** A pull request row as GitHub's GraphQL API returns it. */
function prNode(state: State): (pr: GhPrJson) => Record<string, unknown> {
  return (pr) => ({
    id: prId(pr),
    number: pr.number,
    state: pr.state,
    title: pr.title,
    body: pr.body,
    url: pr.url,
    isDraft: pr.isDraft,
    baseRefName: pr.baseRefName,
    headRefName: pr.headRefName,
    headRefOid: pr.headRefOid,
    baseRefOid: pr.baseRefOid,
    isCrossRepository: pr.isCrossRepository,
    headRepositoryOwner: pr.headRepositoryOwner ?? { login: ownerOf(state.repo.nameWithOwner) },
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeStateStatus,
    reviewDecision: pr.reviewDecision === '' ? null : pr.reviewDecision,
    author: actorNode(pr.author),
    labels: { nodes: pr.labels },
    comments: {
      nodes: pr.comments.map((c) => ({ ...c, author: commentAuthor(c.author) })),
      pageInfo: DONE,
    },
    reviews: {
      nodes: pr.reviews.map((r) => ({ ...r, author: commentAuthor(r.author) })),
      pageInfo: DONE,
    },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup:
              pr.statusCheckRollup.length === 0
                ? null
                : { contexts: { nodes: pr.statusCheckRollup, pageInfo: DONE } },
          },
        },
      ],
    },
    mergedAt: pr.mergedAt,
    closedAt: pr.closedAt,
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
  })
}

/** A search row as REST `search/issues` returns it. */
function searchItem(hit: GhSearchPrJson): Record<string, unknown> {
  const closedAt = hit.closedAt?.startsWith('0001-') === true ? null : hit.closedAt
  const login = hit.author?.login ?? ''
  const bot = hit.author?.is_bot === true || login.startsWith('app/')
  return {
    number: hit.number,
    title: hit.title,
    state: hit.state === 'merged' ? 'closed' : hit.state,
    html_url: hit.url,
    draft: hit.isDraft,
    repository_url: `https://api.github.com/repos/${hit.repository.nameWithOwner}`,
    user:
      hit.author === null
        ? null
        : {
            login: bot ? `${login.replace(/^app\//, '')}[bot]` : login,
            type: bot ? 'Bot' : 'User',
          },
    labels: hit.labels,
    created_at: hit.createdAt,
    updated_at: hit.updatedAt,
    closed_at: closedAt,
    pull_request: { merged_at: hit.state === 'merged' ? closedAt : null },
  }
}

/** What `createPr` adds, but for what the call says: mergeable, by `octocat`, with no reviews or checks. */
function emptyPr(): GhPrJson {
  return {
    number: 0,
    state: 'OPEN',
    title: '',
    body: '',
    url: '',
    isDraft: false,
    baseRefName: '',
    headRefName: '',
    headRefOid: '6dcb09b5b57875f334f61aebed695e2e4193db5e',
    baseRefOid: '0f4ff658a1c3e5d7b9a2c4e6f8091a2b3c4d5e6f',
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: '',
    author: { login: 'octocat', is_bot: false },
    labels: [],
    comments: [],
    reviews: [],
    statusCheckRollup: [],
    mergedAt: null,
    closedAt: null,
    createdAt: '2024-01-17T10:00:00Z',
    updatedAt: '2024-01-17T10:00:00Z',
  }
}

// ── search ──────────────────────────────────────────────────────────────────

/** What a search qualifier asks of one row: its value for `key`, or the row's text for a bare word. */
interface Terms {
  qualifier(key: string, value: string): boolean | undefined
  text: string
}

/** True when every qualifier and word of `q` matches. A qualifier the row does not know is ignored. */
function matches(q: unknown, terms: Terms): boolean {
  const words = String(q ?? '').match(/[^\s"()]+:"[^"]*"|"[^"]*"|[^\s()]+/g) ?? []
  for (const word of words) {
    if (word === 'OR' || word === 'AND') continue
    const m = /^(-?)([a-z]+):(.*)$/.exec(word)
    if (m === null) {
      if (!terms.text.toLowerCase().includes(word.replace(/^"|"$/g, '').toLowerCase())) {
        return false
      }
      continue
    }
    const hit = terms.qualifier(m[2]!, m[3]!.replace(/^"|"$/g, ''))
    if (hit === undefined) continue
    if (hit === (m[1] === '-')) return false
  }
  return true
}

function prTerms(repo: GhRepoJson, pr: GhPrJson): Terms {
  return {
    text: `${pr.title} ${pr.body}`,
    qualifier(key, value) {
      switch (key) {
        case 'repo':
          return same(repo.nameWithOwner, value)
        case 'type':
        case 'is':
          if (value === 'pr') return true
          if (value === 'issue') return false
          if (value === 'merged') return pr.state === 'MERGED'
          if (value === 'draft') return pr.isDraft
          return stateIs(pr.state, value)
        case 'state':
          return stateIs(pr.state, value)
        case 'base':
          return pr.baseRefName === value
        case 'head':
          return pr.headRefName.toLowerCase().startsWith(value.toLowerCase())
        case 'author':
          return same(value.replace(/^app\//, ''), pr.author?.login.replace(/^app\//, ''))
        default:
          return undefined
      }
    },
  }
}

function stateIs(prState: string, value: string): boolean | undefined {
  if (value === 'open') return prState === 'OPEN'
  if (value === 'closed') return prState !== 'OPEN'
  return undefined
}

function hitTerms(hit: GhSearchPrJson): Terms {
  return {
    text: hit.title,
    qualifier(key, value) {
      switch (key) {
        case 'repo':
          return same(hit.repository.nameWithOwner, value)
        case 'user':
        case 'org':
          return same(ownerOf(hit.repository.nameWithOwner), value)
        case 'type':
        case 'is':
          if (value === 'pr') return true
          if (value === 'merged') return hit.state === 'merged'
          return value === 'open' || value === 'closed' ? hitState(hit, value) : undefined
        case 'state':
          return hitState(hit, value)
        default:
          return undefined
      }
    },
  }
}

function hitState(hit: GhSearchPrJson, value: string): boolean {
  return value === 'open' ? hit.state === 'open' : hit.state !== 'open'
}

function repoTerms(repo: GhRepoJson): Terms {
  return {
    text: `${repo.nameWithOwner} ${repo.description}`,
    qualifier(key, value) {
      switch (key) {
        case 'user':
        case 'org':
          return same(ownerOf(repo.nameWithOwner), value)
        case 'archived':
          return repo.isArchived === (value === 'true')
        case 'is':
          return repo.visibility === value.toUpperCase()
        case 'fork':
        case 'sort':
          return undefined
        default:
          return undefined
      }
    },
  }
}
