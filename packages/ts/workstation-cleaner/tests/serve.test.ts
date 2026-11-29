/**
 * The web view's server over real HTTP: it listens on 127.0.0.1 only, signs a
 * browser in once, answers its data routes with JSON, and deletes nothing.
 *
 * HOME and the tool's folders are a temporary directory, and the plugin is a
 * fake one that records every delete it is asked for.
 */
import { afterEach, describe, expect, test } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'

import { main, webData } from '../src/cli.ts'
import { hostDirs } from '../src/config.ts'
import type { Plugin } from '../src/index.ts'
import { PlanSchema, type Plan } from '../src/plan.ts'
import { startServer, type WebServer } from '../src/serve/index.ts'
import type {
  HistoryView,
  PlanView,
  ProgressEvent,
  ReceiptView,
  SurveyStatus,
} from '../src/web/model.ts'
import { foldProgress, renderProgress } from '../src/web/progress.ts'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
})

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wc-serve-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A plugin that proposes `<target>/cache` and records any delete. */
function fake(target: string): Plugin & { removed: string[] } {
  const removed: string[] = []
  const path = join(target, 'cache')
  return {
    name: 'fake',
    detect: () => true,
    discover: () => [
      {
        id: `artifact:${path}`,
        kind: 'artifact',
        path,
        owner: 'fake',
        why: 'idle for 300 hours',
        bytes: 4096,
        evidence: {},
      },
    ],
    delete: (c) => {
      removed.push(c.id)
      return `removed ${c.path}`
    },
    removed,
  }
}

/** Every file and folder under `dir` with its size and mtime. */
function snapshot(dir: string): string[] {
  const out: string[] = []
  const walk = (p: string): void => {
    const s = statSync(p)
    out.push(`${p} ${s.size} ${s.mtimeMs}`)
    if (s.isDirectory()) for (const e of readdirSync(p).sort()) walk(join(p, e))
  }
  walk(dir)
  return out
}

interface Started {
  web: WebServer
  home: string
  target: string
  plugin: ReturnType<typeof fake>
  receipts: string
  call(
    method: string,
    path: string,
    opts?: { headers?: Record<string, string>; body?: string },
  ): Promise<{ status: number; body: string; headers: Record<string, unknown> }>
  signIn(): Promise<string>
}

async function start(): Promise<Started> {
  const home = tempDir()
  const target = join(home, 'dev')
  mkdirSync(join(target, 'cache'), { recursive: true })
  writeFileSync(join(target, 'cache', 'blob'), 'x'.repeat(4096))
  const env = { HOME: home, WORKSTATION_CLEANER_ROOT: home, PATH: process.env['PATH'] ?? '' }
  const dirs = hostDirs(env)
  const receipts = join(dirs.state, 'receipts')
  mkdirSync(receipts, { recursive: true })
  writeFileSync(
    join(receipts, 'receipt-2026-11-28T12-00-00-000Z.json'),
    JSON.stringify({
      version: 1,
      plan: '(swept)',
      status: 'complete',
      startedAt: '2026-11-28T12:00:00.000Z',
      finishedAt: '2026-11-28T12:00:01.000Z',
      warnings: [],
      dropped: [],
      steps: [
        {
          id: 'artifact:/x',
          owner: 'fake',
          preparedBy: [],
          result: 'ok',
          delete: 'removed /x',
          error: null,
          notified: [],
        },
      ],
    }),
  )
  mkdirSync(dirs.logs, { recursive: true })
  writeFileSync(
    join(dirs.logs, 'workstation-cleaner.log'),
    `${JSON.stringify({ at: '2026-11-28T12:00:00.000Z', source: '(swept)', receipt: 'r', status: 'complete' })}\n`,
  )
  // A file outside the receipts folder that a crafted name must not reach.
  writeFileSync(join(home, 'secret.json'), '{"secret": true}')
  symlinkSync(join(home, 'secret.json'), join(receipts, 'link.json'))

  const plugin = fake(target)
  const ctx = captureContext({ cwd: home, env })
  const data = webData(
    {
      worktrees: false,
      branches: false,
      plugin: undefined,
      skipPlugin: undefined,
      config: undefined,
      descriptor: [],
      ignore: [],
    },
    [target],
    ctx,
    { plugins: [plugin], shippedDescriptors: tempDir(), uid: 1000 },
  )
  const web = await startServer({
    data,
    open: false,
    cwd: home,
    stdout: () => {},
    stderr: () => {},
  })
  cleanups.push(() => web.stop())
  web.signIn.arm()
  const port = web.server.port
  const call: Started['call'] = (method, path, opts = {}) =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method,
          path,
          headers: { host: `127.0.0.1:${port}`, ...opts.headers },
        },
        (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (c: string) => (body += c))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
        },
      )
      req.on('error', reject)
      if (opts.body !== undefined) req.write(opts.body)
      req.end()
    })
  const signIn = async (): Promise<string> => {
    const r = await call('POST', '/session', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ boot: web.signIn.bootToken }),
    })
    expect(r.status).toBe(200)
    return (JSON.parse(r.body) as { token: string }).token
  }
  return { web, home, target, plugin, receipts, call, signIn }
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

