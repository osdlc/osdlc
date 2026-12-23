/**
 * Choosing a provider for a repository, from the caller's choice and the
 * remote's host.
 */

import { resolveRunner, type CommandRunner } from '@osdlc/command-seam'
import type { Gh } from '@osdlc/typed-gh'
import type { SshAliasResolver } from '@osdlc/typed-git'

import { readableUrl } from '../repository.ts'
import { githubProvider } from './github.ts'
import { gitlabProvider } from './gitlab.ts'
import { timeLimited } from './limits.ts'
import {
  HOME_HOSTS,
  type ForgeTarget,
  type PrProvider,
  type ProviderChoice,
  type ProviderName,
  type ProviderStatus,
} from './types.ts'

export { githubProvider, OPEN_PR_LIMIT, PR_LIMIT } from './github.ts'
export { gitlabProvider } from './gitlab.ts'
export { CALL_TIMEOUT_MS, ghClient, PROBE_TIMEOUT_MS } from './limits.ts'
export * from './types.ts'

/**
 * Every known provider, over the given clients. `glab` defaults to the real
 * binary, and its calls get a time limit here; `gh` is a client already, so
 * its runner brings its own ({@link ghClient}).
 */
export function providers(clients: {
  gh: Gh
  glab?: CommandRunner | undefined
}): Record<ProviderName, PrProvider> {
  return {
    github: githubProvider(clients.gh),
    gitlab: gitlabProvider(timeLimited(resolveRunner('glab', clients.glab))),
  }
}

const NO_TARGET: ForgeTarget = { host: null, project: null }

/** The forges' names for SSH over port 443, which are the forges themselves. */
const SSH_HOSTS: Record<string, string> = {
  'ssh.github.com': HOME_HOSTS.github,
  'altssh.gitlab.com': HOME_HOSTS.gitlab,
}

/** The host `host` stands for when it is an SSH alias, read as {@link forgeTarget} reads one; else itself. */
export function resolvedHost(host: string, resolveAlias: SshAliasResolver): string {
  if (host === HOME_HOSTS.github) return host
  const named = resolveAlias(host)?.toLowerCase() ?? host
  return SSH_HOSTS[named] ?? named
}

/**
 * The host and full project path a remote URL names, groups kept
 * (`gitlab.com:group/sub/name.git` is project `group/sub/name`), and a forge's
 * SSH-over-443 host read as the forge. A local path or a `file:` URL names no
 * forge.
 */
export function forgeTarget(url: string | null): ForgeTarget {
  if (url === null) return NO_TARGET
  const trimmed = readableUrl(url.trim())
  if (/^file:/i.test(trimmed)) return NO_TARGET
  // scp form, user optional (`host:path` is valid git). A one-letter host is a
  // Windows drive (`C:/repo`), which git reads as a local path.
  const scp = /^(?:[\w.-]+@)?([^:/\\]{2,}):(?!\/\/)(.+)$/.exec(trimmed)
  const uri = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(trimmed)
  const match = uri ?? scp
  if (match === null) return NO_TARGET
  const named = match[1]!.toLowerCase()
  const host = SSH_HOSTS[named] ?? named
  const path = match[2]!.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  const parts = path.split('/').filter((p) => p !== '')
  if (parts.length < 2) return { host, project: null }
  return { host, project: parts.join('/') }
}

/**
 * The provider `choice` names for `target`. `auto` reads the host: none, for
 * a remote that names no host (a local path or `file://`), which cannot have
 * pull requests; one with `gitlab` in its name is GitLab; any other is
 * GitHub, which is what the sweep did before providers existed (`gh` answers
 * nothing for a host it does not know). `none` is no provider.
 */
export function chooseProvider(choice: ProviderChoice, target: ForgeTarget): ProviderName | null {
  if (choice === 'none') return null
  if (choice !== 'auto') return choice
  if (target.host === null) return null
  return target.host.includes('gitlab') ? 'gitlab' : 'github'
}

/**
 * The chosen provider for a repository, probed; null for none.
 *
 * With `localOnly` (a sweep with no remote rows), `auto` asks a provider
 * about a host other than its own ({@link HOME_HOSTS}) only when its CLI is
 * signed in to that host: otherwise the host may be Bitbucket, Gitea or any
 * other server, and `gh` would list a same-named repository on github.com.
 * Such a host then gets no provider, as a local path does. With remote rows,
 * `auto` keeps choosing by name, and a provider that cannot answer gates the
 * remote deletes instead.
 */
export function probeProvider(
  choice: ProviderChoice,
  root: string,
  target: ForgeTarget,
  all: Record<ProviderName, PrProvider>,
  opts: { localOnly?: boolean | undefined } = {},
): ProviderStatus | null {
  const name = chooseProvider(choice, target)
  if (name === null) return null
  const provider = all[name]
  const words = { name, ...provider.words, ...target }
  if (choice === 'auto' && opts.localOnly === true && target.host !== HOME_HOSTS[name]) {
    let served: boolean
    if (provider.signedInTo !== undefined) served = provider.signedInTo(root, target.host!)
    else {
      const probed = provider.probe(root, target)
      served = probed.available && probed.authenticated
    }
    return served ? { ...words, available: true, authenticated: true } : null
  }
  const guessed = choice === 'auto' && name === 'github' && target.host !== HOME_HOSTS.github
  return { ...words, ...provider.probe(root, target), ...(guessed ? { guessed } : {}) }
}
