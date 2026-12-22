import { describe, expect, it, vi } from 'vitest'
import {
  TerminalHttpError,
  connectBrowserTransport,
  fetchTerminalToken,
  lazyTransport,
  type TerminalTransport,
} from '../src/core/index.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('fetchTerminalToken', () => {
  it('reads the token off the host’s token endpoint', async () => {
    const doFetch = vi.fn(async () => json({ token: 'boot-1' }))
    expect(await fetchTerminalToken('http://127.0.0.1:16175/', doFetch)).toBe('boot-1')
    expect(doFetch).toHaveBeenCalledWith('http://127.0.0.1:16175/api/terminal/token')
  })

  it('fails with the status when the host refuses', async () => {
    const doFetch = vi.fn(async () => new Response('', { status: 403 }))
    await expect(fetchTerminalToken('', doFetch)).rejects.toMatchObject({ status: 403 })
  })

  it('refuses a reply that carries no token', async () => {
    const doFetch = vi.fn(async () => json({ token: '' }))
    await expect(fetchTerminalToken('', doFetch)).rejects.toBeInstanceOf(TerminalHttpError)
  })

  it('refuses a 200 that is not JSON (a proxy or error page)', async () => {
    const doFetch = vi.fn(async () => new Response('<html>sign in</html>', { status: 200 }))
    await expect(fetchTerminalToken('', doFetch)).rejects.toBeInstanceOf(TerminalHttpError)
  })

  it('refuses a JSON null', async () => {
    const doFetch = vi.fn(async () => json(null))
    await expect(fetchTerminalToken('', doFetch)).rejects.toBeInstanceOf(TerminalHttpError)
  })
})

function fakeTransport(spawn: TerminalTransport['spawn']): TerminalTransport {
  return {
    profiles: async () => [],
    spawn,
    list: async () => [],
    kill: async () => {},
    attach: async () => {
      throw new Error('unused')
    },
  }
}

describe('lazyTransport', () => {
  it('connects once, on first use', async () => {
    const connect = vi.fn(async () => fakeTransport(async () => ({ id: 's1' }) as never))
    const t = lazyTransport(connect)
    expect(connect).not.toHaveBeenCalled()
    await t.spawn({ profile: 'claude' })
    await t.spawn({ profile: 'claude' })
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('reconnects once after a 401, since the host restarted with a new token', async () => {
    let boots = 0
    const connect = vi.fn(async () => {
      const boot = ++boots
      return fakeTransport(async () => {
        if (boot === 1) throw new TerminalHttpError(401, 'terminal token required')
        return { id: `boot-${boot}` } as never
      })
    })
    const t = lazyTransport(connect)
    expect(await t.spawn({ profile: 'claude' })).toEqual({ id: 'boot-2' })
    expect(connect).toHaveBeenCalledTimes(2)
  })

  it('does not loop on a second 401, and passes other errors through', async () => {
    const t = lazyTransport(async () =>
      fakeTransport(async () => {
        throw new TerminalHttpError(401, 'still no')
      }),
    )
    await expect(t.spawn({})).rejects.toMatchObject({ status: 401 })

    const refused = lazyTransport(async () =>
      fakeTransport(async () => {
        throw new TerminalHttpError(403, 'cwd not permitted')
      }),
    )
    await expect(refused.spawn({})).rejects.toMatchObject({ status: 403 })
  })

  it('tries again to connect after a failed connect', async () => {
    let attempts = 0
    const t = lazyTransport(async () => {
      if (++attempts === 1) throw new Error('token endpoint down')
      return fakeTransport(async () => ({ id: 's' }) as never)
    })
    await expect(t.spawn({})).rejects.toThrow('token endpoint down')
    await expect(t.spawn({})).resolves.toEqual({ id: 's' })
  })
})

describe('connectBrowserTransport', () => {
  /** A fake host: the token endpoint answers `tokenStatus`; control calls are recorded. */
  function host(tokenStatus: number, token = 'boot-1') {
    const calls: { url: string; headers: Record<string, string> }[] = []
    const doFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/terminal/token')) {
        return tokenStatus === 200 ? json({ token }) : new Response('', { status: tokenStatus })
      }
      calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> })
      return json([])
    })
    return { calls, fetch: doFetch }
  }

  it('uses token mode when the token endpoint answers', async () => {
    const h = host(200)
    const t = await connectBrowserTransport('http://example.test:1/', { fetch: h.fetch })
    await t.list()
    expect(h.calls).toEqual([
      { url: 'http://example.test:1/api/terminal/list', headers: { 'x-terminal-token': 'boot-1' } },
    ])
  })

  it('uses cookie mode on a 404: no token header', async () => {
    const h = host(404)
    const t = await connectBrowserTransport('http://example.test:1', { fetch: h.fetch })
    await t.list()
    expect(h.calls).toEqual([{ url: 'http://example.test:1/api/terminal/list', headers: {} }])
  })

  it('fails on any other status', async () => {
    for (const status of [401, 403, 500]) {
      await expect(
        connectBrowserTransport('http://example.test:1', { fetch: host(status).fetch }),
      ).rejects.toMatchObject({ status })
    }
  })
})
