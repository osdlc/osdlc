/**
 * Merge requests from GitLab, through `glab api`.
 *
 * The REST listing, not `glab mr list`: it carries the source and target
 * project ids, which is how a fork's merge request is told apart, and it takes
 * an explicit host and project, so a checkout with several remotes is read
 * against the one the sweep measures.
 */

import {
  parseJsonResult,
  runFailed,
  runJson,
  stderrOrError,
  type CommandResult,
  type CommandRunner,
} from '@osdlc/command-seam'

import type { PRInfo } from '../types.ts'
import { OPEN_PR_LIMIT, PR_LIMIT } from './github.ts'
import { timedOut } from './limits.ts'
import { forgeRepository, type PrProvider } from './types.ts'

const PER_PAGE = 100

/** GitLab's states, as the GitHub names classification reads. A locked MR is an open one mid-update. */
const STATE: Record<string, string> = {
  opened: 'OPEN',
  locked: 'OPEN',
  merged: 'MERGED',
  closed: 'CLOSED',
}

/** The fields of a merge request this reads. */
interface MergeRequest {
  iid: number
  state: string
  source_branch: string
  target_branch: string
  sha?: string | null
  merged_at?: string | null
  web_url?: string
  title?: string
  source_project_id: number
  target_project_id: number
  author?: { username?: unknown } | null
}

/** Absent, or of the given type (null counting where `nullable`). */
function optional(value: unknown, type: 'string' | 'object', nullable = false): boolean {
  return value === undefined || (nullable && value === null) || typeof value === type
}

function isMergeRequest(value: unknown): value is MergeRequest {
  if (typeof value !== 'object' || value === null) return false
  const mr = value as Record<string, unknown>
  return (
    optional(mr['sha'], 'string', true) &&
    optional(mr['merged_at'], 'string', true) &&
    optional(mr['web_url'], 'string') &&
    optional(mr['title'], 'string') &&
    optional(mr['author'], 'object', true) &&
    typeof mr['iid'] === 'number' &&
    typeof mr['state'] === 'string' &&
    typeof mr['source_branch'] === 'string' &&
    typeof mr['target_branch'] === 'string' &&
    typeof mr['source_project_id'] === 'number' &&
    typeof mr['target_project_id'] === 'number'
  )
}

/** One merge request as a {@link PRInfo}, or null for a fork's or an unknown state's. */
export function mergeRequestToPr(mr: MergeRequest): PRInfo | null {
  // A fork's source branch is not this repository's branch, whatever its name.
  if (mr.source_project_id !== mr.target_project_id) return null
  const state = STATE[mr.state]
  if (state === undefined || mr.source_branch === '') return null
  return {
    number: mr.iid,
    state,
    mergedAt: mr.merged_at ?? null,
    headRef: mr.source_branch,
    headOid: typeof mr.sha === 'string' && mr.sha !== '' ? mr.sha : null,
    baseRef: mr.target_branch,
    title: mr.title ?? '',
    url: mr.web_url ?? '',
    author: typeof mr.author?.username === 'string' ? mr.author.username : null,
  }
}

/** Exited 0 with all its output captured. */
function succeeded(result: CommandResult): boolean {
  return !runFailed(result)
}

/**
 * A provider over `glab`. It needs `target.project`. A listing it cannot
 * make or read throws with the reason: no project in the remote URL, `glab`'s
 * own error, or a page that cannot be read. By commit it asks
 * `projects/<path>/repository/commits/<sha>/merge_requests`.
 */
