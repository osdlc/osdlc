/**
 * Reading pull requests: `prList`, `prView` and `openPrsForBranch`.
 *
 * Each reads GitHub's GraphQL API through `gh api graphql`, with the queries
 * gh's own `pr list` and `pr view` send, rather than through those commands.
 * The commands' `--json` fields differ between gh releases (gh 2.4.0 has no
 * `headRefOid`, and `baseRefOid` came in 2.63.0), and so does the shape they
 * print (gh 2.4.0 prints no `is_bot` for an author). The API answers every release
 * alike, so a call gives the same `PullRequest` whatever gh is installed.
 *
 * Each is a {@link GhSteps}: a call that may run gh more than once, to page
 * through a list, to read a pull request's comments, reviews and checks past
 * the first hundred (as gh's `pr view` does), and, when no repository is
 * named, to ask gh which repository the clone is.
 */

import {
  ask,
  connection,
  field,
  locate,
  pages,
  query,
  searchValue,
  steps,
  type Page,
  type Place,
} from './gh-api.ts'
import { parsePullRequest } from './parse.ts'
import { parsePrUrl } from './repo.ts'
import type { PullRequest } from './types.ts'
import {
  checkLimit,
  notAFlag,
  PR_LIST_FIELDS,
  PR_REF_FIELDS,
  PR_VIEW_FIELDS,
  SEARCH_RESULT_CAP,
  withFields,
  type GhSteps,
  type GhTarget,
  type GhVerb,
  type ListResult,
  type PrListOptions,
} from './verbs.ts'

/** An author, commenter or reviewer: `__typename` says whether it is a bot. */
const ACTOR = '__typename login'

/** The checks of a commit's rollup, both node types. */
const CHECK =
  '__typename ...on StatusContext{context state targetUrl} ...on CheckRun{name status conclusion detailsUrl}'

const PAGE_INFO = 'pageInfo{hasNextPage endCursor}'
const COMMENT = `id author{${ACTOR}} body createdAt`
const REVIEW = `id author{${ACTOR}} body state submittedAt`

/** The `contexts` connection of the head commit's rollup, from `after` when given. */
function checksOf(after: boolean): string {
  const args = after ? 'first:100,after:$after' : 'first:100'
  return `commits(last:1){nodes{commit{statusCheckRollup{contexts(${args}){nodes{${CHECK}} ${PAGE_INFO}}}}}}`
}

/**
 * What each `PullRequest` field is read from. A field gh's `--json` knows but
 * `PullRequest` does not read has no entry: asking for one throws
 * `RangeError`, since nothing would come of it.
 */
const SELECTIONS: Readonly<Record<string, string>> = {
  number: 'number',
  state: 'state',
  title: 'title',
  body: 'body',
  url: 'url',
  isDraft: 'isDraft',
  baseRefName: 'baseRefName',
  headRefName: 'headRefName',
  headRefOid: 'headRefOid',
  baseRefOid: 'baseRefOid',
  isCrossRepository: 'isCrossRepository',
  headRepositoryOwner: 'headRepositoryOwner{login}',
  mergeable: 'mergeable',
  mergeStateStatus: 'mergeStateStatus',
  reviewDecision: 'reviewDecision',
  author: `author{${ACTOR}}`,
  labels: 'labels(first:100){nodes{name color description}}',
  comments: `comments(first:100){nodes{${COMMENT}} ${PAGE_INFO}}`,
  reviews: `reviews(first:100){nodes{${REVIEW}} ${PAGE_INFO}}`,
  statusCheckRollup: checksOf(false),
  mergedAt: 'mergedAt',
  closedAt: 'closedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
}

/** The fields a `PullRequest` reads, for the `fields` option of `prList` and `prView`. */
export const PR_FIELDS = Object.freeze(Object.keys(SELECTIONS))

/**
 * `fields` with `required` added, checked: each must be a field
 * {@link PR_FIELDS} lists.
 *
 * @throws RangeError for a field `PullRequest` does not read.
 */
function prFields(call: string, fields: readonly string[], required: readonly string[]): string[] {
  const asked = withFields(fields, required)
  for (const f of asked) {
    if (!Object.hasOwn(SELECTIONS, f)) {
      throw new RangeError(
        `${call}: ${JSON.stringify(f)} is not a field PullRequest reads; use one of ${PR_FIELDS.join(', ')}`,
      )
    }
  }
  return asked
}

