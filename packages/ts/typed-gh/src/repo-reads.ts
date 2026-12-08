/**
 * Repositories, labels and pull request search: `repoView`, `repoList`,
 * `labelList`, `createLabel`, `editLabel` and `searchPrs`.
 *
 * Each goes through `gh api`, with the request gh's own command sends in its
 * current release, rather than through the command. gh 2.4.0 has no `label`
 * or `search` commands and no `repo list --visibility`, and before 2.45.0
 * `repo view` and `repo list` know no `visibility` field. The API answers
 * every release alike.
 */

import { ask, connection, field, locate, query, rest, searchValue, type Place } from './gh-api.ts'
import { parseLabels, parsePrSearchHit, parseRepository } from './parse.ts'
import type { Label, PrSearchHit, Repository } from './types.ts'
import {
  checkLimit,
  checkTarget,
  hostOf,
  limited,
  notAFlag,
  qualifiedRepo,
  REPO_FIELDS,
  SEARCH_PR_FIELDS,
  SEARCH_RESULT_CAP,
  withFields,
  type GhSteps,
  type GhTarget,
  type GhVerb,
  type ListResult,
  type RepoListOptions,
  type SearchPrsOptions,
} from './verbs.ts'

function steps<T>(
  readOnly: boolean,
  run: () => Generator<GhVerb<unknown>, T, unknown>,
): GhSteps<T> {
  return { readOnly, steps: run }
}

/** Each node once, in order, up to `want`. */
function* pages(
  want: number,
  page: (
    first: number,
    after: string | undefined,
  ) => GhVerb<{ nodes: unknown[]; next: string | null } | null>,
): Generator<GhVerb<unknown>, unknown[], unknown> {
  const rows: unknown[] = []
  let after: string | undefined
  for (;;) {
    const got = yield* ask(page(Math.min(100, want - rows.length), after))
    rows.push(...got!.nodes.slice(0, want - rows.length))
    if (rows.length >= want || got!.next === null) return rows
    after = got!.next
  }
}

// ── repositories ────────────────────────────────────────────────────────────

/** What each `Repository` field is read from. */
const REPO_SELECTIONS: Readonly<Record<string, string>> = {
  nameWithOwner: 'nameWithOwner',
  description: 'description',
  defaultBranchRef: 'defaultBranchRef{name}',
  visibility: 'visibility',
  isArchived: 'isArchived',
  url: 'url',
}

/** `fields` with `nameWithOwner`, checked against the fields a `Repository` reads. */
function repoFields(call: string, fields: readonly string[]): string[] {
  const asked = withFields(fields, ['nameWithOwner'])
  for (const f of asked) {
    if (!Object.hasOwn(REPO_SELECTIONS, f)) {
      throw new RangeError(
        `${call}: ${JSON.stringify(f)} is not a field Repository reads; use one of ${REPO_FIELDS.join(', ')}`,
      )
    }
  }
  return asked
}

function repoSelection(fields: readonly string[]): string {
  return fields.map((f) => REPO_SELECTIONS[f]).join(' ')
}

/** A repository node with only `fields`, so a field not asked for parses to its "not known" value. */
function repository(node: unknown, fields: readonly string[]): Repository | null {
  if (node === null || typeof node !== 'object') return null
  const rec = node as Record<string, unknown>
  return parseRepository(Object.fromEntries(fields.map((f) => [f, rec[f]])))
}

/**
 * One repository: `repo`, else the target's repo, else the clone at the
 * client's cwd. The result's `owner` and `name` are in GitHub's casing, not
 * as passed. Null when GitHub has no such repository.
 *
 * Every field in `fields` must be one {@link REPO_FIELDS} lists, or it
 * throws `RangeError`.
 */
export function repoView(
  repo?: string | undefined,
  fields: readonly string[] = REPO_FIELDS,
  target?: GhTarget,
): GhSteps<Repository | null> {
  // The same `owner/name` rule as `--repo`.
  qualifiedRepo(target, repo)
  const asked = repoFields('repoView', fields)
  const where = locate(target, repo)
  return steps(true, function* () {
    const at = yield* where()
    return yield* ask(
      query(
        `query RepositoryInfo($owner:String!,$name:String!){repository(owner:$owner,name:$name){${repoSelection(asked)}}}`,
        { owner: at.owner, name: at.name },
        at.host,
        (data) => repository(field(data, 'repository'), asked),
        { absent: 'repo' },
      ),
    )
  })
}