describe('the web view server', () => {
  test('listens on 127.0.0.1 only and refuses another Host or Origin', async () => {
    const s = await start()
    expect(s.web.server.url).toBe(`http://127.0.0.1:${s.web.server.port}`)
    const token = await s.signIn()
    expect((await s.call('GET', '/', { headers: { host: 'evil.example' } })).status).toBe(403)
    expect(
      (await s.call('GET', '/api/history', { headers: { host: 'evil.example', ...bearer(token) } }))
        .status,
    ).toBe(403)
    expect(
      (
        await s.call('GET', '/api/history', {
          headers: { origin: 'https://evil.example', ...bearer(token) },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await s.call('GET', '/api/history', {
          headers: { 'sec-fetch-site': 'cross-site', ...bearer(token) },
        })
      ).status,
    ).toBe(403)
  })

  test('the page needs no token, says it is read-only and runs only its own script', async () => {
    const s = await start()
    const r = await s.call('GET', '/')
    expect(r.status).toBe(200)
    expect(r.body).toContain('it deletes nothing')
    const policy = String(r.headers['content-security-policy'])
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1]
    expect(nonce).toBeDefined()
    expect(r.body).toContain(`<script type="module" nonce="${nonce}">`)
    expect(r.body).not.toContain(s.web.token)
  })

  test('every data route needs the token; the boot token works once', async () => {
    const s = await start()
    for (const [method, path] of [
      ['GET', '/api/plugins'],
      ['GET', '/api/config'],
      ['POST', '/api/survey'],
      ['GET', '/api/history'],
      ['GET', '/api/receipt?name=x.json'],
      ['GET', '/api/survey/raw?run=1'],
      ['GET', '/api/receipt/raw?name=receipt-2026-11-28T12-00-00-000Z.json'],
      ['GET', '/api/nothing'],
    ] as const) {
      expect((await s.call(method, path)).status).toBe(401)
      expect((await s.call(method, path, { headers: bearer('0'.repeat(32)) })).status).toBe(401)
    }
    const wrong = await s.call('POST', '/session', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ boot: 'nope' }),
    })
    expect(wrong.status).toBe(401)
    const token = await s.signIn()
    expect(token).toBe(s.web.token)
    const again = await s.call('POST', '/session', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ boot: s.web.signIn.bootToken }),
    })
    expect(again.status).toBe(401)
  })

  test('the data routes answer JSON: plugins, config, the survey, history and a receipt', async () => {
    const s = await start()
    const auth = { headers: bearer(await s.signIn()) }
    const json = async (method: string, path: string) => {
      const r = await s.call(method, path, auth)
      expect(r.status, `${method} ${path}`).toBe(200)
      expect(String(r.headers['content-type'])).toMatch(/^application\/json/)
      return JSON.parse(r.body) as unknown
    }
    const plugins = (await json('GET', '/api/plugins')) as { plugins: Array<{ name: string }> }
    expect(plugins.plugins.map((p) => p.name)).toEqual(['fake'])
    const config = (await json('GET', '/api/config')) as { document: { file: string } }
    expect(config.document.file).toContain(s.home)
    const plan = (await json('POST', '/api/survey')) as PlanView
    expect(plan.kind).toBe('plan')
    expect(plan.wouldDelete.total).toEqual({ count: 1, bytes: 4096, unsized: 0 })
    const history = (await json('GET', '/api/history')) as HistoryView
    expect(history.receipts.map((r) => r.name)).toContain('receipt-2026-11-28T12-00-00-000Z.json')
    expect(history.log).toHaveLength(1)
    const receipt = (await json(
      'GET',
      '/api/receipt?name=receipt-2026-11-28T12-00-00-000Z.json',
    )) as ReceiptView
    expect(receipt.status).toBe('complete')
    expect(receipt.steps[0]?.sentence).toBe('removed /x')
  })

  test('a receipt name cannot reach a file outside the receipts folder', async () => {
    const s = await start()
    const auth = { headers: bearer(await s.signIn()) }
    for (const name of [
      '../../../secret.json',
      '..%2F..%2F..%2Fsecret.json',
      encodeURIComponent(join(s.home, 'secret.json')),
      'link.json',
      '.hidden.json',
      'receipt.txt',
      '',
    ]) {
      for (const route of ['/api/receipt', '/api/receipt/raw']) {
        const r = await s.call('GET', `${route}?name=${name}`, auth)
        expect(r.status, `${route} ${name}`).toBe(404)
        expect(r.body).not.toContain('secret')
      }
    }
  })

  test('no route deletes: the survey and every read leave the files as they were', async () => {
    const s = await start()
    const auth = { headers: bearer(await s.signIn()) }
    const before = snapshot(s.home)
    for (const [method, path] of [
      ['GET', '/'],
      ['GET', '/api/plugins'],
      ['GET', '/api/config'],
      ['POST', '/api/survey'],
      ['POST', '/api/survey'],
      ['GET', '/api/history'],
      ['GET', '/api/receipt?name=receipt-2026-11-28T12-00-00-000Z.json'],
      ['GET', '/api/survey/raw?run=2'],
      ['GET', '/api/receipt/raw?name=receipt-2026-11-28T12-00-00-000Z.json'],
    ] as const) {
      expect((await s.call(method, path, auth)).status, path).toBe(200)
    }
    for (const path of [
      '/api/clean',
      '/api/delete',
      '/api/archive',
      '/api/run',
      '/run',
      '/clean',
    ]) {
      expect((await s.call('POST', path, auth)).status, path).toBe(404)
    }
    // Each route takes one method only.
    expect((await s.call('GET', '/api/survey', auth)).status).toBe(405)
    expect((await s.call('DELETE', '/api/history', auth)).status).toBe(405)
    expect(s.plugin.removed).toEqual([])
    expect(snapshot(s.home)).toEqual(before)
  })

  test("the raw routes answer the survey's plan and a receipt's file, as saved", async () => {
    const s = await start()
    const auth = { headers: bearer(await s.signIn()) }
    // Before any survey there is no plan to show.
    expect((await s.call('GET', '/api/survey/raw?run=1', auth)).status).toBe(404)
    const view = JSON.parse((await s.call('POST', '/api/survey', auth)).body) as PlanView
    expect(view.run).toBe(1)
    const raw = await s.call('GET', `/api/survey/raw?run=${view.run}`, auth)
    expect(raw.status).toBe(200)
    expect(String(raw.headers['content-type'])).toMatch(/^application\/json/)
    const plan = JSON.parse(raw.body) as Plan
    expect(PlanSchema.parse(plan)).toEqual(plan)
    expect(plan.candidates.map((c) => c.id)).toEqual([`artifact:${join(s.target, 'cache')}`])
    expect(plan.candidates[0]?.why).toBe('idle for 300 hours')
    // Another run, or none named: 404, so the page says the plan is gone.
    expect((await s.call('GET', '/api/survey/raw?run=7', auth)).status).toBe(404)
    expect((await s.call('GET', '/api/survey/raw', auth)).status).toBe(404)
    await s.call('POST', '/api/survey', auth)
    expect((await s.call('GET', '/api/survey/raw?run=1', auth)).status).toBe(404)
    expect((await s.call('GET', '/api/survey/raw?run=2', auth)).status).toBe(200)

    // A receipt's file as it is, a field this version does not know as well.
    const name = 'receipt-2026-11-28T13-00-00-000Z.json'
    const file = {
      version: 1,
      plan: '(swept)',
      status: 'complete',
      startedAt: '2026-11-28T13:00:00.000Z',
      finishedAt: null,
      warnings: [],
      dropped: [],
      steps: [],
      later: { added: '</pre><script>x</script>' },
    }
    writeFileSync(join(s.receipts, name), JSON.stringify(file))
    const r = await s.call('GET', `/api/receipt/raw?name=${name}`, auth)
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body)).toEqual(file)
    expect((await s.call('POST', `/api/receipt/raw?name=${name}`, auth)).status).toBe(405)
  })

  test('the page has a Raw JSON view with Copy and Download, filled from the raw routes', async () => {
    const s = await start()
    const page = (await s.call('GET', '/')).body
    expect(page).toMatch(/<button class="plain" id="raw-plan" hidden>Raw JSON<\/button>/)
    expect(page).toMatch(/<dialog id="raw"/)
    expect(page).toMatch(/<button class="plain" id="raw-copy" disabled>Copy<\/button>/)
    expect(page).toMatch(
      /<button class="plain" id="raw-download" disabled>Download \.json<\/button>/,
    )
    expect(page).toContain('<pre id="raw-text"></pre>')
    // The script asks for the raw data only when it is wanted.
    expect(page).toContain('/api/survey/raw?run=')
    expect(page).toContain('/api/receipt/raw?name=')
  })

  test('two surveys at once share one run', async () => {
    const s = await start()
    const auth = { headers: bearer(await s.signIn()) }
    let discovers = 0
    const original = s.plugin.discover!
    s.plugin.discover = async (ctx) => {
      discovers += 1
      await new Promise((r) => setTimeout(r, 50))
      return original(ctx)
    }
    const [a, b] = await Promise.all([
      s.call('POST', '/api/survey', auth),
      s.call('POST', '/api/survey', auth),
    ])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(discovers).toBe(1)
  })
})

