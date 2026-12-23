import { Gh } from '@osdlc/typed-gh'

import { isGithubHost } from './github-host.ts'
import { readRemote, redactRemoteUrl } from './remote.ts'
import type { AuthCheck, CodeHostAuthCheckDeps } from './types.ts'

/** Name of the `gh --version` check. A doctor command finds the result of its gh check by this name. */
export const GH_INSTALLED_CHECK = 'gh installed'

/** Name of the check that the `origin` remote is a GitHub repository. */
export const GH_REMOTE_CHECK = 'remote'

/**
 * Ok when `remoteUrl` parses as a repository on GitHub's host: `github.com` or a subdomain
 * of it, by the same rule host selection uses. A GitHub Enterprise origin fails this check
 * (pinned by a test). The fix adds `origin` when there is none and repoints it when it names
 * another host. The detail is the URL without any user name or password in it.
 */
function remoteCheck(remoteUrl: string | null): AuthCheck {
  const ref = remoteUrl === null ? null : readRemote(remoteUrl)
  return {
    name: GH_REMOTE_CHECK,
    ok: ref !== null && isGithubHost(ref.host),
    ...(remoteUrl !== null ? { detail: redactRemoteUrl(remoteUrl) } : {}),
    fix: remoteUrl === null ? 'git remote add origin <url>' : 'git remote set-url origin <url>',
  }
}

/**
 * The line of a failed `gh auth status` that says what is wrong. gh prints the
 * host's name first and marks the problem with an `X` on a line under it. With
 * no such line ("You are not logged into any GitHub hosts."), the first line.
 */
function authProblem(output: string): string {
  const lines = output.split('\n').map((l) => l.trim())
  return lines.find((l) => l.startsWith('X '))?.slice(2) ?? lines[0]!
}

/**
 * `gh` is installed and logged in, and `origin` (`remoteUrl`, null when the checkout has none)
 * is a repository on `github.com` or a subdomain of it. The login check is skipped when `gh`
 * is missing.
 */
export function githubAuthChecks(
  deps: CodeHostAuthCheckDeps,
  remoteUrl: string | null,
): AuthCheck[] {
  const gh = new Gh(process.cwd(), { runner: deps.gh })
  const installed = gh.installed()
  const checks: AuthCheck[] = [
    { name: GH_INSTALLED_CHECK, ok: installed, fix: 'install gh: https://cli.github.com' },
  ]
  if (!installed) return [...checks, remoteCheck(remoteUrl)]
  const { ok, detail } = gh.authStatus()
  const problem = ok ? '' : authProblem(detail)
  checks.push({
    name: 'gh auth status',
    ok,
    ...(problem !== '' ? { detail: problem } : {}),
    fix: 'run: gh auth login',
  })
  checks.push(remoteCheck(remoteUrl))
  return checks
}
