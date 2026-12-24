import { request as httpRequest } from 'node:http'

import { afterEach, describe, expect, test } from 'vitest'

import {
  createHttpApi,
  newToken,
  readBody,
  serveHttp,
  tokenEquals,
  type HttpApi,
  type HttpServer,
} from '../../src/http/index.ts'
import { captureContext } from '../../src/io.ts'
import { fixture, type Fixture } from './fixture.ts'

const CTX = { cwd: '/repo', env: {} }

interface Sent {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json<T = Record<string, unknown>>(): T
}

/** A raw request, so a test can send any Host or Origin header. */
function send(
  server: HttpServer,
  options: { method?: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<Sent> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: server.port,
        method: options.method ?? 'GET',
        path: options.path,
        headers: options.headers ?? {},
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => (body += c))
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            body,
            json: () => JSON.parse(body),
          }),
        )
      },
    )
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

let running: HttpServer[] = []
afterEach(async () => {
  await Promise.all(running.map((s) => s.stop()))
  running = []
})

async function start(
  f: Fixture = fixture(),
  options: Partial<Parameters<typeof createHttpApi>[1]> = {},
): Promise<{ f: Fixture; api: HttpApi; server: HttpServer; auth: Record<string, string> }> {
  const api = createHttpApi(f.app, { context: CTX, ...options })
  const server = await serveHttp(api.fetch)
  running.push(server)
  return { f, api, server, auth: { authorization: `Bearer ${api.token}` } }
}

