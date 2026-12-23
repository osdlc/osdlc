/**
 * What the sweep must know about a repository before it can classify anything:
 * where its main checkout is, its default remote and branch, the remotes whose
 * branches it judges and their default branches, and which provider can be
 * asked about each remote's pull requests.
 */

import { parseRemoteRepo, readRemote, type Git, type SshAliasResolver } from '@osdlc/typed-git'
import type { CommandRunner } from '@osdlc/command-seam'
import type { Gh } from '@osdlc/typed-gh'

import {
  chooseProvider,
  forgeRepository,
  forgeTarget,
  probeProvider,
  providers,
  type ForgeTarget,
  type PrProvider,
  type ProviderChoice,
  type ProviderName,
} from './providers/index.ts'
import { readableUrl, repositoryAddress } from './repository.ts'
import type { RemoteInfo, RepoInfo } from './types.ts'

/**
 * Thrown when a path names no repository, or names one whose default branch
 * cannot be determined. A single-repository caller lets it propagate; a
 * fan-out catches it and records an error row, because one unreadable
 * repository must not end the sweep.
 */
export class DiscoveryFailed extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DiscoveryFailed'
  }
}

/**
 * Read `hint`'s repository.
 *
 * The root is normalised through `--git-common-dir`, so pointing the sweep at
 * a linked worktree inventories the repository that worktree belongs to.
 *
 * The default remote is `origin`, else the remote the local default branch
 * tracks, else the only remote; a repository with several remotes and none of
 * those has none. The local default branch comes from the default remote's
 * own HEAD, falling back to probing `main` then `master` — a remote whose HEAD
 * was never set is an ordinary state, not a failure.
 *
 * `remotes` names the remotes whose branches are judged: a name, `''` for the
 * default remote, `*` for every remote. A name the repository lacks, or `''`
 * where several remotes leave no default, fails the repository; `''` in a
 * repository with no remote names none. Their default branches are
 * read here when their refs are on disk; {@link resolveRemoteDefaults} reads
 * the rest after the fetch.
 */