/** An event in a word or three, to compare orders. */
const line = (e: ProgressEvent): string =>
  e.type === 'hook'
    ? `${e.plugin} ${e.hook} ${e.state}`
    : e.type === 'warning'
      ? `warning ${e.text}`
      : e.type === 'start'
        ? `start ${e.plugins.join(',')}`
        : e.type === 'skipped'
          ? `skipped ${e.plugin}`
          : 'done'

describe('the survey progress route', () => {
  const progress = async (
    s: Started,
    auth: { headers: Record<string, string> },
    run: number,
    since: number,
  ): Promise<SurveyStatus> => {
    const r = await s.call('GET', `/api/survey/progress?run=${run}&since=${since}`, auth)
    expect(r.status).toBe(200)
    return JSON.parse(r.body) as SurveyStatus
  }

  test('needs the token, and is idle before the first survey', async () => {
    const s = await start()
    expect((await s.call('GET', '/api/survey/progress')).status).toBe(401)
    const auth = { headers: bearer(await s.signIn()) }
    expect((await s.call('POST', '/api/survey/progress', auth)).status).toBe(405)
    expect(await progress(s, auth, 0, 0)).toEqual({
      run: 0,
      state: 'idle',
      startedAt: null,
      elapsedMs: 0,
      events: [],
      next: 0,
    })
  })

  test('a slow survey shows each step in order while it runs; every viewer sees the one run', async () => {
    const s = await start()
    const auth = { headers: bearer(await s.signIn()) }
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let discovers = 0
    const original = s.plugin.discover!
    s.plugin.discover = async (ctx) => {
      discovers += 1
      await gate
      // 42 is not a candidate: the survey warns and drops it.
      return [...(await original(ctx)), 42 as never]
    }
    const first = s.call('POST', '/api/survey', auth)
    let status = await progress(s, auth, 0, 0)
    for (
      let i = 0;
      i < 300 && !status.events.some((e) => line(e) === 'fake discover running');
      i++
    ) {
      await new Promise((r) => setTimeout(r, 10))
      status = await progress(s, auth, 0, 0)
    }
    expect(status.state).toBe('running')
    expect(status.run).toBe(1)
    expect(status.events.map(line)).toEqual([
      'start fake',
      'fake detect running',
      'fake detect done',
      'fake discover running',
    ])
    const running = foldProgress(status.events)
    expect(running.plugins[0]).toMatchObject({ name: 'fake', state: 'running', phase: 'discover' })
    expect(renderProgress(status, running)).toContain('Survey running')

    // A second viewer: its survey joins this one, and it reads the same events.
    const second = s.call('POST', '/api/survey', auth)
    expect((await progress(s, auth, 7, 0)).events.map(line)).toEqual(status.events.map(line))
    expect((await progress(s, auth, 1, status.next)).events).toEqual([])

    release()
    const [a, b] = await Promise.all([first, second])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(a.body).toBe(b.body)
    expect(discovers).toBe(1)

    const done = await progress(s, auth, 1, status.next)
    expect(done.state).toBe('done')
    expect(done.events.map(line)).toEqual([
      'warning fake: dropped 42, which is not a candidate',
      'fake discover done',
      'done',
    ])
    const ended = done.events.find((e) => e.type === 'hook')
    expect(ended).toMatchObject({ found: 1 })
    expect(done.events.at(-1)).toMatchObject({ type: 'done', candidates: 1 })
    const all = [...status.events, ...done.events]
    expect(all.map((e) => e.at)).toEqual(all.map((e) => e.at).sort((x, y) => x - y))
    const view = foldProgress(all)
    expect(view.plugins[0]).toMatchObject({ state: 'done', candidates: 1 })
    expect(view.warnings).toEqual(['fake: dropped 42, which is not a candidate'])

    // The next survey is a new run, read from its first event.
    expect((await s.call('POST', '/api/survey', auth)).status).toBe(200)
    const next = await progress(s, auth, 1, done.next)
    expect(next.run).toBe(2)
    expect(next.events[0]).toMatchObject({ type: 'start' })
  })

  test('a hook that fails is a failed step with its error, and a warning', async () => {
    const s = await start()
    const auth = { headers: bearer(await s.signIn()) }
    s.plugin.discover = () => {
      throw new Error('boom <b>')
    }
    expect((await s.call('POST', '/api/survey', auth)).status).toBe(200)
    const status = await progress(s, auth, 0, 0)
    expect(status.events.map(line)).toEqual([
      'start fake',
      'fake detect running',
      'fake detect done',
      'fake discover running',
      'warning fake: discover failed: boom <b>',
      'fake discover failed',
      'done',
    ])
    const html = renderProgress(status, foldProgress(status.events))
    expect(html).toContain('discover failed')
    expect(html).toContain('boom &lt;b&gt;')
    expect(html).not.toContain('<b>')
  })
})