const post = (
  server: HttpServer,
  path: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<Sent> =>
  send(server, {
    method: 'POST',
    path,
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

describe('checks', () => {
  test('every route needs the token, and answers the same 401 without it', async () => {
    const { server, api } = await start()
    for (const path of ['/schema', '/help', '/commands/items', '/nope']) {
      const res = await send(server, { path })
      expect([res.status, res.body]).toEqual([401, 'unauthorized'])
    }
    const wrong = await send(server, { path: '/schema', headers: { authorization: 'Bearer nope' } })
    expect(wrong.status).toBe(401)
    const cookie = await send(server, { path: '/schema', headers: { cookie: `t=${api.token}` } })
    expect(cookie.status).toBe(401)
  })

  test('a Host that is not loopback is refused, even with the token', async () => {
    const { server, auth } = await start()
    const res = await send(server, { path: '/schema', headers: { ...auth, host: 'evil.test' } })
    expect([res.status, res.body]).toEqual([403, 'forbidden'])
    for (const host of [`localhost:${server.port}`, `127.0.0.1:${server.port}`, '[::1]']) {
      expect((await send(server, { path: '/schema', headers: { ...auth, host } })).status).toBe(200)
    }
  })

  test('on port 80, a Host with no port is the server, since clients leave it out', () => {
    const at = (port: number, host: string) =>
      createHttpApi(fixture().app, { context: CTX, port }).checkOrigin(
        new Request('http://127.0.0.1/schema', { headers: { host } }),
      )
    expect(at(80, '127.0.0.1')).toBeNull()
    expect(at(80, 'localhost:80')).toBeNull()
    expect(at(80, '127.0.0.1:81')?.status).toBe(403)
    expect(at(8080, '127.0.0.1')?.status).toBe(403)
  })

  test('an Origin that is not this server, or a cross-site fetch, is refused', async () => {
    const { server, auth } = await start()
    const other = await send(server, {
      path: '/schema',
      headers: { ...auth, origin: 'http://evil.test' },
    })
    expect(other.status).toBe(403)
    const port = await send(server, {
      path: '/schema',
      headers: { ...auth, origin: 'http://localhost:1' },
    })
    expect(port.status).toBe(403)
    const site = await send(server, {
      path: '/schema',
      headers: { ...auth, 'sec-fetch-site': 'cross-site' },
    })
    expect(site.status).toBe(403)
    const same = await send(server, {
      path: '/schema',
      headers: { ...auth, origin: `http://127.0.0.1:${server.port}` },
    })
    expect(same.status).toBe(200)
  })

  test('the Host check comes before the token check', async () => {
    const { server } = await start()
    expect((await send(server, { path: '/schema', headers: { host: 'evil.test' } })).status).toBe(
      403,
    )
  })

  test('a body over the limit is refused, after the token check', async () => {
    const { server, auth } = await start(fixture(), { maxBodyBytes: 64 })
    const big = JSON.stringify({ name: 'x'.repeat(100) })
    const unauthenticated = await post(server, '/commands/items/add', big, {})
    expect(unauthenticated.status).toBe(401)
    const res = await post(server, '/commands/items/add', big, auth)
    expect(res.status).toBe(413)
    // Without a length header, the limit holds as the body is read.
    const api = createHttpApi(fixture().app, { context: CTX, maxBodyBytes: 64 })
    const streamed = await api.fetch(
      new Request('http://127.0.0.1/commands/items/add', {
        method: 'POST',
        headers: {
          host: '127.0.0.1',
          authorization: `Bearer ${api.token}`,
          'content-type': 'application/json',
        },
        body: new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(big))
            c.close()
          },
        }),
        duplex: 'half',
      } as RequestInit),
    )
    expect(streamed.status).toBe(413)
  })

  test('a command call must be JSON', async () => {
    const { server, auth } = await start()
    const res = await send(server, {
      method: 'POST',
      path: '/commands/items/add',
      headers: { ...auth, 'content-type': 'text/plain' },
      body: '{}',
    })
    expect(res.status).toBe(415)
    expect((await post(server, '/commands/items/add', '{nope', auth)).status).toBe(400)
  })

  test('the wrong method is refused', async () => {
    const { server, auth } = await start()
    expect((await send(server, { path: '/commands/items', headers: auth })).status).toBe(405)
    expect((await post(server, '/schema', {}, auth)).status).toBe(405)
    expect((await post(server, '/help', {}, auth)).status).toBe(405)
  })

  test('there is no CORS: a preflight, which carries no token, gets no access-control headers', async () => {
    const { server } = await start()
    const res = await send(server, {
      method: 'OPTIONS',
      path: '/commands/items',
      headers: {
        origin: `http://127.0.0.1:${server.port}`,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type',
      },
    })
    expect(Object.keys(res.headers).filter((h) => h.startsWith('access-control-'))).toEqual([])
    expect(res.status).toBe(401)
  })

  test('the Bearer scheme is case-insensitive', async () => {
    const { server, api } = await start()
    for (const scheme of ['bearer', 'BEARER']) {
      const res = await send(server, {
        path: '/schema',
        headers: { authorization: `${scheme} ${api.token}` },
      })
      expect(res.status).toBe(200)
    }
  })

  test('[::1] with a port, and its own Origin, are accepted', async () => {
    const { server, auth } = await start()
    const host = `[::1]:${server.port}`
    const res = await send(server, {
      path: '/schema',
      headers: { ...auth, host, origin: `http://${host}` },
    })
    expect(res.status).toBe(200)
  })

  test('with a port, a Host that names another port is refused', async () => {
    const f = fixture()
    let api: HttpApi | undefined
    const server = await serveHttp((r) => api!.fetch(r))
    running.push(server)
    api = createHttpApi(f.app, { context: CTX, port: server.port })
    const auth = { authorization: `Bearer ${api.token}` }
    const right = await send(server, { path: '/schema', headers: auth })
    expect(right.status).toBe(200)
    for (const host of ['127.0.0.1:65000', '127.0.0.1', 'localhost:1']) {
      const res = await send(server, { path: '/schema', headers: { ...auth, host } })
      expect([host, res.status]).toEqual([host, 403])
    }
  })
})