export function discoverRepo(
  hint: string,
  opts: {
    /** The remotes whose branches are judged. Default none. */
    remotes?: readonly string[] | undefined
    /** The remote whose default branch every row is judged against instead. */
    against?: string | null | undefined
    /**
     * Remotes to read without judging them, where the repository has them: the
     * ones a plan's sweep fetched, whose branches can still hold a worktree's work.
     */
    alsoRead?: readonly string[] | undefined
    /** False is `provider: 'none'`, whatever `provider` says. */
    allowProvider?: boolean
    /** Which provider to ask for pull requests. Defaults to `auto`, by the remote's host. */
    provider?: ProviderChoice | undefined
    git: Git
    gh: Gh
    /** The `glab` runner for the GitLab provider. Defaults to the real binary. */
    glab?: CommandRunner | undefined
    /** The providers to choose from. Defaults to {@link providers} over `gh` and `glab`. */
    providers?: Record<ProviderName, PrProvider> | undefined
  },
): RepoInfo {
  const { git, gh } = opts
  const allowProvider = opts.allowProvider ?? true

  // `topLevel()` answers null for exit 128 only — "this is not a repository",
  // which is the answer to the question. Any other git failure throws.
  const top = git.at(hint).topLevel()
  if (top === null) throw new DiscoveryFailed(`not a git repository: ${hint}`)

  // Pointing the sweep at a linked worktree inventories the repository that
  // worktree belongs to, not the worktree alone.
  const root = git.at(top).mainCheckout() ?? top
  const at = git.at(root)

  // We are provably inside a repository by now, so a failure here is a
  // failure, not "no remotes".
  const all = at.remotes()
  const remote = defaultRemote(at, all)

  let mainBranch = remote === null ? null : remoteHead(at, remote)
  if (mainBranch === null) {
    for (const candidate of ['main', 'master']) {
      if (at.resolveRef(`refs/heads/${candidate}`) !== null) {
        mainBranch = candidate
        break
      }
    }
  }
  if (mainBranch === null) {
    throw new DiscoveryFailed(`could not determine the default branch of ${root}`)
  }

  const names: string[] = []
  for (const asked of opts.remotes ?? []) {
    if (asked === '*') names.push(...all)
    else if (asked === '') {
      // A repository with no remote has no remote branches, which is no error
      // in a sweep across many checkouts.
      if (remote === null && all.length === 0) continue
      if (remote === null) {
        throw new DiscoveryFailed(
          `${root} has no default remote (no origin, and ${all.length} remotes); name one with --remote=<name>`,
        )
      }
      names.push(remote)
    } else if (all.includes(asked)) names.push(asked)
    else throw new DiscoveryFailed(`${root} has no remote named ${asked}`)
  }
  const against = opts.against ?? null
  if (against !== null && !all.includes(against)) {
    throw new DiscoveryFailed(`--against ${against}: ${root} has no remote of that name`)
  }

  // Installed and signed in are probed separately: "not installed" and "not
  // authenticated" send a person somewhere different.
  const choice: ProviderChoice = allowProvider ? (opts.provider ?? 'auto') : 'none'
  const known = probedOnce(opts.providers ?? providers({ gh, glab: opts.glab }))
  const scoped = [...new Set(names)]
  const urls = new Map<string, string | null>()
  const touched = [
    ...new Set([
      ...(remote === null ? [] : [remote]),
      ...scoped,
      ...(against === null ? [] : [against]),
      ...(opts.alsoRead ?? []).filter((name) => all.includes(name)),
    ]),
  ]
  for (const name of touched) {
    const url = at.try.remoteGetUrl(name)
    urls.set(name, url.ok && typeof url.value === 'string' ? url.value : null)
  }
  const urlOf = (name: string): string | null => urls.get(name) ?? null
  if (choice === 'github' || choice === 'gitlab') {
    const kinds = new Set(
      scoped
        .map((name) => chooseProvider('auto', forgeTarget(urlOf(name))))
        .filter((k) => k !== null),
    )
    if (kinds.size > 1) {
      throw new DiscoveryFailed(
        `--provider ${choice} would ask one forge about remotes on ${[...kinds].join(' and ')} hosts; leave --provider at auto`,
      )
    }
  }
  // With no default remote, the local rows' provider is the one `choice`
  // names for no host: none for `auto`. With no remote rows, `auto` asks only
  // a provider that serves the default remote's host.
  const localOnly = scoped.length === 0
  const probe = (name: string | null) =>
    probeProvider(choice, root, forgeTarget(name === null ? null : urlOf(name)), known, {
      localOnly,
    })

  // A short name for the report's header, so a fan-out over long paths stays
  // readable.
  const slug = remote === null ? null : remoteSlugOf(urlOf(remote))
  const provider = probe(remote)
  const { host } = forgeTarget(remote === null ? null : urlOf(remote))
  const passedOver =
    provider !== null || choice !== 'auto' || host === null
      ? null
      : known[chooseProvider('auto', { host, project: null })!].words.tool

  return {
    root,
    slug,
    mainBranch,
    remote,
    currentBranch: at.currentBranch() ?? 'HEAD',
    provider,
    ...(passedOver === null ? {} : { notAsked: { tool: passedOver, host: host! } }),
    fetchedRemotes: [],
    allRemotes: all,
    // Another remote's default branch is read after the fetch, by
    // resolveRemoteDefaults: until then it is ''. Only a judged remote's
    // provider is asked.
    remotes: touched.map((name) => ({
      name,
      judged: scoped.includes(name),
      defaultBranch: name === remote ? mainBranch : '',
      slug: remoteSlugOf(urlOf(name)),
      repository: forgeRepository(forgeTarget(urlOf(name))),
      address: repositoryAddress(urlOf(name)),
      canonical: null,
      provider: name === remote ? provider : scoped.includes(name) ? probe(name) : null,
    })),
    against,
  }
}

