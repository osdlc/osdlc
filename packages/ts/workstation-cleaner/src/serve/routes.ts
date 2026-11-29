/**
 * The web view's routes. Read-only: no route deletes, archives or writes.
 *
 * | Route | Answers |
 * |---|---|
 * | `GET /` | the page. It holds no secret, so it needs no token |
 * | `POST /session` | the bearer token, once, for the boot token (see `auth.ts`) |
 * | `GET /api/plugins` | what `plugins --format json` prints |
 * | `GET /api/config` | what `config --format json` prints, with each setting's source |
 * | `POST /api/survey` | a sweep, as `plan` makes it, shown as the plan report shows it; joins the one running |
 * | `GET /api/survey/progress?run=<n>&since=<i>` | the running or last survey: each plugin's steps so far |
 * | `GET /api/history` | the receipts in the state folder and the run log, newest first |
 * | `GET /api/receipt?name=<file>` | one receipt from the state folder, as the report shows it |
 * | `GET /api/survey/raw?run=<n>` | survey `n`'s plan as `plan -o` saves it; 404 once a later survey has ended |
 * | `GET /api/receipt/raw?name=<file>` | one receipt's JSON, as the file holds it |
 *
 * Every route checks Host and Origin first, as cli-tool's HTTP adapter does;
 * every `/api` route needs the bearer token in `Authorization`.
 */

import { randomBytes } from 'node:crypto'

import { readBody, tokenEquals } from '@osdlc/cli-tool/http'

import type { SignIn } from './auth.ts'

const HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
} as const

/** The largest body `/session` reads: one short string. */
const MAX_BODY = 4 * 1024

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * The page's content security policy: only the page's own script runs, and it
 * talks only to this server. The page builds HTML from paths and reasons, so
 * a missed escape must not run a script that could read the bearer token.
 */
export function pagePolicy(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: HEADERS })

const text = (body: string, status: number, extra: Record<string, string> = {}): Response =>
  new Response(body, {
    status,
    headers: { ...HEADERS, 'content-type': 'text/plain; charset=utf-8', ...extra },
  })

/** Where the page's data comes from. Each reads; none deletes. */
export interface DataSource {
  plugins(): Promise<unknown>
  config(): Promise<unknown>
  survey(): Promise<unknown>
  /** The running or last survey's events from `since` on; from the first when `run` is not that survey's. */
  progress(since: number, run: number | undefined): Promise<unknown>
  history(): Promise<unknown>
  /** The receipt in the state folder's `receipts/` named `name`, or null when there is none. */
  receipt(name: string): Promise<unknown>
  /** Survey `run`'s plan, as `plan -o` would save it; null unless it is the last to end. */
  surveyRaw(run: number | undefined): Promise<unknown>
  /** The JSON in the receipt `name`, as the file holds it; null when there is none. */
  receiptRaw(name: string): Promise<unknown>
}

/** What {@link createRoutes} needs. */
export interface RoutesOptions {
  /** The port the server listens on: a Host header must name it. */
  port: number
  /** The bearer token. */
  token: string
  signIn: SignIn
  data: DataSource
  /** The page's HTML, its script tagged with `nonce`. */
  page(nonce: string): Promise<string>
}

/**
 * A 403 for a request another site could have sent, or null: a Host that is
 * not loopback on this port (DNS rebinding), an Origin that is not this
 * server, or a fetch the browser marks cross-site.
 */
export function checkOrigin(request: Request, port: number): Response | null {
  const forbidden = text('forbidden', 403)
  const host = request.headers.get('host')?.toLowerCase()
  if (host === undefined) return forbidden
  const [, hostname = '', given] = /^(.*?)(?::(\d+))?$/.exec(host) ?? []
  if (!LOOPBACK.has(hostname) || given !== String(port)) return forbidden
  const origin = request.headers.get('origin')
  if (origin !== null && origin !== `http://${host}`) return forbidden
  const site = request.headers.get('sec-fetch-site')
  if (site === 'cross-site' || site === 'same-site') return forbidden
  return null
}

/** Whether `request` carries `token` as `Authorization: Bearer <token>`. */
export function hasToken(request: Request, token: string): boolean {
  const header = request.headers.get('authorization')
  const match = header === null ? null : /^Bearer +(\S+)$/i.exec(header.trim())
  return match !== null && tokenEquals(match[1]!, token)
}

/** The query parameter `name` as a whole number, or undefined. */
const count = (url: URL, name: string): number | undefined => {
  const raw = url.searchParams.get(name)
  return raw !== null && /^\d{1,9}$/.test(raw) ? Number(raw) : undefined
}

/** What each `/api` path answers, with its one method. */
const API: Record<
  string,
  { method: 'GET' | 'POST'; call(data: DataSource, url: URL): Promise<unknown> }
> = {
  '/api/plugins': { method: 'GET', call: (d) => d.plugins() },
  '/api/config': { method: 'GET', call: (d) => d.config() },
  '/api/survey': { method: 'POST', call: (d) => d.survey() },
  '/api/survey/progress': {
    method: 'GET',
    call: (d, url) => d.progress(count(url, 'since') ?? 0, count(url, 'run')),
  },
  '/api/history': { method: 'GET', call: (d) => d.history() },
  '/api/receipt': {
    method: 'GET',
    call: (d, url) => d.receipt(url.searchParams.get('name') ?? ''),
  },
  '/api/survey/raw': { method: 'GET', call: (d, url) => d.surveyRaw(count(url, 'run')) },
  '/api/receipt/raw': {
    method: 'GET',
    call: (d, url) => d.receiptRaw(url.searchParams.get('name') ?? ''),
  },
}

/** The request handler for the web view. */
export function createRoutes(opts: RoutesOptions): (request: Request) => Promise<Response> {
  return async (request) => {
    const refused = checkOrigin(request, opts.port)
    if (refused !== null) return refused
    const url = new URL(request.url)
    const path = url.pathname
    const method = request.method

    if (path === '/' || path === '/index.html') {
      if (method !== 'GET' && method !== 'HEAD') return text('use GET', 405, { allow: 'GET' })
      const nonce = randomBytes(16).toString('base64')
      return new Response(await opts.page(nonce), {
        headers: {
          ...HEADERS,
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': pagePolicy(nonce),
        },
      })
    }
    if (path === '/session') {
      if (method !== 'POST') return text('use POST', 405, { allow: 'POST' })
      if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) {
        return text('send application/json', 415)
      }
      const raw = await readBody(request, MAX_BODY)
      if (raw === null) return text('the body is too large', 413)
      let boot: unknown
      try {
        boot = (JSON.parse(raw) as { boot?: unknown } | null)?.boot
      } catch {
        return text('the body is not JSON', 400)
      }
      // One answer for every failure, so a caller cannot tell which check failed.
      if (!opts.signIn.redeem(boot)) return text('unauthorized', 401)
      return json({ token: opts.token })
    }
    if (path.startsWith('/api/') || path === '/api') {
      // The token before the route, so a caller without it learns nothing of the routes.
      if (!hasToken(request, opts.token)) {
        return text('unauthorized', 401, { 'www-authenticate': 'Bearer' })
      }
      const route = API[path]
      if (route === undefined) return text('not found', 404)
      if (method !== route.method) return text(`use ${route.method}`, 405, { allow: route.method })
      try {
        const body = await route.call(opts.data, url)
        return body === null ? text('not found', 404) : json(body)
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : String(err) }, 422)
      }
    }
    return text('not found', 404)
  }
}
