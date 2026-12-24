/**
 * The loopback dev connection a browser page may name through
 * `window.__TERMINAL_DEV` (`{ baseUrl, token }`). The token is sent to
 * `baseUrl`, so a page-set global is honoured only when that is a loopback
 * http(s) address; anything else is ignored.
 */
export interface TerminalDev {
  baseUrl: string
  token: string
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

export function isLoopbackHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(url.hostname)
    )
  } catch {
    return false
  }
}

/**
 * `dev` when it is well-formed and loopback. A malformed or non-loopback one
 * calls `warn` once and gives undefined.
 */
export function acceptTerminalDev(
  dev: Partial<TerminalDev> | undefined,
  warn: (message: string) => void,
): TerminalDev | undefined {
  if (!dev) return undefined
  if (typeof dev.token !== 'string' || !isLoopbackHttpUrl(dev.baseUrl)) {
    warn('[terminal] ignoring window.__TERMINAL_DEV: baseUrl must be a loopback http(s) URL')
    return undefined
  }
  return { baseUrl: dev.baseUrl as string, token: dev.token }
}