/**
 * `info` with the canonical name of each remote in `ask`: what its signed-in
 * provider calls the repository now, so a checkout whose remote still names a
 * repository by its old name is known for a checkout of the renamed one. A
 * remote with no provider of its own (the `against` remote) is asked of the
 * one `choice` names for it, where another remote's probe found that signed in.
 *
 * `names` holds the answers by provider and address, so a sweep across many
 * checkouts asks once per distinct address. A remote with no address, no
 * provider, or a provider that is not signed in or cannot say keeps
 * `canonical: null`, and so does one whose URL has a port of its own, which a
 * provider's CLI is not told; `unanswered` names the slugs a provider was asked
 * about and could not say.
 *
 * An answer from another host than the URL's counts only when the URL is an
 * SSH one whose host ssh's config maps to that host. `gh`, not signed in to
 * the URL's host, asks its own default one, where `acme/app` can be someone
 * else's repository.
 */
export function withCanonicalNames(
  info: RepoInfo,
  all: Record<ProviderName, PrProvider>,
  opts: {
    ask: ReadonlySet<string>
    names: Map<string, ForgeTarget | null>
    choice: ProviderChoice
    git: Git
    resolveAlias: SshAliasResolver
  },
): { info: RepoInfo; unanswered: string[] } {
  const unanswered = new Set<string>()
  const urlOf = (remote: RemoteInfo): string | null => {
    const url = opts.git.at(info.root).try.remoteGetUrl(remote.name)
    return url.ok ? url.value : null
  }
  /** The provider to ask about `remote`, and the repository to ask it for. */
  const asked = (remote: RemoteInfo): { name: ProviderName; target: ForgeTarget } | null => {
    if (remote.provider !== null) {
      return remote.provider.authenticated
        ? { name: remote.provider.name, target: remote.provider }
        : null
    }
    const target = forgeTarget(urlOf(remote))
    const name = chooseProvider(opts.choice, target)
    const signedIn = info.remotes.some((r) => r.provider?.name === name && r.provider.authenticated)
    return name === null || !signedIn ? null : { name, target }
  }
  const canonicalOf = (remote: RemoteInfo): string | null => {
    const { address, slug } = remote
    if (!opts.ask.has(remote.name) || address == null || slug === null) return null
    const host = address.slice(0, address.indexOf('/'))
    if (host.includes(':')) return null
    const at = asked(remote)
    if (at === null || at.target.project === null) return null
    const provider = all[at.name]
    if (provider.canonicalName === undefined) return null
    const key = `${at.name}\0${address}`
    if (!opts.names.has(key)) {
      opts.names.set(key, provider.canonicalName(info.root, at.target))
    }
    const answer = opts.names.get(key)!
    const from = answer?.host ?? host
    const known =
      answer?.project != null &&
      (from === host || readRemote(urlOf(remote) ?? '', opts.resolveAlias)?.host === from)
    if (!known) {
      unanswered.add(slug)
      return null
    }
    return slugAt(from, answer.project!)
  }
  const remotes = info.remotes.map((r) => ({ ...r, canonical: canonicalOf(r) }))
  return { info: { ...info, remotes }, unanswered: [...unanswered] }
}

/**
 * `all` with each provider's probe and `signedInTo` asked once per host: they
 * answer whether the CLI is installed and signed in, which does not change
 * from one remote on that host to the next. A sweep shares one across its
 * repositories, so a sweep of many checkouts asks once per host.
 */
export function probedOnce(
  all: Record<ProviderName, PrProvider>,
): Record<ProviderName, PrProvider> {
  const answers = new Map<string, ReturnType<PrProvider['probe']>>()
  const served = new Map<string, boolean>()
  const wrap = (p: PrProvider): PrProvider => ({
    ...p,
    probe(root, target) {
      const key = `${p.name}\0${target.host ?? ''}`
      let answer = answers.get(key)
      if (answer === undefined) {
        answer = p.probe(root, target)
        answers.set(key, answer)
      }
      return answer
    },
    ...(p.signedInTo === undefined
      ? {}
      : {
          signedInTo(root: string, host: string) {
            const key = `${p.name}\0${host}`
            let answer = served.get(key)
            if (answer === undefined) {
              answer = p.signedInTo!(root, host)
              served.set(key, answer)
            }
            return answer
          },
        }),
  })
  return { github: wrap(all.github), gitlab: wrap(all.gitlab) }
}

