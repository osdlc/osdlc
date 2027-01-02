/**
 * Chooses a `CodeHost` for the repository at `cwd`, from its `origin` remote.
 *
 * GitHub is the only host this package can recognize by its domain. A
 * self-hosted Forgejo instance can live at any domain, so any remote whose host
 * is not `github.com` or a subdomain of it is taken as Forgejo. With no
 * `origin` remote the answer is GitHub. The `code_host.override` config key
 * covers the cases this rule gets wrong, such as a GitHub Enterprise host.
 *
 * Callers use `selectCodeHost` instead of constructing an adapter directly.
 * This is the one place the choice is made, so no caller branches on a
 * `CodeHost`'s name. A doctor command uses `resolveCodeHost` and
 * `authChecksFor` to run the chosen backend's auth checks.
 */

import {
  Git,
  readRemote as readRemoteRepo,
  type RemoteCoordinate,
  type SshAliasResolver,
} from '@osdlc/typed-git'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { err, ok, type Result } from '@osdlc/result'
import type { CodeHostFailure } from './failure.ts'
import { isGithubHost } from './github-host.ts'
import { DEFAULT_FORGEJO_TOKEN_ENV, ForgejoCodeHost } from './forgejo.ts'
import { forgejoAuthChecks } from './forgejo-auth.ts'
import { GithubCodeHost } from './github.ts'
import { githubAuthChecks } from './github-auth.ts'
import { readRemote, redactRemoteUrl } from './remote.ts'
import type { AuthCheck, CodeHost, CodeHostAuthCheckDeps, CodeHostName } from './types.ts'

/**
 * Which code host `url` names. `url` is the `origin` remote, or null when the
 * checkout has none. An explicit `override` wins. Pure.
 */
export function codeHostNameForRemote(
  url: string | null,
  override: CodeHostName | null,
): CodeHostName {
  if (override !== null) return override
  if (url === null) return 'github'
  // Match the host, not the whole URL: a path such as `/github.com-mirror/r`
  // or a host such as `notgithub.com` names no GitHub repository. A remote
  // `readRemote` cannot read falls back to the substring test.
  const ref = readRemote(url)
  if (ref === null) return url.includes('github.com') ? 'github' : 'forgejo'
  return isGithubHost(ref.host) ? 'github' : 'forgejo'
}

/**
 * `ForgejoCodeHost` takes one `host` string and builds `https://${host}/...`.
 * Adding the port here makes that URL reach a non-default port. It is also the
 * form `ForgejoCodeHost.parsePrUrl` compares hosts in, since a PR URL's
 * authority includes `:port` too.
 */
function forgejoHost(ref: RemoteCoordinate): string {
  return ref.port !== null ? `${ref.host}:${ref.port}` : ref.host
}

/**
 * The web port of an `http(s)` remote read as `ref`, as `:port`, or nothing for
 * none or the scheme's own. gh knows `github.com:443` as no host it is signed in to.
 */
function webPort(url: string, ref: RemoteCoordinate): string {
  const own = /^http:/i.test(url.trim()) ? 80 : 443
  return ref.port === null || ref.port === own ? '' : `:${ref.port}`
}

/**
 * The GitHub adapter for the checkout at `cwd`, acting on the repository that
 * `url`, one of its remotes, names. An SSH config alias is read as the host
 * behind it, and `ssh.github.com` as `github.com`. Null when it names no
 * repository, or typed-gh does not take the name or the host.
 */
function githubCodeHost(
  cwd: string,
  runner: CommandRunner,
  url: string,
  resolveAlias: SshAliasResolver | undefined,
): GithubCodeHost | null {
  // `readRemote` refuses a URL that could put part of a credential in the name.
  const ref = readRemote(url)
  const at = ref === null ? null : readRemoteRepo(url.trim(), resolveAlias)
  if (ref === null || at === null) return null
  const hostname = `${at.host}${webPort(url, ref)}`
  try {
    return new GithubCodeHost(cwd, { runner, repo: `${at.owner}/${at.repo}`, hostname })
  } catch (e) {
    if (e instanceof RangeError) return null
    throw e
  }
}

/**
 * The URL of `remote` in the checkout at `cwd`, or null. A checkout outside a
 * repository, or any other git failure reading it, means no remote, not an error.
 */
function remoteUrlOf(cwd: string, gitRunner: CommandRunner, remote: string): string | null {
  const url = new Git(cwd, { runner: gitRunner }).try.remoteGetUrl(remote)
  return url.ok ? url.value : null
}

/**
 * The backend name for the repository at `cwd`, and the `origin` URL it was
 * read from. The URL is as git gave it and can hold a credential, so don't
 * print it. The failures and checks here show it with the credential hidden.
 */
export function resolveCodeHost(
  cwd: string,
  gitRunner: CommandRunner,
  override: CodeHostName | null,
): { name: CodeHostName; remoteUrl: string | null } {
  const remoteUrl = remoteUrlOf(cwd, gitRunner, 'origin')
  return { name: codeHostNameForRemote(remoteUrl, override), remoteUrl }
}

/** Per-call options for a backend's auth checks; GitHub ignores them. */
interface AuthChecksOptions {
  /** Env var the Forgejo token is read from; `FORGEJO_TOKEN` when omitted. */
  forgejoTokenEnv?: string
}

type AuthChecks = (
  deps: CodeHostAuthCheckDeps,
  remoteUrl: string | null,
  opts?: AuthChecksOptions,
) => Promise<AuthCheck[]>