describe('routes', () => {
  test('GET /schema lists the callable commands with their args', async () => {
    const { server, auth } = await start()
    const res = await send(server, { path: '/schema', headers: auth })
    const doc = res.json<{ kind: string; commands: { path: string[]; args: unknown }[] }>()
    expect(doc.kind).toBe('http-schema')
    const paths = doc.commands.map((c) => c.path.join(' '))
    expect(paths).toContain('items add')
    expect(paths).not.toContain('secret')
    expect(paths).not.toContain('tui')
    expect(paths).not.toContain('serve-api')
    expect(doc.commands.find((c) => c.path.join(' ') === 'items add')!.args).toMatchObject({
      required: ['name'],
    })
  })

  test('GET /help answers the help document', async () => {
    const { server, auth } = await start()
    const res = await send(server, { path: '/help/items?depth=all&full', headers: auth })
    expect(res.json()).toMatchObject({ kind: 'help', help: { path: ['items'] } })
    expect((await send(server, { path: '/help/nope', headers: auth })).status).toBe(404)
  })

  test('POST /commands/<path> round-trips the same document as --json', async () => {
    const { f, server, auth } = await start(fixture(), { globals: { dir: '/fixed' } })
    const res = await post(server, '/commands/items/add', { name: 'c' }, auth)
    expect(res.status).toBe(200)
    expect(res.headers['x-exit-code']).toBe('0')
    expect(res.headers['cache-control']).toBe('no-store')
    const doc = res.json()
    expect(f.app.documentContract(['items', 'add']).safeParse(doc).success).toBe(true)
    expect(doc).toMatchObject({ schemaVersion: 1, kind: 'items', dir: '/fixed' })
    const list = await post(server, '/commands/items', '', auth)
    expect(list.json()).toMatchObject({ kind: 'items' })
  })

  test('wrong arguments are 400, a failed run is 422, no such command is 404', async () => {
    const { server, auth } = await start()
    const usage = await post(server, '/commands/items/add', {}, auth)
    expect([usage.status, usage.json()]).toEqual([
      400,
      { schemaVersion: 1, kind: 'error', code: 'usage', exit: 2, message: "'name' is required" },
    ])
    const failed = await post(server, '/commands/fails', {}, auth)
    expect([failed.status, failed.json()]).toEqual([
      422,
      {
        schemaVersion: 1,
        kind: 'error',
        code: 'error',
        exit: 1,
        message: 'it broke',
        hint: 'try again',
      },
    ])
    expect((await post(server, '/commands/nope', {}, auth)).status).toBe(404)
    expect((await post(server, '/commands/tui', {}, auth)).status).toBe(404)
    expect((await send(server, { path: '/nope', headers: auth })).status).toBe(404)
    expect((await send(server, { path: '/help/%E0%A4%A', headers: auth })).status).toBe(400)
  })

  test('a non-zero exit with a document is 200 with the exit code', async () => {
    const { server, auth } = await start()
    const res = await post(server, '/commands/trust', { untrust: true }, auth)
    expect([res.status, res.headers['x-exit-code']]).toEqual([200, '1'])
  })

  test('under a prefix, only paths under it are answered', async () => {
    const { server, auth, api } = await start(fixture(), { prefix: '/api/' })
    expect(api.prefix).toBe('/api')
    expect((await send(server, { path: '/api/schema', headers: auth })).status).toBe(200)
    expect((await send(server, { path: '/schema', headers: auth })).status).toBe(404)
    expect(api.handles(new Request('http://x/api/help'))).toBe(true)
    expect(api.handles(new Request('http://x/apix'))).toBe(false)
  })

  test('readOnly mounts only the commands that change nothing', async () => {
    const { server, auth } = await start(fixture(), { readOnly: true })
    expect((await post(server, '/commands/items/add', { name: 'c' }, auth)).status).toBe(404)
    expect((await post(server, '/commands/items/list', {}, auth)).status).toBe(200)
  })
})