/**
 * `info` with the default branch of every remote other than the default one
 * read, after the fetch, so a remote fetched for the first time has its refs.
 * Throws {@link DiscoveryFailed} for one it cannot tell: a remote's default
 * branch is never a candidate, so the sweep must know which it is.
 */
export function resolveRemoteDefaults(info: RepoInfo, git: Git): RepoInfo {
  const at = git.at(info.root)
  const unread = info.remotes.filter((r) => r.defaultBranch === '').map((r) => r.name)
  const defaults = remoteDefaults(at, unread)
  const known = (name: string, branch: string): string => {
    if (branch !== '') return branch
    const found = defaults.get(name) ?? null
    if (found === null) {
      const fix =
        at.refs(`refs/remotes/${name}/`).length === 0
          ? `it has no remote-tracking refs: fetch it (\`--fetch\`, or judge its branches with \`--remote=${name}\` without \`--offline\`)`
          : `set it with \`git remote set-head ${name} --auto\``
      throw new DiscoveryFailed(`could not tell the default branch of remote ${name}; ${fix}`)
    }
    return found
  }
  return {
    ...info,
    remotes: info.remotes.map((r) => ({ ...r, defaultBranch: known(r.name, r.defaultBranch) })),
  }
}

/** `origin`, else the remote the local `main` or `master` tracks, else the only remote; null otherwise. */
function defaultRemote(at: Git, all: readonly string[]): string | null {
  if (all.includes('origin')) return 'origin'
  for (const branch of ['main', 'master']) {
    const tracked = at.configGet(`branch.${branch}.remote`)
    if (tracked && all.includes(tracked)) return tracked
  }
  return all.length === 1 ? all[0]! : null
}

/** What `refs/remotes/<remote>/HEAD` points at, or null when it was never set. */
function remoteHead(at: Git, remote: string): string | null {
  const head = at.symbolicRef(`refs/remotes/${remote}/HEAD`)
  const prefix = `refs/remotes/${remote}/`
  return head?.startsWith(prefix) === true ? head.slice(prefix.length) : null
}

/**
 * Each of `remotes`' default branches: what `refs/remotes/<remote>/HEAD`
 * points at, else `main`, then `master`, where the remote has them; null for
 * none. One `for-each-ref` reads them all, where asking each remote took up to
 * three calls.
 */
function remoteDefaults(at: Git, remotes: readonly string[]): Map<string, string | null> {
  const out = new Map<string, string | null>()
  if (remotes.length === 0) return out
  const lines = at.forEachRef(
    remotes.map((r) => `refs/remotes/${r}/`),
    { format: '%(refname)%09%(symref)' },
  )
  const refs = new Map(
    lines.map((line) => {
      const [ref = '', target = ''] = line.split('\t')
      return [ref, target] as const
    }),
  )
  for (const remote of remotes) {
    const prefix = `refs/remotes/${remote}/`
    // Whole ref names, so `origin/mirror/main` is never `origin`'s `main`.
    const head = refs.get(`${prefix}HEAD`)
    const fromHead = head?.startsWith(prefix) === true ? head.slice(prefix.length) : null
    const found = fromHead ?? ['main', 'master'].find((b) => refs.has(`${prefix}${b}`)) ?? null
    out.set(remote, found)
  }
  return out
}

/**
 * `owner/name` for a github.com remote, `host/owner/name` for any other, or
 * null when the URL names no repository. The host keeps two hosts' `a/b`
 * apart.
 */
function remoteSlugOf(url: string | null): string | null {
  if (url === null) return null
  const remote = parseRemoteRepo(readableUrl(url))
  if (remote === null) return null
  return slugAt(remote.host, `${remote.owner}/${remote.repo}`)
}

/** `path` as a slug: bare on github.com, `host/path` on any other host. */
function slugAt(host: string | null, path: string): string {
  return host === null || host === 'github.com' ? path : `${host}/${path}`
}
