/** Pull requests from GitHub, through `gh`. */

import type { Gh, PullRequest } from '@osdlc/typed-gh'

import type { PRInfo } from '../types.ts'
import { errorText } from '../util.ts'
import { timedOut } from './limits.ts'
import {
  forgeRepository,
  HOME_HOSTS,
  type ForgeTarget,
  type ForgeUser,
  type PrProvider,
} from './types.ts'

/** The fields classification consults. Asking for more costs latency. */
const FIELDS = [
  'number',
  'state',
  'mergedAt',
  'headRefName',
  'headRefOid',
  'baseRefName',
  'isCrossRepository',
  'headRepositoryOwner',
  'title',
  'url',
  'author',
] as const

/** The most PRs one listing of every state reads, newest first. */
export const PR_LIMIT = 300

/**
 * The most open PRs one listing reads. Open PRs are what gate a delete, and a
 * repository has few of them; a listing that reaches this is incomplete.
 */
export const OPEN_PR_LIMIT = 1000

/**
 * A provider over `@osdlc/typed-gh`'s `prList` (`gh api`), aimed at the
 * remote the sweep judges (`owner/name`, on its host), not the repository
 * `gh` would pick from the checkout's remotes (`upstream` over `origin`). A
 * remote with no project in its URL is listed as the repository the
 * checkout is a clone of, as gh says.
 *
 * It reads every open PR (up to {@link OPEN_PR_LIMIT}) and the newest
 * {@link PR_LIMIT} of any state, so an old open PR is not lost to newer merged
 * ones. The listing is incomplete, and says so, when the open PRs hit their
 * cap, when one branch has more than {@link PR_LIMIT} PRs, and when the
 * repository's fork status cannot be read.
 *
 * PRs opened from a fork live in the parent they target. For a fork, the
 * parent's PRs whose head repository is the fork are listed too, by the owner
 * the fork has now or the one its remote URL names, under the
 * same caps, and count for the fork's branches; a parent listing that fails
 * or is capped leaves the listing incomplete, as does a fork whose parent
 * cannot be named. A listing `gh` fails, such as one for
 * a repository the signed-in account cannot see, throws with `gh`'s reason.
 *
 * A repository's canonical name is the `full_name` and host that `gh api
 * repos/{owner}/{repo}` answers with, read in the same call as its fork
 * status. The API follows a rename, and the host is the one gh asked: not the
 * remote URL's for an SSH alias, nor for a host gh is not signed in to.
 */
