/**
 * A fetch-style server on `node:http`, bound to loopback. The handler takes a
 * web `Request` and returns a `Response`. The request body is not read until
 * the handler reads it, so a handler can refuse a request before reading its
 * body. The response streams out chunk by chunk, and a client that
 * disconnects aborts `request.signal`. A request that a web `Request` cannot
 * hold is refused with a 4xx status and never reaches the handler.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'

/**
 * A running server.
 * @experimental
 */
export interface HttpServer {
  /** `http://127.0.0.1:<port>`. */
  readonly url: string
  readonly port: number
  /** Stop accepting, let open responses finish for up to a second, then resolve. */
  stop(): Promise<void>
}

/**
 * Where {@link serveHttp} listens.
 * @experimental
 */
export interface ServeHttpOptions {
  /** The port. 0, the default, lets the system pick one. */
  port?: number
}

const STOP_GRACE_MS = 1000
const ORIGIN = 'http://127.0.0.1'
/** The `Allow` header of the 405 for `TRACE`. The handler decides which of these a path takes. */
const ALLOW = 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS'

const refuse = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { 'content-type': 'text/plain', ...headers } })

/**
 * `req` as a web `Request`, or the response that refuses it: 405 for `TRACE`,
 * 400 for a target that is not a valid URL. `new Request` and `new URL` throw
 * on these.
 */
function toRequest(req: IncomingMessage, signal: AbortSignal): Request | Response {
  const method = req.method ?? 'GET'
  if (method === 'TRACE') return refuse(405, 'method not allowed', { allow: ALLOW })
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v)
  }
  // The URL's host is fixed: the Host header is the caller's to set, and is checked on its own.
  // Only the path and query of the request target count. A target such as
  // `//name/path` or `http://name/path` would set the host if it were resolved as a URL.
  const target = req.url ?? '/'
  const href = target.startsWith('/') ? `${ORIGIN}${target}` : target
  if (!URL.canParse(href, ORIGIN)) return refuse(400, 'bad request')
  const { pathname, search } = new URL(href, ORIGIN)
  const url = new URL(ORIGIN)
  url.pathname = pathname
  url.search = search
  const hasBody = method !== 'GET' && method !== 'HEAD'
  return new Request(url, {
    method,
    headers,
    signal,
    ...(hasBody
      ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: 'half' as const }
      : {}),
  } as RequestInit)
}

async function writeResponse(
  req: IncomingMessage,
  res: ServerResponse,
  response: Response,
): Promise<void> {
  const headers: Record<string, string | string[]> = {}
  response.headers.forEach((value, name) => {
    headers[name] = value
  })
  // `forEach` gives each Set-Cookie on its own, so the loop kept only the last.
  const cookies = response.headers.getSetCookie()
  if (cookies.length > 0) headers['set-cookie'] = cookies
  // A body the handler refused to read is not drained: close the connection instead.
  if (!req.complete) headers['connection'] = 'close'
  res.writeHead(response.status, headers)
  if (response.body === null) {
    res.end()
    return
  }
  const reader = response.body.getReader()
  let closed = false
  const onClose = (): void => {
    if (res.writableFinished) return
    closed = true
    void reader.cancel().catch(() => {})
  }
  res.once('close', onClose)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done || closed) break
      if (!res.write(value)) {
        await new Promise<void>((resolve) => {
          const go = (): void => {
            res.off('drain', go)
            res.off('close', go)
            resolve()
          }
          res.once('drain', go)
          res.once('close', go)
        })
        if (closed) break
      }
    }
  } finally {
    res.off('close', onClose)
  }
  if (!closed) res.end()
}

/**
 * Listen on 127.0.0.1 and answer every request with `fetch`. It never binds
 * another address. Two kinds of request are refused before `fetch`, since a
 * web `Request` cannot hold them: a target that is not a valid URL (400) and
 * the `TRACE` method (405).
 * @experimental
 */
export function serveHttp(
  fetch: (request: Request) => Response | Promise<Response>,
  options: ServeHttpOptions = {},
): Promise<HttpServer> {
  let stopping = false
  const server = createServer((req, res) => {
    const aborter = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) aborter.abort()
      if (stopping) setImmediate(() => server.closeIdleConnections())
    })
    void (async () => {
      try {
        const made = toRequest(req, aborter.signal)
        // Awaited for a refusal too: only after this does `req.complete` say whether a body is unread.
        const response = await (made instanceof Response ? made : fetch(made))
        await writeResponse(req, res, response)
      } catch {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'text/plain' })
          res.end('internal error')
        } else res.destroy()
      }
    })()
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        stop: () =>
          new Promise<void>((done) => {
            stopping = true
            const timer = setTimeout(() => server.closeAllConnections(), STOP_GRACE_MS)
            timer.unref()
            server.close(() => {
              clearTimeout(timer)
              done()
            })
            server.closeIdleConnections()
          }),
      })
    })
  })
}