describe('cli-only commands', () => {
  test('a cli-only command is not served, and a trust grant is refused with 403', async () => {
    const { f, server, auth } = await start()
    expect((await post(server, '/commands/secret', {}, auth)).status).toBe(404)
    const grant = await post(server, '/commands/trust', {}, auth)
    expect([grant.status, grant.json()]).toEqual([
      403,
      {
        schemaVersion: 1,
        kind: 'error',
        code: 'cli-only',
        exit: 1,
        message: "'tooly trust' runs from the command line only",
        refused: 'cli-only',
      },
    ])
    const write = await post(server, '/commands/config/set', { key: 'trust', value: '{}' }, auth)
    expect(write.status).toBe(403)
    expect(f.trusted.size).toBe(0)
    const show = await post(server, '/commands/trust', { show: true }, auth)
    expect(show.status).toBe(200)
  })

  test('a mount that lists one in confirm runs it only with a fresh nonce for the same request', async () => {
    const { f, server, auth } = await start(fixture(), { confirm: [['trust']] })
    const first = await post(server, '/commands/trust', {}, auth)
    expect(first.status).toBe(428)
    const ask = first.json<{ kind: string; nonce: string; command: string }>()
    expect(ask).toMatchObject({ kind: 'confirm', command: 'tooly trust' })
    expect(f.trusted.size).toBe(0)

    // The nonce is bound to the request it was issued for.
    const other = await post(
      server,
      '/commands/trust',
      { scope: 'x' },
      { ...auth, 'x-confirm': ask.nonce },
    )
    expect(other.status).toBe(403)

    const again = await post(server, '/commands/trust', {}, auth)
    const nonce = again.json<{ nonce: string }>().nonce
    const ok = await post(server, '/commands/trust', {}, { ...auth, 'x-confirm': nonce })
    expect(ok.status).toBe(200)
    expect(f.trusted.has('/repo')).toBe(true)
    // And it works once.
    const replay = await post(server, '/commands/trust', {}, { ...auth, 'x-confirm': nonce })
    expect(replay.status).toBe(403)
    // A cli-only command not listed in confirm is still refused.
    expect(
      (await post(server, '/commands/config/set', { key: 'trust', value: '1' }, auth)).status,
    ).toBe(403)
  })

  test('a nonce expires', async () => {
    const { server, auth } = await start(fixture(), { confirm: [['trust']], confirmTtlMs: -1 })
    const nonce = (await post(server, '/commands/trust', {}, auth)).json<{ nonce: string }>().nonce
    expect(
      (await post(server, '/commands/trust', {}, { ...auth, 'x-confirm': nonce })).status,
    ).toBe(403)
  })

  test('at most 64 nonces are outstanding; the oldest is dropped first', async () => {
    const { server, auth } = await start(fixture(), { confirm: [['trust']] })
    const nonces: string[] = []
    for (let i = 0; i < 65; i++) {
      const asked = await post(server, '/commands/trust', {}, auth)
      expect(asked.status).toBe(428)
      nonces.push(asked.json<{ nonce: string }>().nonce)
    }
    const confirm = async (nonce: string) =>
      (await post(server, '/commands/trust', {}, { ...auth, 'x-confirm': nonce })).status
    expect(await confirm(nonces[0]!)).toBe(403)
    expect(await confirm(nonces[64]!)).toBe(200)
    expect(await confirm(nonces[1]!)).toBe(200)
  })

  test('the schema marks a confirmable command', async () => {
    const { server, auth } = await start(fixture(), { confirm: [['secret']] })
    const doc = (await send(server, { path: '/schema', headers: auth })).json<{
      commands: { path: string[]; confirm?: boolean }[]
    }>()
    expect(doc.commands.find((c) => c.path[0] === 'secret')).toMatchObject({ confirm: true })
  })
})

describe('streaming', () => {
  test('Accept: application/x-ndjson streams the events, then the document', async () => {
    const { server, auth } = await start()
    const res = await post(
      server,
      '/commands/watch',
      { steps: '2' },
      {
        ...auth,
        accept: 'application/x-ndjson',
      },
    )
    expect(res.headers['content-type']).toBe('application/x-ndjson')
    expect(
      res.body
        .trimEnd()
        .split('\n')
        .map((l) => JSON.parse(l)),
    ).toEqual([
      { schemaVersion: 1, kind: 'step', step: 1 },
      { schemaVersion: 1, kind: 'step', step: 2 },
      { schemaVersion: 1, kind: 'watch', steps: 2, cancelled: false },
    ])
  })

  test('a failure before any event keeps its status: 422 for a failed run, 400 for usage', async () => {
    const { server, auth } = await start()
    const stream = { ...auth, accept: 'application/x-ndjson' }
    const failed = await post(server, '/commands/fails', {}, stream)
    expect(failed.status).toBe(422)
    expect(failed.json()).toMatchObject({ kind: 'error', message: 'it broke' })
    const usage = await post(server, '/commands/items/add', { nope: 1 }, stream)
    expect(usage.status).toBe(400)
    expect(usage.json()).toMatchObject({ kind: 'error', code: 'usage' })
  })

  test('a failure after an event ends the stream with an error line', async () => {
    const { defineApp, defineCommand, CommandError } = await import('../../src/command/index.ts')
    const { z } = await import('zod')
    const app = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        late: defineCommand({
          summary: 'fails after one event',
          output: z.object({}),
          events: { kind: 'tick', schema: z.object({ n: z.number() }) },
          run(_i, ctx) {
            ctx.emit({ n: 1 })
            throw new CommandError('late failure')
          },
        }),
      },
    })
    const { server, auth } = await start({ app } as Fixture)
    const res = await post(
      server,
      '/commands/late',
      {},
      { ...auth, accept: 'application/x-ndjson' },
    )
    expect(res.status).toBe(200)
    const lines = res.body
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(lines).toEqual([
      { schemaVersion: 1, kind: 'tick', n: 1 },
      expect.objectContaining({ kind: 'error', message: 'late failure' }),
    ])
  })

  test('a refusal keeps its status', async () => {
    const { server, auth } = await start()
    const res = await post(
      server,
      '/commands/trust',
      {},
      { ...auth, accept: 'application/x-ndjson' },
    )
    expect(res.status).toBe(403)
  })

  test('closing the connection cancels the command', async () => {
    const { f, server, auth } = await start()
    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: server.port,
          method: 'POST',
          path: '/commands/watch',
          headers: { ...auth, 'content-type': 'application/json', accept: 'application/x-ndjson' },
        },
        (res) => {
          res.once('data', () => {
            req.destroy()
            resolve()
          })
        },
      )
      req.on('error', () => {})
      req.on('close', resolve)
      req.end(JSON.stringify({ steps: '1', hang: true }))
      setTimeout(() => reject(new Error('no first line')), 2000)
    })
    await f.aborted
  })

  test('the stream can be cancelled from the reader side', async () => {
    const f = fixture()
    const api = createHttpApi(f.app, { context: CTX })
    const res = await api.fetch(
      new Request('http://127.0.0.1/commands/watch', {
        method: 'POST',
        headers: {
          host: '127.0.0.1',
          authorization: `Bearer ${api.token}`,
          'content-type': 'application/json',
          accept: 'application/x-ndjson',
        },
        body: JSON.stringify({ steps: '1', hang: true }),
      }),
    )
    const reader = res.body!.getReader()
    await reader.read()
    await reader.cancel()
    await f.aborted
  })
})