export function githubProvider(gh: Gh): PrProvider {
  // Fork status and current name per repository, from one `repos/{owner}/{repo}`
  // call: they do not change between one listing and the next.
  const repos = new Map<string, RepoMeta>()
  const metaOnce = (client: Gh, key: string): RepoMeta => {
    if (!repos.has(key)) repos.set(key, metaOf(client))
    return repos.get(key)!
  }
  // Each repository's listing, per branch: a parent judged as a remote of its
  // own is listed once, for itself and for its forks.
  const listings = new Map<string, Listing | null>()
  // Whether gh is signed in to a host, per host. A remote's host can be an SSH
  // alias (`git@github-work:acme/app.git`) that gh maps to the real host itself.
  const known = new Map<string, boolean>()
  const signedInAt = (client: Gh, host: string): boolean => {
    let answer = known.get(host)
    if (answer === undefined) {
      try {
        answer = client.withHostname(host).authenticated()
      } catch (err) {
        // An alias that is no host name, such as `github_work`.
        if (!(err instanceof RangeError)) throw err
        answer = false
      }
      known.set(host, answer)
    }
    return answer
  }
  /**
   * `gh` aimed at `target`'s repository, on its host when gh is signed in
   * there; otherwise gh's own host rules apply. Never for github.com: gh
   * signed in only to a company's server would list the repository of the
   * same name there.
   */
  const clientFor = (root: string, target: ForgeTarget): Gh => {
    let client = gh.at(root)
    if (target.project !== null) client = client.withRepo(target.project)
    if (target.project !== null && target.host !== null) {
      if (target.host === HOME_HOSTS.github || signedInAt(client, target.host)) {
        client = client.withHostname(target.host)
      }
    }
    return client
  }
  const listOnce = (client: Gh, key: string, branch: string | undefined): Listing | null => {
    const at = `${key}\0${branch ?? ''}`
    if (!listings.has(at)) listings.set(at, listing(client, branch))
    return listings.get(at)!
  }
  return {
    name: 'github',
    words: { tool: 'gh', noun: 'PR', listing: 'gh api' },
    probe(root, { host }) {
      const at = gh.at(root)
      const version = at.raw(['--version'])
      if (timedOut(version)) return { available: true, authenticated: false }
      if (version.exitCode !== 0) return { available: false, authenticated: false }
      // The remote's own host: `gh auth status` alone passes on a login
      // somewhere else, and fails on a broken one there. A host gh does not
      // know can be an SSH alias, so there any login will do, but not for
      // github.com, which is no alias.
      const authenticated =
        (host !== null && signedInAt(at, host)) ||
        (host !== HOME_HOSTS.github && at.authenticated())
      return { available: true, authenticated }
    },
    signedInTo(root, host) {
      const at = gh.at(root)
      return at.installed() && signedInAt(at, host)
    },
    listPrs(root, target, branch) {
      const client = clientFor(root, target)
      const host = target.host ?? ''
      const own = listOnce(client, `${host}/${target.project ?? root}`, branch)
      if (own === null) return null
      const incomplete = capReasons(own, branch, null)
      // A fork's head branch is not this repository's branch, whatever its name.
      const rows = own.rows.filter((r) => !r.isCrossRepository)
      const parents: PullRequest[] = []
      let parentRepository: string | null = null
      if (target.project !== null) {
        const key = `${host}/${target.project}`
        const { fork, name } = metaOnce(client, key)
        if (fork.kind === 'unknown') {
          incomplete.push('whether the repository is a fork could not be read')
        } else if (fork.kind === 'fork' && fork.parent === null) {
          incomplete.push(
            'the repository is a fork of its parent, and PRs from it to its parent are not listed',
          )
        } else if (fork.kind === 'fork' && fork.parent !== null) {
          // A PR from a fork lives in the parent it targets: read the parent's
          // PRs whose head repository is this fork.
          const parent = fork.parent
          // After the fork moved to another owner, GitHub names the new one.
          const owners = [target.project, name?.project ?? target.project].map((project) =>
            project.split('/')[0]!.toLowerCase(),
          )
          let theirs: Listing | null = null
          let why = 'the listing gave no reason'
          try {
            theirs = listOnce(client.withRepo(parent), `${host}/${parent}`, branch)
          } catch (err) {
            why = errorText(err)
          }
          if (theirs === null) {
            incomplete.push(
              `the repository is a fork of ${parent}, whose PRs could not be listed (${why})`,
            )
          } else {
            incomplete.push(...capReasons(theirs, branch, parent))
            parentRepository = forgeRepository({ host: target.host, project: parent })
            parents.push(
              ...theirs.rows.filter(
                (r) =>
                  r.isCrossRepository &&
                  owners.includes(r.headRepositoryOwner?.toLowerCase() ?? ''),
              ),
            )
          }
        }
      }

      const toPr =
        (repository: string | null) =>
        (row: PullRequest): PRInfo => ({
          number: row.number,
          state: row.state,
          mergedAt: row.mergedAt,
          headRef: row.headRefName,
          headOid: row.headRefOid,
          baseRef: row.baseRefName,
          title: row.title,
          url: row.url,
          author: row.author?.login ?? null,
          repository,
        })
      const prs = [
        ...rows.map(toPr(forgeRepository(target))),
        ...parents.map(toPr(parentRepository)),
      ].filter((pr) => pr.headRef !== '')
      return incomplete.length === 0 ? prs : { prs, incomplete: incomplete.join('; ') }
    },
    canonicalName(root, target) {
      if (target.project === null) return null
      return metaOnce(clientFor(root, target), `${target.host ?? ''}/${target.project}`).name
    },
    whoami(root, target) {
      return signedInUser(clientFor(root, target))
    },
  }
}

/**
 * The account `gh` is signed in as (`gh api user`), with the emails GitHub
 * tells: the public one, the verified ones when the token has the
 * `user:email` scope (`gh api user/emails`), and the two no-reply addresses a
 * commit made on the web carries, on the host that answered (read off the
 * account's `html_url`, so an SSH alias that gh sends to github.com gets
 * github.com's). Null when `gh` cannot say.
 */