/** Each backend's auth checks, given the `origin` URL. Adding a backend adds one entry. */
const AUTH_CHECKS: Record<CodeHostName, AuthChecks> = {
  github: async (deps, remoteUrl) => githubAuthChecks(deps, remoteUrl),
  forgejo: (deps, remoteUrl, opts) => {
    const ref = remoteUrl === null ? null : readRemote(remoteUrl)
    return forgejoAuthChecks(
      deps,
      ref === null ? null : `https://${forgejoHost(ref)}`,
      opts?.forgejoTokenEnv,
    )
  },
}

export function authChecksFor(
  name: CodeHostName,
  opts: AuthChecksOptions = {},
): (deps: CodeHostAuthCheckDeps, remoteUrl: string | null) => Promise<AuthCheck[]> {
  return (deps, remoteUrl) => AUTH_CHECKS[name](deps, remoteUrl, opts)
}

/**
 * The failure for a remote whose URL names no host, owner and repository. The
 * URL is redacted of any credentials first, since the message reaches a terminal.
 */
export function badRemoteFailure(host: CodeHostName, remote: string, url: string): CodeHostFailure {
  return {
    kind: 'bad-remote',
    message: `The \`${remote}\` remote (${redactRemoteUrl(url)}) names no host, owner and repository.`,
    hint: 'Point it at the repository, such as https://git.example.com/owner/repo.git.',
    host,
  }
}

/**
 * Builds the `CodeHost` for the repository at `cwd`. An adapter that cannot be
 * built is a failure, not a throw. For Forgejo: `no-remote` (no `origin`),
 * `bad-remote` (a remote that names no host, owner and repo) or
 * `missing-token`. For GitHub, only with an `opts.remote` other than `origin`:
 * `no-remote` or `bad-remote`. Building is a query about the checkout and the
 * environment, so it returns a `Result<CodeHost, CodeHostFailure>` like the
 * port's queries.
 *
 * Each runner is bound to one binary (`spawnRunner('git')`,
 * `spawnRunner('gh')`, ...), so there is one option per binary. `opts.git`
 * reads the `origin` remote. `opts.gh` becomes `GithubCodeHost`'s runner, and
 * the adapter acts on the repository `opts.remote` (`origin`) names, whatever
 * other remotes the clone has.
 * `opts.curl` becomes `ForgejoCodeHost`'s runner. It is optional, and a real
 * `curl` runner, found on an absolute `PATH` entry only, is used when it is
 * omitted. A test passes a fake to run without a subprocess.
 */
export function selectCodeHost(
  cwd: string,
  opts: {
    git: CommandRunner
    gh: CommandRunner
    curl?: CommandRunner
    override?: CodeHostName | null
    /** Env var the Forgejo token is read from; `FORGEJO_TOKEN` when omitted. */
    forgejoTokenEnv?: string
    /**
     * The remote whose repository the GitHub adapter acts on. Default
     * `origin`. The code host itself is always picked from `origin`, and the
     * Forgejo adapter always acts on `origin`.
     */
    remote?: string
    /**
     * Looks up the host an SSH config alias in that remote stands for, for the
     * GitHub adapter. Defaults to typed-git's, which runs `ssh -G`, and only
     * for an SSH remote that is not on github.com.
     */
    resolveAlias?: SshAliasResolver
  },
): Result<CodeHost, CodeHostFailure> {
  const { name, remoteUrl } = resolveCodeHost(cwd, opts.git, opts.override ?? null)
  if (name === 'github') {
    const remote = opts.remote ?? 'origin'
    const url = remote === 'origin' ? remoteUrl : remoteUrlOf(cwd, opts.git, remote)
    const host = url === null ? null : githubCodeHost(cwd, opts.gh, url, opts.resolveAlias)
    if (host !== null) return ok(host)
    // gh picks the repository from the clone, but never in place of a remote the caller named.
    if (remote === 'origin') return ok(new GithubCodeHost(cwd, { runner: opts.gh }))
    if (url !== null) {
      return err({
        kind: 'bad-remote',
        message: `The \`${remote}\` remote (${redactRemoteUrl(url)}) cannot be read as a GitHub repository.`,
        hint: 'Use a plain https or ssh URL of the repository, or name another remote.',
        host: 'github',
      })
    }
    return err({
      kind: 'no-remote',
      message: `There is no \`${remote}\` remote to read the GitHub repository from.`,
      hint: 'Name a remote of this clone.',
      host: 'github',
    })
  }

  if (remoteUrl === null) {
    return err({
      kind: 'no-remote',
      message: 'There is no `origin` remote to read the Forgejo repository from.',
      hint: 'Run it inside a clone with an `origin` remote.',
      host: 'forgejo',
    })
  }
  const ref = readRemote(remoteUrl)
  if (ref === null) return err(badRemoteFailure('forgejo', 'origin', remoteUrl))
  const hostForAdapter = forgejoHost(ref)
  const tokenEnv = opts.forgejoTokenEnv ?? DEFAULT_FORGEJO_TOKEN_ENV
  const token = process.env[tokenEnv]
  if (token === undefined || token === '') {
    return err({
      kind: 'missing-token',
      message: `Forgejo at ${hostForAdapter} needs a token, but ${tokenEnv} is not set.`,
      hint: `Set ${tokenEnv} to a valid token.`,
      host: 'forgejo',
    })
  }
  // curl runs in `cwd` and reads the token on stdin, so only from an absolute PATH entry.
  const curlRunner = opts.curl ?? spawnRunner('curl', { absolutePathOnly: true })
  return ok(
    new ForgejoCodeHost({
      tokenEnv,
      runner: curlRunner,
      cwd,
      host: hostForAdapter,
      owner: ref.owner,
      repo: ref.repo,
      token,
    }),
  )
}