describe('serve on the command line', () => {
  test('a port that is not a number is refused with exit 2; as root it is refused', async () => {
    const home = tempDir()
    const env = { HOME: home, WORKSTATION_CLEANER_ROOT: home, PATH: process.env['PATH'] ?? '' }
    const bad = captureContext({ cwd: home, env })
    expect(await main(['serve', '--port', 'eighty', '--no-open'], bad, { uid: 1000 })).toBe(2)
    expect(bad.io.err).toContain('--port needs a port number')
    const root = captureContext({ cwd: home, env })
    expect(await main(['serve', '--no-open'], root, { uid: 0 })).toBe(1)
    expect(root.io.err).toContain('refusing to run as root')
  })

  test('prints a one-time link on 127.0.0.1 and stops on its signal', async () => {
    const home = tempDir()
    const env = { HOME: home, WORKSTATION_CLEANER_ROOT: home, PATH: process.env['PATH'] ?? '' }
    const stop = new AbortController()
    const ctx = captureContext({ cwd: home, env, signal: stop.signal })
    const running = main(['serve', '--no-open', home], ctx, { plugins: [], uid: 1000 })
    for (let i = 0; i < 100 && !ctx.io.out.includes('boot='); i++) {
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(ctx.io.out).toMatch(/open {7}http:\/\/127\.0\.0\.1:\d+\/\?boot=[0-9a-f]{32}/)
    expect(ctx.io.out).toContain('it deletes nothing')
    stop.abort()
    expect(await running).toBe(0)
  })
})