/**
 * An owner's repositories, as gh's `repo list <owner>` reads them: the ones
 * the account owns (not forks it was given access to elsewhere), most
 * recently pushed first. With `archived` set, or `visibility: 'internal'`,
 * they come from GitHub search instead, as gh does, most recently updated
 * first, and search returns at most 1000.
 *
 * The host comes from the target. The target's repo is not used. Each row's
 * `owner` is in GitHub's casing, not as passed. An owner GitHub does not know
 * has no repositories.
 */
export function repoList(
  owner: string,
  opts: RepoListOptions = {},
  target?: GhTarget,
): GhSteps<ListResult<Repository>> {
  notAFlag('repoList owner', owner)
  checkTarget(target)
  const limit = opts.limit ?? 100
  checkLimit(limit)
  const visibility = opts.visibility
  if (visibility !== undefined && !['public', 'private', 'internal'].includes(visibility)) {
    throw new RangeError(`repoList: unknown visibility ${JSON.stringify(visibility)}`)
  }
  const asked = repoFields('repoList', opts.fields ?? REPO_FIELDS)
  const host = hostOf(target)
  const searching = opts.archived !== undefined || visibility === 'internal'
  const want = limit + 1
  return steps(true, function* () {
    if (!searching) {
      const document = `query RepositoryList($owner:String!,$first:Int!,$after:String,$privacy:RepositoryPrivacy){repositoryOwner(login:$owner){repositories(first:$first,after:$after,privacy:$privacy,ownerAffiliations:OWNER,orderBy:{field:PUSHED_AT,direction:DESC}){nodes{${repoSelection(asked)}} pageInfo{hasNextPage endCursor}}}}`
      const rows = yield* pages(want, (first, after) =>
        query(
          document,
          { owner, first, after, privacy: visibility?.toUpperCase() },
          host,
          (data) => {
            const repositoryOwner = field(data, 'repositoryOwner')
            if (repositoryOwner === null) return { nodes: [], next: null }
            return connection(field(repositoryOwner, 'repositories'))
          },
        ),
      )
      return limited(rows.map((r) => repository(r, asked)).filter(isRow), limit)!
    }
    // gh's search for these filters: the qualifiers by name, after its sort.
    const q = ['sort:updated-desc']
    if (opts.archived !== undefined) q.push(`archived:${String(opts.archived)}`)
    q.push('fork:true')
    if (visibility !== undefined) q.push(`is:${visibility}`)
    q.push(`user:${searchValue(owner)}`)
    const document = `query RepositoryListSearch($q:String!,$first:Int!,$after:String){search(type:REPOSITORY,query:$q,first:$first,after:$after){nodes{...on Repository{${repoSelection(asked)}}} pageInfo{hasNextPage endCursor}}}`
    const rows = yield* pages(Math.min(want, SEARCH_RESULT_CAP), (first, after) =>
      query(document, { q: q.join(' '), first, after }, host, (data) =>
        connection(field(data, 'search')),
      ),
    )
    return limited(rows.map((r) => repository(r, asked)).filter(isRow), limit, SEARCH_RESULT_CAP)!
  })
}

function isRow<T>(row: T | null): row is T {
  return row !== null
}

// ── labels ──────────────────────────────────────────────────────────────────

/**
 * Every label on the repository, oldest first as gh's `label list` reads
 * them, up to `limit` (default 1000; gh's own default is 30).
 */
export function labelList(
  opts: { limit?: number | undefined } = {},
  target?: GhTarget,
): GhSteps<ListResult<Label>> {
  const limit = opts.limit ?? 1000
  checkLimit(limit)
  const where = locate(target)
  return steps(true, function* () {
    const at = yield* where()
    const document =
      'query LabelList($owner:String!,$name:String!,$first:Int!,$after:String){repository(owner:$owner,name:$name){labels(first:$first,after:$after,orderBy:{field:CREATED_AT,direction:ASC}){nodes{name color description} pageInfo{hasNextPage endCursor}}}}'
    const rows = yield* pages(limit + 1, (first, after) =>
      query(document, { owner: at.owner, name: at.name, first, after }, at.host, (data) =>
        connection(field(field(data, 'repository'), 'labels')),
      ),
    )
    return limited(parseLabels(rows), limit)!
  })
}

