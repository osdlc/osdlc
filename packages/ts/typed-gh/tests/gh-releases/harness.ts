/**
 * Starts the fake GitHub API (`serve.ts`) as a process of its own and gives
 * the environment a gh release needs to talk to it.
 *
 * gh treats any host but github.com as GitHub Enterprise Server: it sends
 * REST calls to `https://<host>/api/v3/` and GraphQL to
 * `https://<host>/api/graphql`.
 * The fake listens on 127.0.0.1 with a certificate made for it, which gh
 * trusts through `SSL_CERT_FILE`. gh sends nothing for a loopback address
 * through a proxy.
 *
 * The fake runs in another process because the synchronous `Gh` client
 * blocks the event loop while gh runs, so a server in the test's own process
 * could never answer.
 *
 * A clone (`makeClone`) names the fake as `CLONE_HOST` in its remote, which
 * gh reaches through the proxy `serve.ts` runs (`cloneEnv`).
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  managedProcessRunner,
  runChecked,
  spawnRunner,
  stopProcess,
  type ManagedProcessHandle,
} from '@osdlc/command-seam'

import { CLONE_HOST, type LoggedRequest } from './fake-github.ts'

export { CLONE_HOST, type LoggedRequest }

const HERE = dirname(fileURLToPath(import.meta.url))

/** A running fake and the environment for a gh release that talks to it. */
export interface FakeGithubProcess {
  /** `127.0.0.1:<port>`: the gh host. */
  readonly host: string
  /** The directory with the certificate and a gh config directory. */
  readonly dir: string
  /**
   * The environment for gh: the fake as `GH_HOST`, its certificate, a config
   * directory signed in to it and to `CLONE_HOST`, the proxy to reach that
   * host, and none of the caller's gh or GitHub settings.
   */
  readonly env: Readonly<Record<string, string | undefined>>
  /**
   * The environment for gh in a clone `makeClone` made: `env` with
   * `CLONE_HOST` as `GH_HOST`. gh takes the repository from the clone's
   * remote, but sends a `gh api` call that names no `--hostname` to
   * `GH_HOST`, else to the one host it is signed in to, else to github.com,
   * as it does for a GitHub Enterprise Server clone.
   */
  readonly cloneEnv: Readonly<Record<string, string | undefined>>
  /** Put the fake's data back as it started. */
  reset(): Promise<void>
  /** The fake's data now, as JSON. */
  world(): Promise<unknown>
  /** Every request since the last reset. */
  log(): Promise<LoggedRequest[]>
  /** Stop the fake and remove its directory. */
  stop(): Promise<void>
}

/** Wait for `file` to exist, or throw once the process has exited or the time is up. */
async function waitFor(file: string, child: ManagedProcessHandle, ms: number): Promise<void> {
  let exited = false
  void child.exited.then(() => {
    exited = true
  })
  const until = Date.now() + ms
  while (!existsSync(file)) {
    if (exited) throw new Error('the fake GitHub API exited before it was ready')
    if (Date.now() > until) throw new Error(`the fake GitHub API was not ready after ${ms} ms`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** Start the fake in a process of its own. */
export async function startFakeGithubProcess(): Promise<FakeGithubProcess> {
  const dir = mkdtempSync(join(tmpdir(), 'typed-gh-fake-'))
  const configDir = join(dir, 'gh-config')
  mkdirSync(configDir)
  const child = managedProcessRunner(process.execPath).run([join(HERE, 'serve.ts'), dir], {
    cwd: dir,
    stdio: { stdout: 2, stderr: 2 },
  })
  try {
    await waitFor(join(dir, 'ready.json'), child, 30_000)
  } catch (error) {
    await stopProcess(child, { graceMs: 1_000 })
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
  const ready = JSON.parse(readFileSync(join(dir, 'ready.json'), 'utf8')) as {
    host: string
    proxy: string
    certFile: string
  }
  const ca = readFileSync(ready.certFile, 'utf8')
  const [hostname, port] = ready.host.split(':') as [string, string]
  // Signed in as `gh auth login` leaves it. gh 2.4.0 counts a token from
  // `GH_ENTERPRISE_TOKEN` for requests but not in `gh auth status`, which
  // lists only the hosts in this file. gh takes a clone's remote for a
  // GitHub remote only when its host is in this file.
  writeFileSync(
    join(configDir, 'hosts.yml'),
    [ready.host, CLONE_HOST]
      .map((h) => `${h}:\n    oauth_token: fake-token\n    user: octo\n    git_protocol: https\n`)
      .join(''),
  )

  const control = (method: string, path: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const req = request({ host: hostname, port: Number(port), method, path, ca }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => (body += chunk))
        res.on('end', () => {
          if ((res.statusCode ?? 500) >= 300)
            reject(new Error(`${method} ${path}: ${res.statusCode} ${body}`))
          else resolve(body)
        })
      })
      req.on('error', reject)
      req.end()
    })

  const proxy = `http://${ready.proxy}`
  const env = {
    GH_HOST: ready.host,
    GH_ENTERPRISE_TOKEN: undefined,
    GITHUB_ENTERPRISE_TOKEN: undefined,
    GH_TOKEN: undefined,
    GITHUB_TOKEN: undefined,
    GH_REPO: undefined,
    GH_DEBUG: undefined,
    GH_CONFIG_DIR: configDir,
    SSL_CERT_FILE: ready.certFile,
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_PROMPT_DISABLED: '1',
    GH_SPINNER_DISABLED: '1',
    // The proxy reaches only `CLONE_HOST`, which `gh auth status` checks
    // too. The fake's own host is reached directly.
    HTTPS_PROXY: proxy,
    https_proxy: proxy,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  }
  return {
    host: ready.host,
    dir,
    env,
    cloneEnv: { ...env, GH_HOST: CLONE_HOST },
    reset: async () => {
      await control('POST', '/__fake/reset')
    },
    world: async () => JSON.parse(await control('GET', '/__fake/world')) as unknown,
    log: async () => JSON.parse(await control('GET', '/__fake/log')) as LoggedRequest[],
    stop: async () => {
      await stopProcess(child, { graceMs: 2_000 })
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/**
 * Make a clone of the fake's `repo` (`owner/name`) at `path`: an empty git
 * repository whose `origin` is `https://<CLONE_HOST>/<repo>.git`. Nothing is
 * fetched; gh reads only the remote.
 */
export function makeClone(path: string, repo: string): void {
  const git = spawnRunner('git', { absolutePathOnly: true })
  runChecked(git, ['init', '-q', path], { cwd: dirname(path) })
  runChecked(git, ['remote', 'add', 'origin', `https://${CLONE_HOST}/${repo}.git`], { cwd: path })
}
