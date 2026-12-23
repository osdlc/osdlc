/**
 * The web view's server over real HTTP: it listens on 127.0.0.1 only, signs a
 * browser in once, answers its data routes with JSON, and deletes only what
 * `POST /api/clean` is sent, from the last survey's plan.
 *
 * HOME and the tool's folders are a temporary directory, and the plugin is a
 * fake one that records every delete it is asked for.
 */
import { afterEach, describe, expect, test } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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

import { main, webData, type WebData } from '../src/cli.ts'
import { hostDirs } from '../src/config.ts'
import type { Plugin } from '../src/index.ts'
import { PlanSchema, type Plan } from '../src/plan.ts'
import { startServer, type WebServer } from '../src/serve/index.ts'
import { checkOrigin } from '../src/serve/routes.ts'
import { renderConfirm, renderTickGroups, tickTotal } from '../src/web/clean.ts'
import { renderPlan, tickKinds } from '../src/web/render.ts'
import type {
  CleanStatus,
  CleanView,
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
  data: WebData
  home: string
  target: string
  plugin: Plugin & { removed: string[] }
  receipts: string
  logFile: string
  /** Stops a clean between rows, as Ctrl-C does `serve`'s. */
  interrupt: AbortController
  call(
    method: string,
    path: string,
    opts?: { headers?: Record<string, string>; body?: string },
  ): Promise<{ status: number; body: string; headers: Record<string, unknown> }>
  signIn(): Promise<string>
}