/** A label to create. `color` is hex digits such as `d73a4a` (a leading `#` is dropped, as gh does). */
export interface CreateLabelOptions {
  name: string
  color: string
  description: string
}

/** `repos/<owner>/<name>/labels[/<label>]`, with the label's name escaped. */
function labelsPath(at: Place, name?: string): string {
  const base = `repos/${at.owner}/${at.name}/labels`
  return name === undefined ? base : `${base}/${encodeURIComponent(name)}`
}

/** GitHub's answer to a label that already exists: 422 with one `already_exists` error on `name`. */
function alreadyExists(body: unknown): boolean {
  const errors = (body as { errors?: unknown } | null)?.errors
  if (!Array.isArray(errors) || errors.length !== 1) return false
  const e = errors[0] as { field?: unknown; code?: unknown } | null
  return e?.field === 'name' && e.code === 'already_exists'
}

/**
 * Create a label, as `gh label create <name> --color --description --force`
 * does: when the label already exists, its color and description are set to
 * these instead, so the call is safe to repeat. An empty `description` leaves
 * an existing label's description as it is, as gh does.
 */
export function createLabel(opts: CreateLabelOptions, target?: GhTarget): GhSteps<void> {
  notAFlag('createLabel name', opts.name)
  const color = opts.color.replace(/^#/, '')
  const where = locate(target)
  return steps(false, function* () {
    const at = yield* where()
    const created = yield* ask(
      rest('POST', labelsPath(at), {
        body: { name: opts.name, description: opts.description, color },
        host: at.host,
        answer: alreadyExists,
      }),
    )
    if (created.ok) return
    yield* ask(
      rest('PATCH', labelsPath(at, opts.name), {
        body: changes(color, opts.description),
        host: at.host,
      }),
    )
  })
}

/** The label fields gh sends to change a label: only the ones given and not empty. */
function changes(
  color: string | undefined,
  description: string | undefined,
): Record<string, string> {
  const body: Record<string, string> = {}
  if (description !== undefined && description !== '') body['description'] = description
  if (color !== undefined && color !== '') body['color'] = color
  return body
}

/**
 * Change a label's color or description, as `gh label edit <name>` does. A
 * field not given, or given as `''`, is left as it is. Throws `RangeError`
 * when that leaves nothing to change, where gh refuses the call.
 */
export function editLabel(
  name: string,
  opts: { color?: string | undefined; description?: string | undefined },
  target?: GhTarget,
): GhSteps<void> {
  notAFlag('editLabel name', name)
  const body = changes(opts.color?.replace(/^#/, ''), opts.description)
  if (Object.keys(body).length === 0) {
    throw new RangeError('editLabel: give a color or a description to change')
  }
  const where = locate(target)
  return steps(false, function* () {
    const at = yield* where()
    yield* ask(rest('PATCH', labelsPath(at, name), { body, host: at.host }))
  })
}

// ── searchPrs ───────────────────────────────────────────────────────────────

/** How many hits a REST search page holds at most. */
const SEARCH_PAGE = 100

/** One REST search item in the shape `parsePrSearchHit` reads, the shape gh's `search prs --json` prints. */
function searchHit(item: unknown, fields: readonly string[]): PrSearchHit | null {
  if (item === null || typeof item !== 'object') return null
  const rec = item as Record<string, unknown>
  const user = rec['user'] as Record<string, unknown> | null | undefined
  const repositoryUrl = typeof rec['repository_url'] === 'string' ? rec['repository_url'] : ''
  const mergedAt = (rec['pull_request'] as Record<string, unknown> | null | undefined)?.[
    'merged_at'
  ]
  const exported: Record<string, unknown> = {
    number: rec['number'],
    title: rec['title'],
    // gh calls a merged pull request `merged`, where search says `closed`.
    state: typeof mergedAt === 'string' && mergedAt !== '' ? 'merged' : rec['state'],
    url: rec['html_url'],
    isDraft: rec['draft'],
    repository: { nameWithOwner: repositoryUrl.split('/').slice(-2).join('/') },
    author:
      user === null || user === undefined
        ? null
        : { login: user['login'], is_bot: user['type'] === 'Bot' },
    labels: rec['labels'],
    createdAt: rec['created_at'],
    updatedAt: rec['updated_at'],
    closedAt: rec['closed_at'],
  }
  return parsePrSearchHit(Object.fromEntries(fields.map((f) => [f, exported[f]])))
}

/**
 * Pull requests across repositories, found by GitHub search as gh's `search
 * prs` finds them (REST `search/issues`), with GitHub's search syntax in
 * `query` (it may start with `-`, as in `-label:bug`). `query` is grouped in
 * parentheses ahead of the qualifiers the options add, so an `OR` in it
 * cannot escape them.
 *
 * The host comes from the target. The target's repo is not used, so pass
 * `opts.repo` or `opts.owner` to narrow. GitHub search returns at most 1000
 * hits, so 1000 hits read as `truncated`. Every field in `opts.fields` must
 * be one {@link SEARCH_PR_FIELDS} lists, or it throws `RangeError`.
 */
export function searchPrs(
  search: string,
  opts: SearchPrsOptions = {},
  target?: GhTarget,
): GhSteps<ListResult<PrSearchHit>> {
  checkTarget(target)
  const limit = opts.limit ?? 100
  checkLimit(limit)
  const fields = withFields(opts.fields ?? SEARCH_PR_FIELDS, ['number'])
  for (const f of fields) {
    if (!(SEARCH_PR_FIELDS as readonly string[]).includes(f)) {
      throw new RangeError(
        `searchPrs: ${JSON.stringify(f)} is not a field PrSearchHit reads; use one of ${SEARCH_PR_FIELDS.join(', ')}`,
      )
    }
  }
  if (opts.owner !== undefined) notAFlag('searchPrs owner', opts.owner)
  if (opts.repo !== undefined) checkTarget({ repo: opts.repo })
  // gh's qualifiers for these options, by name.
  const q: string[] = []
  if (opts.state === 'merged') q.push('is:merged')
  if (opts.repo !== undefined) q.push(`repo:${opts.repo}`)
  if (opts.state === 'open' || opts.state === 'closed') q.push(`state:${opts.state}`)
  q.push('type:pr')
  if (opts.owner !== undefined) q.push(`user:${searchValue(opts.owner)}`)
  const own = search.trim()
  const text = own === '' ? q.join(' ') : `( ${own} ) ${q.join(' ')}`
  const host = hostOf(target)
  // Search answers at most 1000, so ask for at most that. 1000 hits then read
  // as truncated: search may hold more.
  const want = Math.min(limit + 1, SEARCH_RESULT_CAP)
  const perPage = Math.min(want, SEARCH_PAGE)
  return steps(true, function* () {
    const items: unknown[] = []
    for (let page = 1; items.length < want; page += 1) {
      const pageItems = yield* ask(searchPage(text, perPage, page, host))
      items.push(...pageItems!.slice(0, want - items.length))
      if (pageItems!.length < perPage) break
    }
    const hits = items.map((i) => searchHit(i, fields)).filter(isRow)
    return limited(hits, limit, SEARCH_RESULT_CAP)!
  })
}

/** One page of `search/issues`: its `items`. */
function searchPage(
  text: string,
  perPage: number,
  page: number,
  host: string | undefined,
): GhVerb<unknown[] | null> {
  return {
    argv: [
      'api',
      '-X',
      'GET',
      'search/issues',
      '-f',
      `q=${text}`,
      '-f',
      `per_page=${perPage}`,
      '-f',
      `page=${page}`,
    ],
    checked: false,
    readOnly: true,
    env: host === undefined ? undefined : { GH_HOST: host },
    parse(r) {
      if (r.exitCode !== 0) return null
      try {
        const items = (JSON.parse(r.stdout) as { items?: unknown } | null)?.items
        return Array.isArray(items) ? items : null
      } catch {
        return null
      }
    },
  }
}