describe('mounting', () => {
  test('checkOrigin and hasToken guard an app’s own routes', () => {
    const api = createHttpApi(fixture().app, { context: CTX, token: 'fixed' })
    expect(api.token).toBe('fixed')
    const ok = new Request('http://127.0.0.1/', { headers: { host: 'localhost:9' } })
    expect(api.checkOrigin(ok)).toBeNull()
    expect(api.hasToken(ok)).toBe(false)
    const bad = new Request('http://127.0.0.1/', { headers: { host: 'evil.test' } })
    expect(api.checkOrigin(bad)!.status).toBe(403)
    expect(
      api.hasToken(
        new Request('http://127.0.0.1/', { headers: { authorization: 'Bearer fixed' } }),
      ),
    ).toBe(true)
  })

  test('the serve-api command prints the address and token, and stops on the signal', async () => {
    const { app } = fixture()
    const aborter = new AbortController()
    const ctx = { ...captureContext({ cwd: '/repo', env: {} }), signal: aborter.signal }
    const done = app.run(['serve-api', '--read-only'], ctx)
    for (let i = 0; i < 100 && !ctx.io.out.includes('token'); i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    const url = /api {2}(http:\/\/127\.0\.0\.1:\d+)/.exec(ctx.io.out)![1]!
    const token = /token {2}(\S+)/.exec(ctx.io.out)![1]!
    const res = await fetch(`${url}/schema`, { headers: { authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
    // The suggested command keeps the token out of curl's arguments.
    expect(ctx.io.out).toContain(
      `printf 'Authorization: Bearer %s\\n' '${token}' | curl -H @- ${url}/schema`,
    )
    expect(ctx.io.out).not.toContain('curl -H "Authorization')
    const port = Number(new URL(url).port)
    const other = await send({ port } as HttpServer, {
      path: '/schema',
      headers: { authorization: `Bearer ${token}`, host: '127.0.0.1:1' },
    })
    expect(other.status).toBe(403)
    aborter.abort()
    expect(await done).toBe(0)
  })

  test('serve-api refuses a bad port', async () => {
    const { app } = fixture()
    const ctx = captureContext({ cwd: '/repo', env: {} })
    expect(await app.run(['serve-api', '--port', 'x'], ctx)).toBe(2)
    expect(ctx.io.err).toContain('--port needs a number')
  })
})

describe('helpers', () => {
  test('newToken: 32 hex characters, new each call', () => {
    const a = newToken()
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(newToken()).not.toBe(a)
  })

  test('tokenEquals: only the same string', () => {
    expect(tokenEquals('abc', 'abc')).toBe(true)
    expect(tokenEquals('abc', 'abd')).toBe(false)
    expect(tokenEquals('abc', 'abcd')).toBe(false)
    expect(tokenEquals('', '')).toBe(true)
  })

  const post = (body: RequestInit['body'], headers: Record<string, string> = {}): Request =>
    new Request('http://127.0.0.1/', {
      method: 'POST',
      body,
      headers,
      ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
    } as RequestInit)

  test('readBody: the body up to the limit, null past it', async () => {
    expect(await readBody(post('12345678'), 8)).toBe('12345678')
    expect(await readBody(post('123456789'), 8)).toBeNull()
    expect(await readBody(post(null), 8)).toBe('')
  })

  test('readBody: a declared length past the limit is refused unread', async () => {
    expect(await readBody(post('x', { 'content-length': '9' }), 8)).toBeNull()
  })

  test('readBody: an endless chunked body is given up past the limit', async () => {
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(4))
      },
    })
    expect(await readBody(post(endless), 8)).toBeNull()
  })

  test('readBody: multi-byte characters split across chunks decode whole', async () => {
    const bytes = new TextEncoder().encode('é')
    const split = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 1))
        c.enqueue(bytes.slice(1))
        c.close()
      },
    })
    expect(await readBody(post(split), 8)).toBe('é')
  })
})