async function start(
  make: (target: string) => Plugin & { removed: string[] } = fake,
): Promise<Started> {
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

  const plugin = make(target)
  const ctx = captureContext({ cwd: home, env })
  const interrupt = new AbortController()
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
    dirs,
    { signal: interrupt.signal },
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
  const logFile = join(dirs.logs, 'workstation-cleaner.log')
  return { web, data, home, target, plugin, receipts, logFile, interrupt, call, signIn }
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

  test('a Host with no port names port 80, as browsers send it there', () => {
    const status = (port: number, headers: Record<string, string>): number =>
      checkOrigin(new Request('http://127.0.0.1/', { headers }), port)?.status ?? 200
    expect(status(80, { host: '127.0.0.1' })).toBe(200)
    expect(status(80, { host: 'localhost', origin: 'http://localhost' })).toBe(200)
    expect(status(80, { host: '127.0.0.1:80' })).toBe(200)
    expect(status(80, { host: '127.0.0.1:8080' })).toBe(403)
    expect(status(80, { host: 'evil.example' })).toBe(403)
    expect(status(80, { host: '127.0.0.1', origin: 'http://evil.example' })).toBe(403)
    expect(status(8080, { host: '127.0.0.1' })).toBe(403)
    expect(status(8080, { host: '127.0.0.1:8080' })).toBe(200)
  })

  test('the page needs no token, says what it deletes and runs only its own script', async () => {
    const s = await start()
    const r = await s.call('GET', '/')
    expect(r.status).toBe(200)
    expect(r.body).toContain('the survey deletes nothing')
    expect(r.body).toContain('a clean deletes only the rows you tick, after you confirm')
    expect(r.body).toContain('<dialog id="confirm"')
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
      ['POST', '/api/clean'],
      ['GET', '/api/clean/progress'],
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

  test('no route but the clean deletes: the survey and every read leave the files as they were', async () => {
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
      ['GET', '/api/clean/progress'],
    ] as const) {
      expect((await s.call(method, path, auth)).status, path).toBe(200)
    }
    for (const path of ['/api/delete', '/api/archive', '/api/run', '/run', '/clean']) {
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

/**
 * A plugin with five rows in `<target>`, each a folder it really removes:
 * `a` and `b` delete by default; `held` and `held2` carry the protest
 * `keep-me`, and `held` is held as well; `lost` costs `lost`, so the core
 * holds it with `discard-user-data`; `busy` is refused.
 */
function many(target: string): Plugin & { removed: string[] } {
  const removed: string[] = []
  const names = ['a', 'b', 'held', 'held2', 'lost', 'busy']
  for (const n of names) {
    mkdirSync(join(target, n), { recursive: true })
    writeFileSync(join(target, n, 'f'), 'x'.repeat(100))
  }
  const id = (n: string): string => `artifact:${join(target, n)}`
  return {
    name: 'fake',
    detect: () => true,
    discover: () =>
      names.map((n) => ({
        id: id(n),
        kind: 'artifact',
        path: join(target, n),
        owner: 'fake',
        why: `row ${n}`,
        bytes: 100,
        evidence: {},
        costDescription: n === 'lost' ? ('lost' as const) : ('rebuild' as const),
        ...(n === 'held'
          ? {
              held: true,
              heldBecause: { title: 'Held: kept by hand', means: 'A person keeps it.' },
            }
          : {}),
      })),
    object: () => [
      { by: 'fake', candidate: id('held'), level: 'protest', code: 'keep-me', reason: 'kept' },
      { by: 'fake', candidate: id('held2'), level: 'protest', code: 'keep-me', reason: 'kept' },
      { by: 'fake', candidate: id('busy'), level: 'refuse', code: 'in-use', reason: 'in use' },
    ],
    delete: (c) => {
      removed.push(c.id)
      rmSync(c.path!, { recursive: true, force: true })
      return `removed ${c.path}`
    },
    removed,
  }
}

const json = { 'content-type': 'application/json' }

/** A server on `make`'s plugin, signed in, with calls for the survey and the clean. */
async function cleanSetUp(make: (target: string) => Plugin & { removed: string[] } = many) {
  const s = await start(make)
  const auth = bearer(await s.signIn())
  const id = (n: string): string => `artifact:${join(s.target, n)}`
  const survey = async (): Promise<PlanView> => {
    const r = await s.call('POST', '/api/survey', { headers: auth })
    expect(r.status).toBe(200)
    return JSON.parse(r.body) as PlanView
  }
  const clean = (body: unknown, headers: Record<string, string> = {}) =>
    s.call('POST', '/api/clean', {
      headers: { ...auth, ...json, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  const receipts = (): string[] => readdirSync(s.receipts).filter((n) => n.endsWith('.json'))
  const logLines = (): number => readFileSync(s.logFile, 'utf8').trim().split('\n').length
  return { s, auth, id, survey, clean, receipts, logLines }
}

describe('cleaning from the web view', () => {
  const setUp = (): ReturnType<typeof cleanSetUp> => cleanSetUp()

  test('each row gets a tick by what stops it; a group tick takes only rows that delete by default', async () => {
    const { survey, id } = await setUp()
    const view = await survey()
    const rows = new Map(view.groups.flatMap((g) => g.candidates).map((c) => [c.id, c]))
    const tickKind = (c: { id: string }) => tickKinds(view).get(c.id)
    const kinds = Object.fromEntries(
      ['a', 'b', 'held', 'held2', 'lost', 'busy'].map((n) => [n, tickKind({ id: id(n) })]),
    )
    expect(kinds).toEqual({
      a: 'group',
      b: 'group',
      held: 'alone',
      held2: 'alone',
      lost: 'alone',
      busy: null,
    })
    for (const c of rows.values()) {
      if (tickKind(c) === 'group') expect(c.action).toBe('run')
      if (c.held || c.objections.some((o) => o.level !== 'note')) {
        expect(tickKind(c)).not.toBe('group')
      }
    }
    const html = renderPlan(view, {}, true)
    expect(html.match(/data-kind="group"/g)).toHaveLength(2)
    expect(html.match(/data-kind="alone"/g)).toHaveLength(3)
    expect(html).toContain('a yes for this row only, allowing <code>keep-me</code>')
    expect(html).toContain('a yes for this row only, allowing <code>discard-user-data</code>')
    // The report has no ticks.
    expect(renderPlan(view)).not.toContain('type="checkbox"')
  })

  test('a request is refused without the token, from another site, not as JSON, or naming what the survey did not find', async () => {
    const { s, auth, id, survey, clean, receipts } = await setUp()
    const before = snapshot(s.home)
    const body = { run: 1, ids: [id('a')], allow: {}, dryRun: false }
    // Before any survey there is no plan to clean from.
    expect((await clean(body)).status).toBe(409)
    const view = await survey()
    expect(view.run).toBe(1)
    const ok = JSON.stringify(body)
    const refusals: Array<[string, Record<string, string>, string, number]> = [
      ['no token', { ...json }, ok, 401],
      ['a wrong token', { ...json, ...bearer('0'.repeat(32)) }, ok, 401],
      ['another origin', { ...auth, ...json, origin: 'https://evil.example' }, ok, 403],
      ['cross-site', { ...auth, ...json, 'sec-fetch-site': 'cross-site' }, ok, 403],
      ['same-site', { ...auth, ...json, 'sec-fetch-site': 'same-site' }, ok, 403],
      ['a form post', { ...auth, 'content-type': 'application/x-www-form-urlencoded' }, ok, 415],
      ['text', { ...auth, 'content-type': 'text/plain' }, ok, 415],
      ['no type', { ...auth }, ok, 415],
      ['not JSON', { ...auth, ...json }, '{run:', 400],
      ['too large', { ...auth, ...json }, 'x'.repeat(1024 * 1024 + 1), 413],
    ]
    for (const [what, headers, text, status] of refusals) {
      const r = await s.call('POST', '/api/clean', { headers, body: text })
      expect(r.status, what).toBe(status)
    }
    const refused: Array<[string, unknown, number, string]> = [
      ['a plan', { ...body, plan: {} }, 400, 'send {'],
      ['no ids', { ...body, ids: [] }, 400, 'tick at least one row'],
      ['an unknown id', { ...body, ids: [id('a'), id('nope')] }, 400, 'is not in survey 1'],
      ['a refused row', { ...body, ids: [id('busy')] }, 400, 'is refused'],
      [
        'an allow for a code the row lacks',
        { ...body, ids: [id('held')], allow: { 'in-use': [id('held')] } },
        400,
        'carries no protest in-use',
      ],
      [
        'an allow for a code another row carries',
        { ...body, ids: [id('a')], allow: { 'keep-me': [id('a')] } },
        400,
        'carries no protest keep-me',
      ],
      [
        'an allow for a row not ticked',
        { ...body, ids: [id('a')], allow: { 'keep-me': [id('held2')] } },
        400,
        'which is not ticked',
      ],
      ['a stale run', { ...body, run: 7 }, 409, 'survey 7 is not the last to end'],
    ]
    for (const [what, sent, status, says] of refused) {
      const r = await clean(sent)
      expect(r.status, what).toBe(status)
      expect(r.body, what).toContain(says)
    }
    // Only POST, as JSON.
    expect((await s.call('GET', '/api/clean', { headers: auth })).status).toBe(405)
    await survey()
    expect((await clean(body)).status).toBe(409)
    expect(s.plugin.removed).toEqual([])
    expect(receipts()).toEqual(['link.json', 'receipt-2026-11-28T12-00-00-000Z.json'])
    expect(snapshot(s.home)).toEqual(before)
  })

  test('a dry run deletes nothing and writes nothing; it says what would run, what it allows and what it leaves out', async () => {
    const { s, id, survey, clean, receipts, logLines } = await setUp()
    await survey()
    const before = snapshot(s.home)
    const lines = logLines()
    const r = await clean({
      run: 1,
      ids: [id('a'), id('held'), id('held2'), id('lost')],
      // held2 is ticked, but its keep-me is not allowed for it.
      allow: { 'keep-me': [id('held')], 'discard-user-data': [id('lost')] },
      dryRun: true,
    })
    expect(r.status).toBe(200)
    const view = JSON.parse(r.body) as CleanView
    expect(view).toMatchObject({ kind: 'clean', clean: 1, survey: 1, dryRun: true })
    expect(view.run.map((x) => x.id).sort()).toEqual([id('a'), id('held'), id('lost')].sort())
    expect(view.total).toEqual({ count: 3, bytes: 300, unsized: 0 })
    expect(view.byPlugin).toEqual([{ plugin: 'fake', count: 3, bytes: 300, unsized: 0 }])
    expect(view.allowed.map((x) => [x.id, x.held, x.protests.map((o) => o.code)])).toEqual(
      expect.arrayContaining([
        [id('held'), true, ['keep-me']],
        [id('lost'), true, ['discard-user-data']],
      ]),
    )
    expect(view.lost.map((x) => x.id)).toEqual([id('lost')])
    expect(view.dropped).toEqual([
      expect.objectContaining({ id: id('held2'), reason: 'not-allowed' }),
    ])
    expect(view.receipt).toBeUndefined()
    const panel = renderConfirm(view)
    expect(panel).toContain('Delete 3 items, 300 B')
    expect(panel).toContain('Rows held or protested that you say yes to (2)')
    expect(panel).toContain('Every row it deletes (3)')
    expect(panel).toContain('<details class="confirm-part every-row" open>')
    for (const n of ['a', 'held', 'lost']) expect(panel).toContain(`artifact:~/dev/${n}<`)
    const flagged = renderConfirm(view, new Set([id('a')]))
    expect(flagged).toContain('Every row it deletes (3), 1 not shown by the filters')
    expect(panel).toContain('Lost for good (1)')
    expect(panel).toContain('Left out by the re-check (1)')
    expect(panel).toContain('<code>keep-me</code>')
    expect(s.plugin.removed).toEqual([])
    expect(snapshot(s.home)).toEqual(before)
    expect(receipts()).toEqual(['link.json', 'receipt-2026-11-28T12-00-00-000Z.json'])
    expect(logLines()).toBe(lines)
    // A dry run saves no plan; only a real run does.
    expect(existsSync(join(s.receipts, '..', 'plans'))).toBe(false)
    // A dry run leaves the survey to clean from.
    const again = await clean({ run: 1, ids: [id('a')], allow: {}, dryRun: true })
    expect(again.status).toBe(200)
  })

  test('a real run deletes exactly the ticked rows, a held row for its own yes only, and writes a receipt and a log line', async () => {
    const { s, auth, id, survey, clean, receipts, logLines } = await setUp()
    await survey()
    const lines = logLines()
    const ticked = {
      run: 1,
      // held2 carries keep-me as held does, but only held got a yes; lost is not ticked.
      ids: [id('a'), id('held'), id('held2')],
      allow: { 'keep-me': [id('held')] },
    }
    const dry = JSON.parse((await clean({ ...ticked, dryRun: true })).body) as CleanView
    expect(dry.run.map((x) => x.id).sort()).toEqual([id('a'), id('held')].sort())
    expect(dry.dropped).toEqual([
      expect.objectContaining({ id: id('held2'), reason: 'not-allowed' }),
    ])
    // Delete takes only what the dry run showed: held2 was not in it.
    const unshown = await clean({ ...ticked, dryRun: false })
    expect(unshown.status).toBe(409)
    expect(unshown.body).toContain('was not in the last dry run')
    expect(s.plugin.removed).toEqual([])
    const r = await clean({
      ...ticked,
      ids: [id('a'), id('held')],
      dryRun: false,
      // Still ticked, as the page sends it: the dry run left it out.
      leftOut: [id('held2')],
    })
    expect(r.status).toBe(200)
    const view = JSON.parse(r.body) as CleanView
    expect(view.dryRun).toBe(false)
    expect(s.plugin.removed.sort()).toEqual([id('a'), id('held')].sort())
    for (const n of ['a', 'held']) expect(existsSync(join(s.target, n)), n).toBe(false)
    for (const n of ['b', 'held2', 'lost', 'busy'])
      expect(existsSync(join(s.target, n)), n).toBe(true)
    // held2, ticked and left out by the dry run, is named in the result with its reason.
    expect(view.dropped).toEqual([
      expect.objectContaining({ id: id('held2'), reason: 'not-allowed' }),
    ])
    const summary = view.receipt!.view.summary
    expect(summary.headline).toBe('Partly done: 2 deleted, 200 B freed · 1 left out')
    const skipped = summary.sections.find((x) => x.key === 'skipped')!
    expect(skipped.cards.flatMap((c) => c.rows.map((r) => r.id))).toEqual([id('held2')])
    // The receipt is where the CLI writes it, and the history lists it.
    const name = view.receipt!.name
    expect(receipts()).toContain(name)
    expect(name).toMatch(/^receipt-.*\.json$/)
    const saved = JSON.parse(readFileSync(join(s.receipts, name), 'utf8')) as {
      status: string
      plan: string
      steps: Array<{ id: string; result: string }>
    }
    expect(saved.status).toBe('complete')
    // The survey's plan is saved beside the receipts, as `plan -o` writes one, and the receipt names it.
    const plans = join(hostDirs({ HOME: s.home, WORKSTATION_CLEANER_ROOT: s.home }).state, 'plans')
    expect(saved.plan.startsWith(`${plans}/plan-`)).toBe(true)
    const kept = JSON.parse(readFileSync(saved.plan, 'utf8')) as Plan
    expect(PlanSchema.parse(kept)).toEqual(kept)
    expect(kept.candidates.map((c) => c.id)).toContain(id('held2'))
    expect(saved.steps.map((x) => [x.id, x.result]).sort()).toEqual(
      [
        [id('a'), 'ok'],
        [id('held'), 'ok'],
      ].sort(),
    )
    expect(view.receipt!.view.freed).toEqual({ count: 2, bytes: 200, unsized: 0 })
    expect(logLines()).toBe(lines + 1)
    const history = JSON.parse(
      (await s.call('GET', '/api/history', { headers: auth })).body,
    ) as HistoryView
    expect(history.receipts[0]?.name).toBe(name)
    expect(history.receipts[0]?.source).toBe(saved.plan)
    // History sizes and explains a web receipt from that plan, as it does a CLI one.
    const shown = JSON.parse(
      (await s.call('GET', `/api/receipt?name=${name}`, { headers: auth })).body,
    ) as ReceiptView
    expect(shown.planFound).toBe(true)
    expect(shown.freed).toEqual({ count: 2, bytes: 200, unsized: 0 })
    expect(shown.steps.map((x) => x.candidate?.why).sort()).toEqual(['row a', 'row held'])
    // History's line reads the plan too, so it says the sizes the receipt view does.
    expect(history.receipts[0]?.headline).toBe(shown.summary.headline)
    expect(shown.summary.headline).toContain('200 B freed')
    expect(history.receipts[0]).toMatchObject({ deleted: 2, notDone: 0 })

    // The survey no longer says what is on disk: a second clean from it is refused.
    const twice = await clean({ run: 1, ids: [id('b')], allow: {}, dryRun: false })
    expect(twice.status).toBe(409)
    expect(twice.body).toContain('a clean has run since survey 1')
    expect(s.plugin.removed).toHaveLength(2)
  })

  test('the saved plan holds the ticked rows and none of the yeses: clean --plan on it runs only them, and a held one needs its yes again', async () => {
    const { s, id, survey, clean } = await setUp()
    await survey()
    const ticked = { run: 1, ids: [id('a'), id('held')], allow: { 'keep-me': [id('held')] } }
    expect((await clean({ ...ticked, dryRun: true })).status).toBe(200)
    const r = await clean({ ...ticked, dryRun: false })
    expect(r.status).toBe(200)
    const view = JSON.parse(r.body) as CleanView
    const receipt = JSON.parse(readFileSync(join(s.receipts, view.receipt!.name), 'utf8')) as {
      plan: string
    }
    const kept = PlanSchema.parse(JSON.parse(readFileSync(receipt.plan, 'utf8')))
    expect(kept.select).toEqual([id('a'), id('held')])
    expect(kept.pick).toEqual([])
    expect(kept.allow).toEqual([])
    const env = { HOME: s.home, WORKSTATION_CLEANER_ROOT: s.home, PATH: process.env['PATH'] ?? '' }
    const ctx = captureContext({ cwd: s.home, env })
    const code = await main(
      ['clean', '--plan', receipt.plan, '--dry-run', '--format', 'json'],
      ctx,
      {
        plugins: [s.plugin],
        shippedDescriptors: tempDir(),
        uid: 1000,
      },
    )
    expect(code).toBe(0)
    const dry = JSON.parse(ctx.io.out) as {
      run: string[]
      dropped: Array<{ id: string; reason: string }>
    }
    // Only the ticked rows: b and the other rows that delete by default are not in it.
    expect(dry.run).toEqual([id('a')])
    // The page's yes for held is not in the file: it needs its yes again.
    expect(dry.dropped).toEqual([
      expect.objectContaining({ id: id('held'), reason: 'not-allowed' }),
    ])
  })

  test('the plan is saved only once a receipt is: no receipt, no plan and no receipt in the log; a plan that cannot be saved is a warning', async () => {
    const { s, id, survey, clean, receipts } = await setUp()
    const plans = join(s.receipts, '..', 'plans')
    const lastLog = () =>
      JSON.parse(readFileSync(s.logFile, 'utf8').trim().split('\n').at(-1)!) as {
        receipt: string | null
        status: string
      }
    const ticked = { run: 1, ids: [id('a')], allow: {} }
    // The receipt cannot be written: the run fails before any row, and saves no plan.
    await survey()
    expect((await clean({ ...ticked, dryRun: true })).status).toBe(200)
    const before = receipts()
    chmodSync(s.receipts, 0o555)
    try {
      const r = await clean({ ...ticked, dryRun: false })
      expect(r.status).toBe(422)
    } finally {
      chmodSync(s.receipts, 0o755)
    }
    expect(receipts()).toEqual(before)
    expect(existsSync(plans)).toBe(false)
    expect(lastLog()).toEqual(expect.objectContaining({ receipt: null, status: 'failed' }))
    expect(s.plugin.removed).toEqual([])
    // The plan cannot be saved: the clean runs, its receipt is logged, and it warns.
    writeFileSync(plans, 'not a folder')
    await survey()
    expect((await clean({ ...ticked, run: 2, dryRun: true })).status).toBe(200)
    const r = await clean({ ...ticked, run: 2, dryRun: false })
    expect(r.status).toBe(200)
    const view = JSON.parse(r.body) as CleanView
    expect(s.plugin.removed).toEqual([id('a')])
    expect(view.warnings.some((w) => w.startsWith('the plan could not be saved to '))).toBe(true)
    expect(lastLog()).toEqual(
      expect.objectContaining({
        receipt: join(s.receipts, view.receipt!.name),
        status: 'complete',
      }),
    )
  })

  test('a clean and a survey never run at once; the clean shows its progress', async () => {
    const { s, auth, id, survey, clean } = await setUp()
    await survey()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const remove = s.plugin.delete!
    s.plugin.delete = async (c, ctx) => {
      await gate
      return remove(c, ctx)
    }
    expect((await clean({ run: 1, ids: [id('a'), id('b')], allow: {}, dryRun: true })).status).toBe(
      200,
    )
    const running = clean({ run: 1, ids: [id('a'), id('b')], allow: {}, dryRun: false })
    const progress = async (): Promise<CleanStatus> =>
      JSON.parse(
        (await s.call('GET', '/api/clean/progress?run=0&since=0', { headers: auth })).body,
      ) as CleanStatus
    let status = await progress()
    for (let i = 0; i < 300 && !status.events.some((e) => e.type === 'step'); i++) {
      await new Promise((r) => setTimeout(r, 10))
      status = await progress()
    }
    expect(status).toMatchObject({ run: 2, survey: 1, dryRun: false, state: 'running' })
    expect(status.events[0]).toMatchObject({ type: 'start', plugins: ['fake'] })
    expect(status.events.find((e) => e.type === 'checked')).toMatchObject({ run: 2, dropped: 0 })
    expect(status.events.at(-1)).toMatchObject({ type: 'step', state: 'running' })

    const surveyed = await s.call('POST', '/api/survey', { headers: auth })
    expect(surveyed.status).toBe(409)
    expect(surveyed.body).toContain('a clean is running')
    const second = await clean({ run: 1, ids: [id('b')], allow: {}, dryRun: true })
    expect(second.status).toBe(409)
    expect(second.body).toContain('another clean is running')

    release()
    expect((await running).status).toBe(200)
    const done = await progress()
    expect(done.state).toBe('done')
    expect(done.events.filter((e) => e.type === 'step' && e.state === 'ok')).toHaveLength(2)

    // And no clean while a survey runs.
    let open!: () => void
    const held = new Promise<void>((r) => (open = r))
    const discover = s.plugin.discover!
    s.plugin.discover = async (ctx) => {
      await held
      return discover(ctx)
    }
    const surveying = s.call('POST', '/api/survey', { headers: auth })
    for (let i = 0; i < 300; i++) {
      const p = JSON.parse(
        (await s.call('GET', '/api/survey/progress?run=0&since=0', { headers: auth })).body,
      ) as SurveyStatus
      if (p.run === 2 && p.state === 'running') break
      await new Promise((r) => setTimeout(r, 10))
    }
    const during = await clean({ run: 1, ids: [id('b')], allow: {}, dryRun: true })
    expect(during.status).toBe(409)
    expect(during.body).toContain('a survey is running')
    open()
    expect((await surveying).status).toBe(200)
  })
})

/** Rows in `<target>`: `o` holds `o/i`, both deleting by default; `p` holds `p/r`, which is refused; `q` holds `q/h`, which is held. */
function nested(target: string): Plugin & { removed: string[] } {
  const removed: string[] = []
  const paths = ['o', 'o/i', 'p', 'p/r', 'q', 'q/h']
  for (const p of paths) mkdirSync(join(target, p), { recursive: true })
  const id = (p: string): string => `artifact:${join(target, p)}`
  return {
    name: 'fake',
    detect: () => true,
    discover: () =>
      paths.map((p) => ({
        id: id(p),
        kind: 'artifact',
        path: join(target, p),
        owner: 'fake',
        why: `row ${p}`,
        bytes: 1,
        evidence: {},
        costDescription: 'rebuild' as const,
        ...(p === 'q/h' ? { held: true } : {}),
      })),
    object: () => [
      { by: 'fake', candidate: id('p/r'), level: 'refuse', code: 'in-use', reason: 'in use' },
    ],
    delete: (c) => {
      removed.push(c.id)
      rmSync(c.path!, { recursive: true, force: true })
      return `removed ${c.path}`
    },
    removed,
  }
}

/** Waits until `ok` holds, polling. */
async function until(ok: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await ok()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('timed out')
}

describe('cleaning from the web view: stops, requirements, changes and races', () => {
  /** Makes the plugin's deletes wait for the returned `release`. */
  const gated = (plugin: Plugin): (() => void) => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const remove = plugin.delete!
    plugin.delete = async (c, ctx) => {
      await gate
      return remove(c, ctx)
    }
    return release
  }

  test('an interrupt stops a clean after the row it is deleting; the rest are skipped, and the receipt and the log say failed', async () => {
    const { s, auth, id, survey, clean, receipts, logLines } = await cleanSetUp()
    await survey()
    const ticked = { run: 1, ids: [id('a'), id('b')], allow: {} }
    expect((await clean({ ...ticked, dryRun: true })).status).toBe(200)
    const lines = logLines()
    const release = gated(s.plugin)
    const running = clean({ ...ticked, dryRun: false })
    await until(async () => {
      const st = JSON.parse(
        (await s.call('GET', '/api/clean/progress?run=0&since=0', { headers: auth })).body,
      ) as CleanStatus
      return st.events.some((e) => e.type === 'step')
    })
    s.interrupt.abort()
    release()
    const r = await running
    expect(r.status).toBe(200)
    const view = JSON.parse(r.body) as CleanView
    expect(s.plugin.removed).toHaveLength(1)
    const steps = view.receipt!.view.steps.map((x) => [x.result, x.error])
    expect(steps).toEqual([
      ['ok', null],
      ['skipped', 'the run stopped: interrupted'],
    ])
    const saved = JSON.parse(readFileSync(join(s.receipts, view.receipt!.name), 'utf8')) as {
      status: string
    }
    expect(saved.status).toBe('failed')
    expect(receipts()).toContain(view.receipt!.name)
    expect(logLines()).toBe(lines + 1)
    const logged = JSON.parse(readFileSync(s.logFile, 'utf8').trim().split('\n').at(-1)!) as {
      status: string
    }
    expect(logged.status).toBe('failed')
    // Once stopping, no clean starts.
    const after = await clean({ ...ticked, dryRun: true })
    expect(after.status).toBe(409)
    expect(after.body).toContain('the server is stopping')
  })

  test('what a clean is doing, for the stop message: a dry run, the re-check, then rows; stopped in the re-check, it deletes nothing', async () => {
    let calls = 0
    // Each re-check after the survey waits for its own release.
    const releases: Array<() => void> = []
    const { s, id, survey, clean } = await cleanSetUp((target) => {
      const plugin = many(target)
      const discover = plugin.discover!
      plugin.discover = async (ctx) => {
        if (++calls === 1) return discover(ctx)
        await new Promise<void>((r) => releases.push(r))
        return discover(ctx)
      }
      return plugin
    })
    await survey()
    expect(s.data.cleanRunning()).toBeNull()
    const ticked = { run: 1, ids: [id('a'), id('b')], allow: {} }
    const dry = clean({ ...ticked, dryRun: true })
    await until(() => releases.length === 1)
    expect(s.data.cleanRunning()).toEqual({ dryRun: true, done: 0, total: null })
    releases[0]!()
    expect((await dry).status).toBe(200)
    const real = clean({ ...ticked, dryRun: false })
    await until(() => releases.length === 2)
    expect(s.data.cleanRunning()).toEqual({ dryRun: false, done: 0, total: null })
    s.interrupt.abort()
    releases[1]!()
    const r = await real
    expect(r.status).toBe(200)
    const view = JSON.parse(r.body) as CleanView
    expect(view.receipt!.view.steps.map((x) => x.result)).toEqual(['skipped', 'skipped'])
    expect(s.plugin.removed).toEqual([])
    expect(s.data.cleanRunning()).toBeNull()
  })

  test('serve on Ctrl-C says a clean is running and waits for it to stop before it exits; a third Ctrl-C quits at once', async () => {
    const home = tempDir()
    const target = join(home, 'dev')
    mkdirSync(target, { recursive: true })
    const plugin = many(target)
    const release = gated(plugin)
    const env = { HOME: home, WORKSTATION_CLEANER_ROOT: home, PATH: process.env['PATH'] ?? '' }
    const stop = new AbortController()
    const ctx = captureContext({ cwd: home, env, signal: stop.signal })
    let exited = false
    const quit: number[] = []
    const runner = process.listeners('SIGINT')
    const running = main(['serve', '--no-open', target], ctx, {
      plugins: [plugin],
      shippedDescriptors: tempDir(),
      uid: 1000,
      exit: (code) => quit.push(code),
    }).finally(() => {
      exited = true
    })
    await until(() => ctx.io.out.includes('boot='))
    const [, port, boot] = /127\.0\.0\.1:(\d+)\/\?boot=([0-9a-f]+)/.exec(ctx.io.out)!
    const call = (method: string, path: string, headers: Record<string, string>, body?: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port: Number(port),
            method,
            path,
            headers: { host: `127.0.0.1:${port}`, ...headers },
          },
          (res) => {
            let text = ''
            res.setEncoding('utf8')
            res.on('data', (c: string) => (text += c))
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
          },
        )
        req.on('error', reject)
        if (body !== undefined) req.write(body)
        req.end()
      })
    const token = (
      JSON.parse((await call('POST', '/session', json, JSON.stringify({ boot }))).body) as {
        token: string
      }
    ).token
    const auth = bearer(token)
    expect((await call('POST', '/api/survey', auth)).status).toBe(200)
    const ticked = {
      run: 1,
      ids: [join(target, 'a'), join(target, 'b')].map((p) => `artifact:${p}`),
      allow: {},
    }
    const send = (dryRun: boolean) =>
      call('POST', '/api/clean', { ...auth, ...json }, JSON.stringify({ ...ticked, dryRun }))
    expect((await send(true)).status).toBe(200)
    const cleaning = send(false).catch(() => ({ status: -1, body: '' }))
    await until(async () => {
      const st = JSON.parse((await call('GET', '/api/clean/progress', auth)).body) as CleanStatus
      return st.events.some((e) => e.type === 'step')
    })
    stop.abort()
    await until(() => ctx.io.err.includes('a clean is running'))
    expect(ctx.io.err).toContain(
      'a clean is running (0 of 2 rows); it stops after the current row; press Ctrl-C twice more to quit now',
    )
    // It waits for the row being deleted.
    await new Promise((r) => setTimeout(r, 100))
    expect(exited).toBe(false)
    // The stop above was the first Ctrl-C: the next one says so again, the one after quits.
    // Serve's own SIGINT listener is called, not the test runner's.
    const ctrlC = process.listeners('SIGINT').filter((l) => !runner.includes(l))
    expect(ctrlC).toHaveLength(1)
    ctrlC[0]!('SIGINT')
    expect(ctx.io.err).toContain('press Ctrl-C once more to quit now')
    expect(quit).toEqual([])
    ctrlC[0]!('SIGINT')
    expect(quit).toEqual([130])
    expect(ctx.io.err).toContain("quitting now; the clean's receipt may still say running")
    release()
    expect(await running).toBe(0)
    await cleaning
    expect(plugin.removed).toHaveLength(1)
    const dirs = hostDirs(env)
    const [name] = readdirSync(join(dirs.state, 'receipts'))
    const saved = JSON.parse(readFileSync(join(dirs.state, 'receipts', name!), 'utf8')) as {
      status: string
    }
    expect(saved.status).toBe('failed')
    expect(readFileSync(join(dirs.logs, 'workstation-cleaner.log'), 'utf8')).toContain(
      '"status":"failed"',
    )
  })

  test('Delete takes only rows the last dry run showed would run', async () => {
    const { s, id, survey, clean } = await cleanSetUp()
    await survey()
    // No dry run yet.
    const none = await clean({ run: 1, ids: [id('a')], allow: {}, dryRun: false })
    expect(none.status).toBe(409)
    expect(none.body).toContain('was not in the last dry run of survey 1')
    expect((await clean({ run: 1, ids: [id('a')], allow: {}, dryRun: true })).status).toBe(200)
    // More than it showed.
    const more = await clean({ run: 1, ids: [id('a'), id('b')], allow: {}, dryRun: false })
    expect(more.status).toBe(409)
    // A later dry run replaces it.
    expect((await clean({ run: 1, ids: [id('b')], allow: {}, dryRun: true })).status).toBe(200)
    expect((await clean({ run: 1, ids: [id('a')], allow: {}, dryRun: false })).status).toBe(409)
    expect(s.plugin.removed).toEqual([])
    expect((await clean({ run: 1, ids: [id('b')], allow: {}, dryRun: false })).status).toBe(200)
    expect(s.plugin.removed).toEqual([id('b')])
  })

  test('two real cleans sent at once: one runs, the other is refused', async () => {
    const { s, id, survey, clean } = await cleanSetUp()
    await survey()
    expect((await clean({ run: 1, ids: [id('a'), id('b')], allow: {}, dryRun: true })).status).toBe(
      200,
    )
    const [x, y] = await Promise.all([
      clean({ run: 1, ids: [id('a')], allow: {}, dryRun: false }),
      clean({ run: 1, ids: [id('b')], allow: {}, dryRun: false }),
    ])
    expect([x.status, y.status].sort()).toEqual([200, 409])
    expect(s.plugin.removed).toHaveLength(1)
  })

  test('rows that hold others: the outer alone is blocked; with its inner row, inner goes first; one whose inner row is refused gets no tick', async () => {
    const { s, id, survey, clean } = await cleanSetUp(nested)
    const view = await survey()
    const kinds = tickKinds(view)
    expect(['o', 'o/i', 'p', 'p/r', 'q', 'q/h'].map((p) => [p, kinds.get(id(p))])).toEqual([
      ['o', 'group'],
      ['o/i', 'group'],
      ['p', null],
      ['p/r', null],
      ['q', 'alone'],
      ['q/h', 'alone'],
    ])
    expect(renderPlan(view, {}, true)).toContain(
      'cannot be cleaned: a row it waits on cannot be cleaned',
    )
    const alone = JSON.parse(
      (await clean({ run: 1, ids: [id('o')], allow: {}, dryRun: true })).body,
    ) as CleanView
    expect(alone.run).toEqual([])
    expect(alone.dropped.map((d) => [d.id, d.reason])).toEqual([[id('o'), 'blocked']])
    const ids = [id('o'), id('o/i'), id('q'), id('q/h')]
    const dry = JSON.parse(
      (await clean({ run: 1, ids, allow: {}, dryRun: true })).body,
    ) as CleanView
    expect(dry.run.map((r) => r.id)).toEqual([id('o/i'), id('o'), id('q/h'), id('q')])
    expect((await clean({ run: 1, ids, allow: {}, dryRun: false })).status).toBe(200)
    expect(s.plugin.removed).toEqual([id('o/i'), id('o'), id('q/h'), id('q')])
  })

  test('a row whose evidence moved between the dry run and Delete is left out', async () => {
    const { s, id, survey, clean } = await cleanSetUp()
    await survey()
    const ticked = { run: 1, ids: [id('a'), id('b')], allow: {} }
    const dry = JSON.parse((await clean({ ...ticked, dryRun: true })).body) as CleanView
    expect(dry.run).toHaveLength(2)
    const discover = s.plugin.discover!
    s.plugin.discover = async (ctx) =>
      (await discover(ctx)).map((c) => (c.id === id('a') ? { ...c, evidence: { moved: 1 } } : c))
    const real = JSON.parse((await clean({ ...ticked, dryRun: false })).body) as CleanView
    expect(real.dropped.map((d) => [d.id, d.reason])).toEqual([[id('a'), 'changed']])
    expect(s.plugin.removed).toEqual([id('b')])
  })

  test('the token is the gate: a request with it and no Origin or Sec-Fetch-Site is answered; a preflight is not', async () => {
    const { s, id, survey, clean } = await cleanSetUp()
    await survey()
    expect((await clean({ run: 1, ids: [id('a')], allow: {}, dryRun: true })).status).toBe(200)
    const preflight = await s.call('OPTIONS', '/api/clean', {
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    })
    expect(preflight.status).toBe(403)
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined()
    expect((await s.call('OPTIONS', '/api/clean')).status).toBe(401)
  })

  test('a survey that fails leaves no earlier survey to clean from', async () => {
    const { s, auth, id, survey, clean } = await cleanSetUp()
    await survey()
    const dirs = hostDirs({ HOME: s.home, WORKSTATION_CLEANER_ROOT: s.home })
    mkdirSync(dirs.config, { recursive: true })
    writeFileSync(join(dirs.config, 'config.json'), '{ not json')
    const failed = await s.call('POST', '/api/survey', { headers: auth })
    expect(failed.status).not.toBe(200)
    rmSync(join(dirs.config, 'config.json'))
    const r = await clean({ run: 1, ids: [id('a')], allow: {}, dryRun: true })
    expect(r.status).toBe(409)
    expect(r.body).toContain('survey 1 is not the last to end')
  })

  test('the tick total says how many ticked rows the filters hide', () => {
    expect(tickTotal({ rows: 3, yes: 1, hidden: 2, bytes: 2048, unsized: 0 })).toBe(
      '3 ticked (1 held or protested, each a yes for itself alone; 2 not shown by the filters), 2 KB',
    )
    expect(tickTotal({ rows: 0, yes: 0, hidden: 0, bytes: 0, unsized: 0 })).toBe('Nothing ticked.')
  })

  test('a row whose cost is none has its cost group tick and its pill in the confirmation, and is not lost', () => {
    const groups = renderTickGroups([
      { by: 'cost', label: 'Cost', values: [{ value: 'none', label: 'none' }] },
    ])
    expect(groups).toContain('data-by="cost" data-value="none"')
    const row = { id: 'x', label: '~/dev/x', owner: 'fake', cost: 'none', bytes: 10 }
    const view: CleanView = {
      kind: 'clean',
      clean: 1,
      survey: 1,
      dryRun: true,
      run: [row],
      total: { count: 1, bytes: 10, unsized: 0 },
      byPlugin: [{ plugin: 'fake', count: 1, bytes: 10, unsized: 0 }],
      allowed: [],
      lost: [],
      dropped: [],
      warnings: [],
    }
    const panel = renderConfirm(view)
    expect(panel).toContain('<span class="cost c-none">none</span>')
    expect(panel).not.toContain('Lost for good')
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
    expect(ctx.io.out).toContain('the page cleans only the rows you tick, after you confirm')
    stop.abort()
    expect(await running).toBe(0)
  })
})