export function gitlabProvider(glab: CommandRunner): PrProvider {
  const run = (root: string, argv: string[]): CommandResult => glab.run(argv, { cwd: root })
  const hostArgs = (host: string | null): string[] => (host === null ? [] : ['--hostname', host])
  /**
   * `glab api <path>` read as a list, or a throw that says why: `glab`'s own
   * error, an answer cut short, or one that is not a list. `what` names the
   * answer (`page 2`). A failure whose output matches `none` is an empty list.
   */
  const apiList = (
    root: string,
    host: string | null,
    path: string,
    what: string,
    none?: RegExp,
  ): unknown[] => {
    const result = run(root, ['api', ...hostArgs(host), path])
    if (!succeeded(result)) {
      const reason = stderrOrError(result)
      if (none !== undefined && none.test(`${reason} ${result.stdout}`)) return []
      // Not stdout: an answer cut short is half a JSON listing, not a reason.
      throw new Error(
        result.outputIncomplete === true
          ? `${what} was cut short`
          : timedOut(result)
            ? '`glab` timed out and was stopped.'
            : reason || `glab exited ${String(result.exitCode)}`,
      )
    }
    const listed = parseJsonResult(result)
    if (!listed.ok || !Array.isArray(listed.value)) {
      throw new Error(`${what} is not a merge request list`)
    }
    return listed.value
  }
  /** `glab api <endpoint>` on `host`, parsed; null when it failed or is not JSON. */
  const api = (root: string, host: string | null, endpoint: string): unknown => {
    const parsed = runJson(glab, ['api', ...hostArgs(host), endpoint], { cwd: root })
    return parsed.ok ? parsed.value : null
  }
  return {
    name: 'gitlab',
    words: { tool: 'glab', noun: 'merge request', listing: 'glab api' },
    probe(root, target) {
      const version = run(root, ['--version'])
      if (timedOut(version)) return { available: true, authenticated: false }
      const available = succeeded(version)
      const authenticated =
        available && succeeded(run(root, ['auth', 'status', ...hostArgs(target.host)]))
      return { available, authenticated }
    },
    listPrs(root, target, branch) {
      if (target.project === null) throw new Error('the remote URL names no GitLab project')
      const project = encodeURIComponent(target.project)
      const page = (state: string, number: number): unknown[] => {
        const query = new URLSearchParams({
          state,
          per_page: String(PER_PAGE),
          page: String(number),
          order_by: 'updated_at',
          sort: 'desc',
        })
        if (branch !== undefined) query.set('source_branch', branch)
        // A failed, cut-short or unreadable page fails the listing: a missing
        // open MR would read as no MR.
        return apiList(
          root,
          target.host,
          `projects/${project}/merge_requests?${query.toString()}`,
          `page ${number}`,
        )
      }
      const prs: PRInfo[] = []
      /** Reads pages of `state` until one is short or `limit` is reached; true when it stopped at the limit. */
      const read = (state: string, limit: number): boolean => {
        for (let number = 1; (number - 1) * PER_PAGE < limit; number++) {
          const rows = page(state, number)
          for (const row of rows) {
            if (!isMergeRequest(row)) continue
            const pr = mergeRequestToPr(row)
            if (pr !== null) prs.push({ ...pr, repository: forgeRepository(target) })
          }
          if (rows.length < PER_PAGE) return false
        }
        return true
      }
      // Open MRs first and to their own cap: they gate a delete, and the newest
      // `PR_LIMIT` of every state can leave an old one out. `locked` is an open MR
      // mid-update; the listing of every state below covers it.
      const cut = branch === undefined && read('opened', OPEN_PR_LIMIT)
      const more = read('all', PR_LIMIT)
      if (branch !== undefined && more) {
        return {
          prs,
          incomplete: `more than ${PR_LIMIT} merge requests have the source branch ${branch}`,
        }
      }
      return cut
        ? { prs, incomplete: `the project has ${OPEN_PR_LIMIT} or more open merge requests` }
        : prs
    },
    prsForCommit(root, target, sha) {
      if (target.project === null) throw new Error('the remote URL names no GitLab project')
      const project = encodeURIComponent(target.project)
      const rows = apiList(
        root,
        target.host,
        `projects/${project}/repository/commits/${sha}/merge_requests?per_page=${PER_PAGE}`,
        'the answer',
        // A commit GitLab does not have, such as one never pushed, has no merge requests.
        /Commit Not Found/i,
      )
      return rows.flatMap((row) => {
        const pr = isMergeRequest(row) ? mergeRequestToPr(row) : null
        return pr === null ? [] : [{ ...pr, repository: forgeRepository(target) }]
      })
    },
    /**
     * `glab api user`: the username, and the addresses GitLab shows the
     * account itself; `glab api user/emails` adds the confirmed secondary ones.
     */
    whoami(root, target) {
      const user = api(root, target.host, 'user') as Record<string, unknown> | null
      const login = user?.['username']
      if (typeof login !== 'string' || login === '') return null
      const emails = new Set<string>()
      for (const field of ['email', 'commit_email', 'public_email']) {
        const email = user?.[field]
        if (typeof email === 'string' && email !== '') emails.add(email.toLowerCase())
      }
      const listed = api(root, target.host, 'user/emails')
      for (const entry of Array.isArray(listed) ? (listed as unknown[]) : []) {
        const e = entry as { email?: unknown; confirmed_at?: unknown } | null
        if (typeof e?.email === 'string' && typeof e.confirmed_at === 'string') {
          emails.add(e.email.toLowerCase())
        }
      }
      return { login, emails: [...emails] }
    },
  }
}