describe('serveHttp', () => {
  test('a handler that throws answers 500', async () => {
    const server = await serveHttp(() => {
      throw new Error('boom')
    })
    running.push(server)
    const res = await send(server, { path: '/' })
    expect([res.status, res.body]).toEqual([500, 'internal error'])
  })

  test('a request that a web Request cannot hold is refused, and the handler does not run', async () => {
    const seen: string[] = []
    const server = await serveHttp((request) => {
      seen.push(request.url)
      return new Response('ok')
    })
    running.push(server)
    for (const path of ['http://[bad', 'http://', 'http://a:99999/']) {
      const res = await send(server, { path })
      expect([path, res.status, res.body]).toEqual([path, 400, 'bad request'])
    }
    const trace = await send(server, { method: 'TRACE', path: '/' })
    expect([trace.status, trace.body]).toEqual([405, 'method not allowed'])
    expect(trace.headers['allow']).toBe('GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')
    // With no body left unread, the connection stays open.
    expect(trace.headers['connection']).toBe('keep-alive')
    expect(seen).toEqual([])
    // The server still answers what comes after.
    expect((await send(server, { path: '/a' })).status).toBe(200)
  })

  test('a large body streams out whole, and a body-less response ends', async () => {
    const big = 'x'.repeat(8 * 1024 * 1024)
    const server = await serveHttp((req) =>
      new URL(req.url).pathname === '/empty'
        ? new Response(null, { status: 204 })
        : new Response(big),
    )
    running.push(server)
    expect((await send(server, { path: '/' })).body.length).toBe(big.length)
    expect((await send(server, { path: '/empty' })).status).toBe(204)
  })

  test('a reader that disconnects mid-stream cancels the body', async () => {
    let cancelled!: () => void
    const gone = new Promise<void>((resolve) => (cancelled = resolve))
    const server = await serveHttp(
      () =>
        new Response(
          new ReadableStream({
            pull(c) {
              c.enqueue(new Uint8Array(64 * 1024))
            },
            cancel() {
              cancelled()
            },
          }),
        ),
    )
    running.push(server)
    await new Promise<void>((resolve) => {
      const req = httpRequest({ host: '127.0.0.1', port: server.port, path: '/' }, (res) => {
        res.once('data', () => {
          req.destroy()
          resolve()
        })
      })
      req.on('error', () => {})
      req.end()
    })
    await gone
  })

  test('the port is in use: listening fails', async () => {
    const first = await serveHttp(() => new Response('a'))
    running.push(first)
    await expect(serveHttp(() => new Response('b'), { port: first.port })).rejects.toThrow()
  })

  test('the request URL keeps the server as its host, whatever the target names', async () => {
    const seen: string[] = []
    const server = await serveHttp((request) => {
      seen.push(request.url)
      return new Response('ok')
    })
    running.push(server)
    const targets = ['/a?b=1', '//evil.test/a?b=1', 'http://evil.test:81/a?b=1', '//']
    for (const path of targets) expect((await send(server, { path })).status).toBe(200)
    expect(seen).toEqual([
      'http://127.0.0.1/a?b=1',
      'http://127.0.0.1//evil.test/a?b=1',
      'http://127.0.0.1/a?b=1',
      'http://127.0.0.1//',
    ])
  })

  test('every Set-Cookie of a response is sent', async () => {
    const server = await serveHttp(() => {
      const headers = new Headers({ 'x-one': '1' })
      headers.append('set-cookie', 'a=1; Path=/')
      headers.append('set-cookie', 'b=2, c')
      return new Response('ok', { headers })
    })
    running.push(server)
    const res = await send(server, { path: '/' })
    expect(res.headers['set-cookie']).toEqual(['a=1; Path=/', 'b=2, c'])
    expect(res.headers['x-one']).toBe('1')
  })
})
