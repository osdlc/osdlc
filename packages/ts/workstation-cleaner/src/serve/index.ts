/**
 * The web view: a local page that shows the plugins, runs the same survey
 * `status` and `plan` run, reads the saved receipts, and cleans the rows a
 * person ticks. The survey deletes nothing; only `POST /api/clean` does, on
 * the last survey's plan, as `clean --plan` runs a saved one (see `routes.ts`).
 *
 * It listens on 127.0.0.1 only, through cli-tool's `serveHttp`, and signs a
 * browser in with a one-shot boot token in the URL (`auth.ts`), as wayfinder's
 * web view does, since the page shows paths from the home folder.
 */

import { newToken, serveHttp, type HttpServer } from '@osdlc/cli-tool/http'
import { spawnRunnerAsync } from '@osdlc/command-seam'

import { buildPage } from '../page.ts'
import { createSignIn, type SignIn } from './auth.ts'
import { createRoutes, type DataSource } from './routes.ts'

export { Refused, type DataSource } from './routes.ts'

/** What {@link startServer} and {@link serve} need. */
export interface ServeOptions {
  data: DataSource
  /** A fixed port. Default: one the system picks. */
  port?: number | undefined
  /** Open a browser. Default true. */
  open?: boolean | undefined
  /** Stops the server when aborted, such as on Ctrl-C. */
  signal?: AbortSignal | undefined
  /** The folder the browser opener runs in. */
  cwd: string
  stdout(text: string): void
  stderr(text: string): void
}

/** A running web view. */
export interface WebServer {
  server: HttpServer
  signIn: SignIn
  /** The bearer token `POST /session` hands out. */
  token: string
  /** Settles when the server has stopped. */
  stopped: Promise<void>
  stop(): Promise<void>
}

/** Bind the port and return the server, without printing or opening anything. */
export async function startServer(options: ServeOptions): Promise<WebServer> {
  const signIn = createSignIn(Date.now, () => {
    options.stderr(
      'workstation-cleaner: warning: the sign-in link was used again and refused. ' +
        'If that was not you, stop the server (Ctrl-C) and start it again\n',
    )
  })
  const token = newToken()
  // The routes are made once the port is known, so they check Host against it.
  let handler: ((request: Request) => Promise<Response>) | undefined
  const server = await serveHttp((request) => handler!(request), { port: options.port ?? 0 })
  handler = createRoutes({
    port: server.port,
    token,
    signIn,
    data: options.data,
    page: (nonce) => buildPage({ nonce }),
  })
  let markStopped: () => void = () => {}
  const stopped = new Promise<void>((resolve) => {
    markStopped = resolve
  })
  let stopping = false
  const stop = async (): Promise<void> => {
    if (stopping) return stopped
    stopping = true
    await server.stop()
    markStopped()
  }
  if (options.signal !== undefined) {
    if (options.signal.aborted) void stop()
    else options.signal.addEventListener('abort', () => void stop(), { once: true })
  }
  return { server, signIn, token, stopped, stop }
}

/** The program that opens a URL in the default browser on `platform`, before the URL. */
export function browserOpener(platform: NodeJS.Platform): { binary: string; args: string[] } {
  if (platform === 'darwin') return { binary: 'open', args: [] }
  if (platform === 'win32') return { binary: 'rundll32', args: ['url.dll,FileProtocolHandler'] }
  return { binary: 'xdg-open', args: [] }
}

/** Serve the page until the signal aborts. */
export async function serve(options: ServeOptions): Promise<void> {
  const web = await startServer(options)
  const url = `${web.server.url}/?boot=${web.signIn.bootToken}`
  web.signIn.arm()
  options.stdout(`workstation-cleaner web view  ${web.server.url}\n`)
  options.stdout(
    '  clean      the survey deletes nothing; the page cleans only the rows you tick, after you confirm\n',
  )
  options.stdout('  stop       Ctrl-C\n')
  if (options.open === false) {
    options.stdout(`  open       ${url}\n`)
    options.stdout(
      '             signs one browser tab in once; it expires in 60 seconds if unused\n',
    )
  } else {
    const opener = browserOpener(process.platform)
    void spawnRunnerAsync(opener.binary, { absolutePathOnly: true })
      .run([...opener.args, url], { cwd: options.cwd, timeoutMs: 10_000 })
      .then((proc) => {
        if (proc.reason !== 'timeout' && proc.exitCode !== 0) {
          options.stdout(`  (could not open a browser; visit ${url} within 60 seconds)\n`)
        }
      })
  }
  await web.stopped
}