function signedInUser(client: Gh): ForgeUser | null {
  const user = client.api('user')
  const body = user.body
  if (!user.ok || typeof body !== 'object' || body === null) return null
  const { login, id, email, html_url } = body as Record<string, unknown>
  if (typeof login !== 'string' || login === '') return null
  const emails = new Set<string>()
  if (typeof email === 'string' && email !== '') emails.add(email.toLowerCase())
  const site = typeof html_url === 'string' ? hostOf(html_url) : null
  if (site !== null) {
    const noreply = `users.noreply.${site}`
    emails.add(`${login}@${noreply}`.toLowerCase())
    if (typeof id === 'number') emails.add(`${id}+${login}@${noreply}`.toLowerCase())
  }
  const listed = client.api('user/emails')
  if (listed.ok && Array.isArray(listed.body)) {
    for (const entry of listed.body as unknown[]) {
      const e = entry as { email?: unknown; verified?: unknown } | null
      if (e?.verified === true && typeof e.email === 'string') emails.add(e.email.toLowerCase())
    }
  }
  return { login, emails: [...emails] }
}

/** The host of `url`, lower-cased; null when it is not a URL. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase() || null
  } catch {
    return null
  }
}

/** One repository's PRs, and whether a cap cut the listing short. */
interface Listing {
  rows: PullRequest[]
  /** More open PRs than {@link OPEN_PR_LIMIT}. */
  openCapped: boolean
  /** With a branch: more PRs of that head than {@link PR_LIMIT}. */
  headCapped: boolean
}

/**
 * Every open PR and the newest {@link PR_LIMIT} of any state, or a branch's
 * PRs only. A branch narrows the listing to its own PRs, so its one listing
 * is whole unless that branch alone has more PRs than the cap.
 */
function listing(client: Gh, branch: string | undefined): Listing | null {
  const rows: PullRequest[] = []
  let openCapped = false
  if (branch === undefined) {
    const open = client.prList({ state: 'open', limit: OPEN_PR_LIMIT, fields: FIELDS })
    if (open === null) return null
    rows.push(...open.rows)
    openCapped = open.truncated
  }
  const all = client.prList({ state: 'all', limit: PR_LIMIT, fields: FIELDS, head: branch })
  if (all === null) return null
  rows.push(...all.rows)
  return { rows, openCapped, headCapped: branch !== undefined && all.truncated }
}

/** Why `l` may leave PRs out, naming the repository `name` (null: the one listed for). */
function capReasons(l: Listing, branch: string | undefined, name: string | null): string[] {
  const out: string[] = []
  if (l.openCapped) out.push(`${name ?? 'the repository'} has more than ${OPEN_PR_LIMIT} open PRs`)
  if (l.headCapped) {
    const where = name === null ? '' : ` in ${name}`
    out.push(`more than ${PR_LIMIT} PRs${where} have the head ${branch}`)
  }
  return out
}

/** Whether a repository is a fork, and of which parent when GitHub names it. */
type Fork = { kind: 'not-fork' } | { kind: 'unknown' } | { kind: 'fork'; parent: string | null }

/** What one `repos/{owner}/{repo}` call says about a repository. */
interface RepoMeta {
  fork: Fork
  /** Its current host and `owner/name`, following a rename; null when the call failed. */
  name: ForgeTarget | null
}

/** The client's repository's fork status and current name; `unknown` and null when it could not be read. */
function metaOf(client: Gh): RepoMeta {
  const answer = client.api('repos/{owner}/{repo}')
  const body = answer.body
  if (!answer.ok || typeof body !== 'object' || body === null) {
    return { fork: { kind: 'unknown' }, name: null }
  }
  const { fork, parent, full_name, html_url } = body as {
    fork?: unknown
    parent?: { full_name?: unknown } | null
    full_name?: unknown
    html_url?: unknown
  }
  const name: ForgeTarget | null =
    typeof full_name === 'string' && typeof html_url === 'string' && URL.canParse(html_url)
      ? { host: new URL(html_url).hostname.toLowerCase(), project: full_name }
      : null
  if (fork !== true) return { fork: { kind: 'not-fork' }, name }
  return {
    fork: { kind: 'fork', parent: typeof parent?.full_name === 'string' ? parent.full_name : null },
    name,
  }
}