/** The GraphQL selection for `fields`, with `id` for the queries that read more pages. */
function selection(fields: readonly string[], extra: readonly string[] = []): string {
  return [...new Set([...extra, ...fields])].map((f) => SELECTIONS[f] ?? f).join(' ')
}

function record(x: unknown): Record<string, unknown> | null {
  return x !== null && typeof x === 'object' && !Array.isArray(x)
    ? (x as Record<string, unknown>)
    : null
}

/** An actor node as gh's `--json` prints one: `login`, and `is_bot` for a bot. */
function actor(x: unknown): unknown {
  const node = record(x)
  if (node === null) return null
  return { login: node['login'], is_bot: node['__typename'] === 'Bot' }
}

function withActors(nodes: readonly unknown[]): unknown[] {
  return nodes.map((n) => {
    const node = record(n)
    return node === null ? n : { ...node, author: actor(node['author']) }
  })
}

/** The head commit's rollup connection, or null when the commit has no checks. */
function rollup(pr: Record<string, unknown>): Record<string, unknown> | null {
  const nodes = connection(field(pr, 'commits'))?.nodes ?? []
  const commit = field(nodes[0], 'commit')
  return field(field(commit, 'statusCheckRollup'), 'contexts')
}

/**
 * A pull request node in the shape `parsePullRequest` reads, the shape gh's
 * `--json` prints, holding only `fields`.
 */
function exported(pr: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    switch (f) {
      case 'author':
        out[f] = actor(pr['author'])
        break
      case 'labels':
        out[f] = connection(field(pr, 'labels'))?.nodes ?? []
        break
      case 'comments':
      case 'reviews':
        out[f] = withActors(connection(field(pr, f))?.nodes ?? [])
        break
      case 'statusCheckRollup':
        out[f] = connection(rollup(pr))?.nodes ?? []
        break
      default:
        out[f] = pr[f]
    }
  }
  return out
}

// ── prList ──────────────────────────────────────────────────────────────────

/** GraphQL `states` for each `state` option, as gh's `pr list` sends them. */
const LIST_STATES: Readonly<Record<string, string>> = {
  open: '[OPEN]',
  closed: '[CLOSED,MERGED]',
  merged: '[MERGED]',
  all: '[OPEN,CLOSED,MERGED]',
}

/**
 * The search qualifiers gh's `pr list` sends for these filters, in gh's
 * order (by name). `merged` is `is:merged`, `open` and `closed` are `state:`.
 */
function prQualifiers(
  at: Place,
  state: string,
  filters: { author?: string | undefined; base?: string | undefined; head?: string | undefined },
): string {
  const q: string[] = []
  if (filters.author !== undefined) q.push(`author:${searchValue(filters.author)}`)
  if (filters.base !== undefined) q.push(`base:${searchValue(filters.base)}`)
  if (filters.head !== undefined) q.push(`head:${searchValue(filters.head)}`)
  if (state === 'merged') q.push('is:merged')
  q.push(`repo:${at.owner}/${at.name}`)
  if (state === 'open' || state === 'closed') q.push(`state:${state}`)
  q.push('type:pr')
  return q.join(' ')
}

/**
 * `prList`'s query, as gh's `pr list` sends it: through the repository's
 * `pullRequests`, newest first, or through GitHub search when there is a
 * `search`, an `author` or a `headPrefix`. A `head` or `headPrefix` filters
 * the rows on their head branch before they are cut to `limit`.
 *
 * `opts.repo` overrides the target's repo. With neither, gh is asked which
 * repository the clone is (one more gh run). A page reads the rows still
 * wanted, at most 100, so a `limit` of 100 or more runs gh once per 100 rows.
 * A head filter through search may take more runs: it reads on past the rows
 * it drops, its first page asking for the rows wanted and each later one for
 * twice as many, up to 100.
 *
 * Every field in `opts.fields` must be one {@link PR_FIELDS} lists, or it
 * throws `RangeError`. GitHub search answers at most 1000 rows, so a list
 * through search with 1000 rows is `truncated`.
 */
