/**
 * Choosing the browser transport for a same-origin terminal host.
 *
 * The host answers `GET /api/terminal/token` in one of two modes:
 * - 200 `{ token }`: token mode (the dev server, a loopback server). The
 *   per-boot token is held in memory and never stored; it changes on every
 *   boot, so a 401 fetches it again (`lazyTransport`).
 * - 404: guarded mode, behind a web-access server. There is no terminal token;
 *   the web-access cookie authenticates every call, so the transport sends none.
 * Anything else is an error: the host is not reachable, or refuses this page.
 */
import { createWsTransport, TerminalHttpError, type FetchLike } from './ws-transport.ts'
import type { TerminalTransport } from './transport.ts'

export const TOKEN_PATH = '/api/terminal/token'

export type { FetchLike }

const defaultFetch: FetchLike = (...args) => globalThis.fetch(...args)

/**
 * The per-boot terminal token from the host's token endpoint.
 *
 * @experimental
 */
export async function fetchTerminalToken(
  base: string,
  doFetch: FetchLike = defaultFetch,
): Promise<string> {
  const res = await doFetch(`${base.replace(/\/+$/, '')}${TOKEN_PATH}`)
  if (!res.ok) {
    throw new TerminalHttpError(res.status, `could not get the terminal token (${res.status})`)
  }
  // A proxy or an error page can answer 200 with HTML: that is no token either.
  const body = (await res.json().catch(() => null)) as { token?: unknown } | null
  if (typeof body?.token !== 'string' || body.token === '') {
    throw new TerminalHttpError(res.status, 'the terminal token reply carried no token')
  }
  return body.token
}

/**
 * A transport that connects on first use and again after a 401: a 401 means
 * the host restarted and minted a new token, so the inner transport is dropped
 * and the call tried once more against a fresh one. An `attach` over a WebSocket
 * never reports a 401 (see `TerminalHttpError`), so after a restart the next
 * control call is what fetches the new token.
 *
 * @experimental
 */
export function lazyTransport(connect: () => Promise<TerminalTransport>): TerminalTransport {
  let inner: Promise<TerminalTransport> | undefined
  const get = (): Promise<TerminalTransport> => {
    inner ??= connect().catch((error: unknown) => {
      inner = undefined
      throw error
    })
    return inner
  }
  const run = async <T>(op: (t: TerminalTransport) => Promise<T>): Promise<T> => {
    try {
      return await op(await get())
    } catch (error) {
      if (!(error instanceof TerminalHttpError) || error.status !== 401) throw error
      inner = undefined
      return op(await get())
    }
  }
  return {
    profiles: () => run((t) => t.profiles()),
    spawn: (request) => run((t) => t.spawn(request)),
    list: () => run((t) => t.list()),
    kill: (id, signal) => run((t) => t.kill(id, signal)),
    attach: (id, handlers) => run((t) => t.attach(id, handlers)),
  }
}

/**
 * Options of `connectBrowserTransport`: the fetch and WebSocket implementations to use.
 *
 * @experimental
 */
export interface BrowserTransportOptions {
  /** Default the global `fetch`; also handed to the transport it builds. */
  fetch?: FetchLike
  /** Default the global `WebSocket`. */
  WebSocket?: typeof WebSocket
}

/**
 * The transport for the host at `origin`: token mode when its token endpoint
 * answers 200, cookie mode on 404, an error otherwise. Resolves once the mode is
 * known; the token mode transport itself stays lazy (it refetches on a 401).
 *
 * @experimental
 */
export async function connectBrowserTransport(
  origin: string,
  options: BrowserTransportOptions = {},
): Promise<TerminalTransport> {
  const base = origin.replace(/\/+$/, '')
  const doFetch: FetchLike = options.fetch ?? ((...args) => globalThis.fetch(...args))
  const wsOptions = {
    fetch: doFetch,
    ...(options.WebSocket ? { WebSocket: options.WebSocket } : {}),
  }
  const res = await doFetch(`${base}${TOKEN_PATH}`)
  if (res.status === 404) return createWsTransport(base, undefined, wsOptions)
  if (!res.ok) {
    throw new TerminalHttpError(res.status, `could not reach the terminal host (${res.status})`)
  }
  return lazyTransport(async () =>
    createWsTransport(base, await fetchTerminalToken(base, doFetch), wsOptions),
  )
}
