/**
 * Checks the logins `stage` and `first-release` need, before they change
 * anything.
 *
 *   package-checks logins
 *
 * - npm: `npm whoami` names the account.
 * - crates.io: the token is accepted and has the `trusted-publishing` scope.
 *   crates.io has no way to ask for the `publish-new` scope without
 *   publishing, so that one is not checked.
 * - GitHub: `gh` reaches the repository as an admin. The tag ruleset lets
 *   only an admin create a release tag.
 */

import { spawnRunner } from '@osdlc/command-seam'
import { Git } from '@osdlc/typed-git'

import { configsApi, cratesIoToken, CratesIoRefused } from './crates-io.ts'
import { githubRepository, npm } from './stage.ts'

/** The result of one check: what is logged in, or what is wrong and how to fix it. */
export interface Login {
  service: string
  ok: boolean
  /** The account when `ok`, else the problem and its fix. */
  detail: string
}

const TOKEN_FIX =
  'Create a token at https://crates.io/settings/tokens/new with the scopes publish-new and ' +
  'trusted-publishing, then run `cargo login` or set CARGO_REGISTRY_TOKEN.'

/** Checks the npm login. npm runs in `cwd`, so it reads that folder's `.npmrc`. */
export function npmLogin(cwd: string): Login {
  const service = 'npm'
  const who = npm(['whoami'], cwd)
  if (who.exitCode === 0) return { service, ok: true, detail: `logged in as ${who.stdout.trim()}` }
  return /\b(ENEEDAUTH|E401)\b/.test(who.stderr)
    ? { service, ok: false, detail: 'not logged in, or the login expired. Run `npm login`.' }
    : { service, ok: false, detail: `npm whoami failed:\n${who.stderr.trim()}` }
}

/** Checks the crates.io token cargo would use. */
export async function cratesIoLogin(token: string | null = cratesIoToken()): Promise<Login> {
  const service = 'crates.io'
  if (token === null) return { service, ok: false, detail: `no token. ${TOKEN_FIX}` }
  const good = { service, ok: true, detail: 'token accepted, with the trusted-publishing scope' }
  try {
    // crates.io checks the token and its scope first, then refuses because no
    // account has the id 0. So this refusal means the token is good.
    await configsApi(token, '?user_id=0')
    return good
  } catch (e) {
    if (!(e instanceof CratesIoRefused) || (e.status !== 401 && e.status !== 403))
      return { service, ok: false, detail: `the token was not checked: ${(e as Error).message}` }
    if (e.reason.includes('authentication as the specified user')) return good
    return { service, ok: false, detail: `the token was refused: ${e.reason}. ${TOKEN_FIX}` }
  }
}

/** Checks that `gh` reaches `repository` (`owner/repo`) as an admin. */
export function githubLogin(repository: string, cwd: string): Login {
  const service = 'GitHub'
  const bad = (detail: string): Login => ({ service, ok: false, detail })
  // `gh auth status` also fails for a second account that is not in use.
  const r = spawnRunner('gh').run(
    ['api', `repos/${repository}`, '--jq', '.permissions.admin == true'],
    { cwd },
  )
  if (r.exitCode !== 0)
    return bad(
      `gh cannot read ${repository}: ${r.stderr.trim() || 'gh did not run'}\nInstall gh, or run \`gh auth login\`.`,
    )
  return r.stdout.trim() === 'true'
    ? { service, ok: true, detail: `gh is an admin of ${repository}` }
    : bad(
        `the gh account is not an admin of ${repository}, so it cannot create the release tag. Run \`gh auth switch\` or \`gh auth login\`.`,
      )
}

/** One check as a line of text. */
export const loginLine = ({ service, ok, detail }: Login): string =>
  `${ok ? 'ok' : 'MISSING'}  ${service}: ${detail}`

/** Runs every check for the repository at `root` and prints them. Returns 1 when one fails. */
export async function logins(root: string): Promise<number> {
  const repository = githubRepository(new Git(root).remoteGetUrl('origin') ?? '')
  const results = [
    npmLogin(root),
    await cratesIoLogin(),
    repository === null
      ? { service: 'GitHub', ok: false, detail: 'the origin remote is not a GitHub repository.' }
      : githubLogin(repository, root),
  ]
  process.stdout.write(`${results.map(loginLine).join('\n')}\n`)
  return results.every((r) => r.ok) ? 0 : 1
}