export function prList(
  opts: PrListOptions = {},
  target?: GhTarget,
): GhSteps<ListResult<PullRequest>> {
  const limit = opts.limit ?? 100
  checkLimit(limit)
  const { head, headPrefix } = opts
  if (headPrefix !== undefined) {
    if (head !== undefined) throw new RangeError('prList: pass head or headPrefix, not both')
    if (limit > 999) {
      throw new RangeError(
        `prList: headPrefix goes through GitHub search, which returns at most 1000 results; limit ${limit} is over 999`,
      )
    }
    if (headPrefix === '' || /[\s"()]/.test(headPrefix)) {
      throw new RangeError(
        `prList: headPrefix must be a non-empty branch prefix, got ${JSON.stringify(headPrefix)}`,
      )
    }
  }
  const state = opts.state ?? 'open'
  const states = LIST_STATES[state]
  if (states === undefined) throw new RangeError(`prList: unknown state ${JSON.stringify(state)}`)
  // A row without `number` does not parse and is dropped, so always ask for it.
  // The head filters below also read `headRefName`.
  const filtered = head !== undefined || headPrefix !== undefined
  const fields = prFields('prList', opts.fields ?? PR_LIST_FIELDS, [
    'number',
    ...(filtered ? ['headRefName'] : []),
  ])
  const own = opts.search?.trim() ?? ''
  const searching = own !== '' || opts.author !== undefined || headPrefix !== undefined
  const keep = (name: string): boolean =>
    head !== undefined ? name === head : headPrefix === undefined || name.startsWith(headPrefix)

  const where = locate(target, opts.repo)
  return steps(true, function* () {
    const at = yield* where()
    // One row past the limit says whether the list goes on.
    const want = limit + 1
    // Search's `head:` matches more than the head asked for, so a search
    // keeps reading until `want` rows pass the head filter.
    const { rows, read } = searching
      ? yield* searchRows(
          at,
          want,
          fields,
          {
            // The caller's search is grouped so its `OR` cannot escape the
            // qualifiers: GitHub search binds AND tighter than OR.
            keywords: own === '' ? '' : `( ${own} )`,
            qualifiers: prQualifiers(at, state, {
              author: opts.author,
              base: opts.base,
              head: head ?? headPrefix,
            }),
          },
          filtered ? keep : undefined,
        )
      : yield* repositoryRows(at, want, fields, states, { base: opts.base, head }, keep)
    const parsed = rows
      .map((row) => parsePullRequest(exported(row, fields)))
      .filter((pr): pr is PullRequest => pr !== null)
    return {
      rows: parsed.slice(0, limit),
      // A search stops at 1000 results, so 1000 rows read may be a cut, not the end.
      truncated: parsed.length > limit || (searching && read >= SEARCH_RESULT_CAP),
    }
  })
}

/** Pull request nodes, and how many nodes were read to find them. */
interface PrRows {
  rows: Record<string, unknown>[]
  read: number
}

/**
 * Up to `want` pull request nodes from the connection `page(first, after)`
 * asks for, whose head branch `keep` takes when given. Each node once, by
 * `number`, in order: a list read page by page can repeat a row. `filters`
 * says `keep` may drop rows, so each page asks for twice as many as the one
 * before (see {@link pages}).
 */
function* prRows(
  want: number,
  page: (first: number, after: string | undefined) => GhVerb<Page | null>,
  keep: ((headRefName: string) => boolean) | undefined,
  filters: boolean,
): Generator<GhVerb<unknown>, PrRows, unknown> {
  const seen = new Set<number>()
  let read = 0
  const accept = (n: unknown): boolean => {
    read += 1
    const node = record(n)
    // A search node that is not a pull request comes back empty.
    if (node === null || typeof node['number'] !== 'number' || seen.has(node['number'])) {
      return false
    }
    if (keep !== undefined && !keep(String(node['headRefName']))) return false
    seen.add(node['number'])
    return true
  }
  const rows = yield* pages(want, page, { accept, filters })
  return { rows: rows as Record<string, unknown>[], read }
}

/** Up to `want` pull requests from the repository's `pullRequests`, newest first. */
function repositoryRows(
  at: Place,
  want: number,
  fields: readonly string[],
  states: string,
  filters: { base?: string | undefined; head?: string | undefined },
  keep: (headRefName: string) => boolean,
): Generator<GhVerb<unknown>, PrRows, unknown> {
  const document = `query PullRequestList($owner:String!,$name:String!,$first:Int!,$after:String,$base:String,$head:String){repository(owner:$owner,name:$name){pullRequests(states:${states},baseRefName:$base,headRefName:$head,first:$first,after:$after,orderBy:{field:CREATED_AT,direction:DESC}){nodes{${selection(fields)}} ${PAGE_INFO}}}}`
  // `headRefName` filters exactly already; `keep` checks the answer again.
  return prRows(
    want,
    (first, after) =>
      query(
        document,
        { owner: at.owner, name: at.name, first, after, base: filters.base, head: filters.head },
        at.host,
        (data) => connection(field(field(data, 'repository'), 'pullRequests')),
      ),
    filters.head === undefined ? undefined : keep,
    false,
  )
}

/**
 * Up to `want` pull requests GitHub search finds for `keywords` and
 * `qualifiers`, whose head branch `keep` takes when given.
 */
function searchRows(
  at: Place,
  want: number,
  fields: readonly string[],
  q: { keywords: string; qualifiers: string },
  keep?: (headRefName: string) => boolean,
): Generator<GhVerb<unknown>, PrRows, unknown> {
  const document = `query PullRequestSearch($q:String!,$first:Int!,$after:String){search(query:$q,type:ISSUE,first:$first,after:$after){nodes{...on PullRequest{${selection(fields)}}} ${PAGE_INFO}}}`
  const text = q.keywords === '' ? q.qualifiers : `${q.keywords} ${q.qualifiers}`
  return prRows(
    want,
    (first, after) =>
      query(document, { q: text, first, after }, at.host, (data) =>
        connection(field(data, 'search')),
      ),
    keep,
    keep !== undefined,
  )
}

// ── prView ──────────────────────────────────────────────────────────────────

/**
 * One PR by number, branch or URL, as gh's `pr view` finds it, with the full
 * field set by default.
 *
 * A number (`7`, `'7'`, `'#7'`) is that PR. A URL names its own repository
 * and host, so the target is not used with one. Any other string is a head
 * branch, or `owner:branch` for a fork's: the open PR from it, else its
 * newest closed or merged one (but no closed or merged one when the branch is
 * the default branch), from the newest 30 with that head. Null when there is
 * no such PR.
 *
 * Comments, reviews and checks are read past the first hundred, a page of
 * each at a time, as gh's `pr view` does. Every field in `fields` must be
 * one {@link PR_FIELDS} lists, or it throws `RangeError`, as does a string
 * that starts with `-`.
 */
export function prView(
  ref: number | string,
  fields: readonly string[] = PR_VIEW_FIELDS,
  target?: GhTarget,
): GhSteps<PullRequest | null> {
  if (typeof ref === 'string') notAFlag('prView ref', ref)
  // `parsePullRequest` yields null without a `number`, so a field subset that
  // omits it would read as "no such PR". Always ask for it.
  const asked = prFields('prView', fields, ['number'])
  const url = typeof ref === 'string' ? parsePrUrl(ref) : null
  const digits = typeof ref === 'string' ? /^#?(\d+)$/.exec(ref.trim()) : null
  const number = typeof ref === 'number' ? ref : digits !== null ? Number(digits[1]) : null

  const where = locate(target)
  return steps(true, function* () {
    let at: Place
    let node: Record<string, unknown> | null
    if (url !== null) {
      at = { owner: url.owner, name: url.repo, host: url.hostname }
      node = yield* byNumber(at, url.number, asked)
    } else {
      at = yield* where()
      node =
        number !== null
          ? yield* byNumber(at, number, asked)
          : yield* forBranch(at, String(ref).trim(), asked)
    }
    if (node === null) return null
    for (const f of ['comments', 'reviews', 'statusCheckRollup'] as const) {
      if (asked.includes(f)) yield* readAll(at, node, f)
    }
    return parsePullRequest(exported(node, asked))
  })
}

/** The PR with `number`, or null when GitHub has none. */
function* byNumber(
  at: Place,
  number: number,
  fields: readonly string[],
): Generator<GhVerb<unknown>, Record<string, unknown> | null, unknown> {
  const document = `query PullRequestByNumber($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){${selection(fields, ['id'])}}}}`
  return yield* ask(
    query(
      document,
      { owner: at.owner, name: at.name, number },
      at.host,
      (data) => field(field(data, 'repository'), 'pullRequest'),
      { absent: 'pr' },
    ),
  )
}

/** The fields gh reads to pick a branch's PR. */
const BRANCH_FIELDS = [
  'state',
  'baseRefName',
  'headRefName',
  'isCrossRepository',
  'headRepositoryOwner',
]

/** The PR gh's `pr view <branch>` picks, or null when there is none. */
function* forBranch(
  at: Place,
  ref: string,
  fields: readonly string[],
): Generator<GhVerb<unknown>, Record<string, unknown> | null, unknown> {
  const colon = ref.indexOf(':')
  const branch = colon < 0 ? ref : ref.slice(colon + 1)
  const document = `query PullRequestForBranch($owner:String!,$name:String!,$head:String!){repository(owner:$owner,name:$name){pullRequests(headRefName:$head,first:30,orderBy:{field:CREATED_AT,direction:DESC}){nodes{${selection([...BRANCH_FIELDS, ...fields], ['id'])}}} defaultBranchRef{name}}}`
  const found = yield* ask(
    query(document, { owner: at.owner, name: at.name, head: branch }, at.host, (data) => {
      const repository = field(data, 'repository')
      const list = connection(field(repository, 'pullRequests'))
      if (list === null) return null
      const defaultBranch = field(repository, 'defaultBranchRef')?.['name'] ?? null
      return { nodes: list.nodes, defaultBranch }
    }),
  )
  const open = (n: Record<string, unknown>): boolean => n['state'] === 'OPEN'
  const prs = found!.nodes.map(record).filter((n): n is Record<string, unknown> => n !== null)
  // Open first, keeping the newest-first order within each group.
  const ordered = [...prs.filter(open), ...prs.filter((n) => !open(n))]
  for (const pr of ordered) {
    const label =
      pr['isCrossRepository'] === true
        ? `${String(field(pr, 'headRepositoryOwner')?.['login'] ?? '')}:${String(pr['headRefName'])}`
        : pr['headRefName']
    // A branch that is the default branch names no closed or merged PR.
    if (label === ref && (open(pr) || found!.defaultBranch !== ref)) return pr
  }
  return null
}

/** The connection `f` reads, and where in a PR node it sits. */
const MORE: Readonly<Record<'comments' | 'reviews' | 'statusCheckRollup', string>> = {
  comments: `comments(first:100,after:$after){nodes{${COMMENT}} ${PAGE_INFO}}`,
  reviews: `reviews(first:100,after:$after){nodes{${REVIEW}} ${PAGE_INFO}}`,
  statusCheckRollup: checksOf(true),
}

/** The connection of `pr` that field `f` reads. */
function connectionOf(
  pr: Record<string, unknown>,
  f: 'comments' | 'reviews' | 'statusCheckRollup',
): Record<string, unknown> | null {
  return f === 'statusCheckRollup' ? rollup(pr) : field(pr, f)
}

/**
 * Read the rest of `pr`'s connection for field `f`, a page at a time, and
 * add its nodes to the first page's, as gh's `pr view` does.
 */
function* readAll(
  at: Place,
  pr: Record<string, unknown>,
  f: 'comments' | 'reviews' | 'statusCheckRollup',
): Generator<GhVerb<unknown>, void, unknown> {
  const first = connectionOf(pr, f)
  const start = connection(first)
  if (first === null || start === null || typeof pr['id'] !== 'string') return
  const nodes = [...start.nodes]
  let after = start.next
  const document = `query PullRequestMore($id:ID!,$after:String!){node(id:$id){...on PullRequest{${MORE[f]}}}}`
  while (after !== null) {
    const page = yield* ask(
      query(document, { id: pr['id'], after }, at.host, (data) =>
        connection(connectionOf(field(data, 'node') ?? {}, f)),
      ),
    )
    nodes.push(...page!.nodes)
    after = page!.next
  }
  first['nodes'] = nodes
  first['pageInfo'] = { hasNextPage: false, endCursor: null }
}

// ── openPrsForBranch ────────────────────────────────────────────────────────

/**
 * Open PRs whose head is exactly `branch`.
 *
 * The usual way to ask "which PR is this branch?". It uses the smallest field
 * set and a small limit. More than one row comes back only when forks
 * share the branch name.
 */
export function openPrsForBranch(
  branch: string,
  limit = 5,
  target?: GhTarget,
): GhSteps<ListResult<PullRequest>> {
  return prList({ head: branch, limit, fields: PR_REF_FIELDS }, target)
}
