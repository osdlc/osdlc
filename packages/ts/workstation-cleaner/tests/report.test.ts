/** The plan and receipt views, their HTML, and the `report` command. */
import { afterEach, describe, expect, test } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'

import { main } from '../src/cli.ts'
import { plan, type Candidate, type Objection, type Plan, type Receipt } from '../src/index.ts'
import { parseSaved, reportHtml } from '../src/report.ts'
import { idleHoursFrom, planView, receiptView } from '../src/view.ts'
import {
  escapeHtml,
  formatBytes,
  rawJson,
  renderPlan,
  renderReceipt,
  rowData,
} from '../src/web/render.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wc-report-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A path with every character HTML treats specially. */
const NASTY = `/home/me/dev/a<b>&"c'/node_modules`

const candidates: Candidate[] = [
  {
    id: `artifact:${NASTY}`,
    kind: 'artifact',
    path: NASTY,
    owner: 'node',
    why: 'nothing changed in the worktree for 216 hours (threshold 24) <script>alert(1)</script>',
    bytes: 3 * 1024 * 1024,
    costDescription: 'rebuild',
    evidence: { kind: 'node-modules' },
  },
  {
    id: 'artifact:/home/me/dev/app/target',
    kind: 'artifact',
    path: '/home/me/dev/app/target',
    owner: 'cargo',
    why: 'no build for 720 hours (threshold 48)',
    bytes: 6 * 1024 * 1024,
    evidence: { kind: 'cargo-target' },
  },
  {
    id: 'worktree:/home/me/dev/wt-wip',
    kind: 'worktree',
    path: '/home/me/dev/wt-wip',
    owner: 'git',
    why: '1 commit(s) ahead of origin/main',
    evidence: {},
  },
  {
    id: 'worktree:/home/me/dev/wt-busy',
    kind: 'worktree',
    path: '/home/me/dev/wt-busy',
    owner: 'git',
    why: 'clean',
    evidence: {},
  },
  {
    id: 'workspace-storage:/home/me/vscode/abc',
    kind: 'workspace-storage',
    path: '/home/me/vscode/abc',
    owner: 'vscode',
    why: 'VS Code kept state for a folder that is gone, with chat history',
    bytes: 2048,
    held: true,
    costDescription: 'lost',
    evidence: {},
  },
]

const objections: Objection[] = [
  {
    by: 'git',
    candidate: 'worktree:/home/me/dev/wt-wip',
    level: 'protest',
    code: 'abandon-unmerged',
    reason: 'deleting it risks abandon-unmerged',
  },
  {
    by: 'git',
    candidate: 'worktree:/home/me/dev/wt-busy',
    level: 'refuse',
    code: 'live-process',
    reason: 'a process <img src=x onerror=alert(1)> works in it',
  },
  {
    by: 'workstation-cleaner',
    candidate: 'workspace-storage:/home/me/vscode/abc',
    level: 'protest',
    code: 'discard-user-data',
    reason: 'deleting it loses data that cannot be fetched or built again',
  },
]

const thePlan = (): Plan =>
  plan(
    { candidates, objections, warnings: ['ignore /home/me/dev/keep: left out 1 candidate(s)'] },
    { targets: ['/home/me/dev'], now: new Date('2026-11-28T12:00:00Z') },
  )

const tilde = (id: string): string => id.replace('/home/me', '~')

describe('the plan view', () => {
  test("each candidate's default action is the core's: run, held for review or refused", () => {
    const view = planView(thePlan(), { tilde })
    const action = Object.fromEntries(
      view.groups.flatMap((g) => g.candidates).map((c) => [c.id, c.action]),
    )
    expect(action).toEqual({
      [`artifact:${NASTY}`]: 'run',
      'artifact:/home/me/dev/app/target': 'run',
      'worktree:/home/me/dev/wt-wip': 'review',
      'worktree:/home/me/dev/wt-busy': 'refused',
      'workspace-storage:/home/me/vscode/abc': 'review',
    })
    expect(view.wouldDelete.total).toEqual({ count: 2, bytes: 9 * 1024 * 1024, unsized: 0 })
    expect(view.wouldDelete.byCost.map((r) => r.cost).sort()).toEqual(['not said', 'rebuild'])
    expect(view.total.count).toBe(5)
    expect(view.groups.map((g) => g.plugin)).toEqual(['node', 'cargo', 'git', 'vscode'])
    expect(view.targets).toEqual(['~/dev'])
  })

  test('a held one says what would let it run, with ~ for home', () => {
    const view = planView(thePlan(), { tilde })
    const held = view.groups.find((g) => g.plugin === 'vscode')!.candidates[0]!
    expect(held.actionDetail).toBe(
      'runs with --pick workspace-storage:~/vscode/abc --allow discard-user-data',
    )
  })

  test('what a state means names no one row: a step with its folder is left to the row', () => {
    const p = thePlan()
    const explain = {
      title: 'Locked',
      means: 'It is locked.',
      todo: [
        { text: 'Unlock it', flag: 'git -C /home/me/dev/app worktree unlock /home/me/dev/wt-busy' },
        { text: 'Sweep again', flag: 'workstation-cleaner plan' },
      ],
    }
    const view = planView(
      {
        ...p,
        objections: p.objections.map((o) => (o.level === 'refuse' ? { ...o, explain } : o)),
      },
      { tilde },
    )
    expect(view.legend.find((r) => r.title === 'Locked')?.todo).toEqual([explain.todo[1]])
    const row = view.groups.flatMap((g) => g.candidates).find((c) => c.action === 'refused')!
    expect(row.explain?.todo).toHaveLength(2)
  })

  test('idle time is read from the reason when it gives hours', () => {
    expect(idleHoursFrom('no build for 720 hours (threshold 48)')).toBe(720)
    expect(idleHoursFrom('nothing changed in the worktree for 21.5 hours')).toBe(21.5)
    expect(idleHoursFrom('fully merged into origin/main')).toBeNull()
  })
})

describe('the plan HTML', () => {
  const html = renderPlan(planView(thePlan(), { tilde }))

  test('shows what clean would delete, each plugin, cost, size, idle time and protests', () => {
    expect(html).toContain('What a plain <code>clean</code> would delete')
    expect(html).toContain('2 items, 9 MB')
    for (const text of [
      'node',
      'cargo',
      'git',
      'vscode',
      'rebuild',
      'lost',
      '3 MB',
      '6 MB',
      '30 d',
      '9 d',
      'abandon-unmerged',
      'discard-user-data',
      'live-process',
      'held for review',
      'refused',
      'deletes',
      'ignore /home/me/dev/keep: left out 1 candidate(s)',
    ]) {
      expect(html).toContain(text)
    }
  })

  test('escapes every path, reason and objection', () => {
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('a<b>')
    expect(html).toContain('a&lt;b&gt;&amp;&quot;c&#39;/node_modules')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  test('the filters can read every row: plugin, cost and action as attributes', () => {
    expect(html).toContain('data-plugin="node" data-cost="rebuild" data-action="run"')
    expect(html).toContain('data-plugin="git" data-cost="not said" data-action="refused"')
  })

  test('escapeHtml covers the five characters, and bytes read as a person reads them', () => {
    expect(escapeHtml(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&#39;')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(13 * 1024 * 1024)).toBe('13 MB')
  })
})

describe('the receipt view', () => {
  const receipt = (): Receipt => ({
    version: 1,
    plan: '/home/me/plan.json',
    status: 'failed',
    startedAt: '2026-11-28T12:00:00.000Z',
    finishedAt: '2026-11-28T12:00:05.000Z',
    warnings: [],
    dropped: [
      { id: 'worktree:/home/me/dev/gone', reason: 'gone', detail: 'no plugin proposes it now' },
    ],
    steps: [
      {
        id: `artifact:${NASTY}`,
        owner: 'node',
        preparedBy: ['node'],
        result: 'ok',
        delete: `removed ${NASTY}`,
        error: null,
        notified: [{ plugin: 'git', error: null }],
      },
      {
        id: 'artifact:/home/me/dev/app/target',
        owner: 'cargo',
        preparedBy: [],
        result: 'failed',
        delete: null,
        error: 'EACCES: permission denied <x>',
        notified: [],
      },
      {
        id: 'worktree:/home/me/dev/wt-wip',
        owner: 'git',
        preparedBy: [],
        result: 'skipped',
        delete: null,
        error: 'not-allowed: needs --allow abandon-unmerged',
        notified: [],
      },
    ],
  })

  test('with its plan: what was freed, and each step with its size and reason', () => {
    const view = receiptView(receipt(), thePlan(), { tilde })
    expect(view.freed).toEqual({ count: 1, bytes: 3 * 1024 * 1024, unsized: 0 })
    expect([view.failed, view.skipped, view.dropped.length]).toEqual([1, 1, 1])
    const html = renderReceipt(view)
    expect(view.summary.headline).toBe(
      'Partly done: 1 deleted, 3 MB freed · 1 failed · 1 skipped · 1 left out',
    )
    for (const text of [
      'Partly done',
      '1 deleted, 3 MB freed · 1 failed · 1 skipped · 1 left out',
      'EACCES: permission denied &lt;x&gt;',
      'not-allowed: needs --allow abandon-unmerged',
      'Gone before the clean reached it',
      'no plugin proposes it now',
    ]) {
      expect(html).toContain(text)
    }
    expect(html).not.toContain('a<b>')
    expect(html).not.toContain('<x>')
  })

  test('without its plan it says sizes are not known', () => {
    const view = receiptView(receipt())
    expect(view.planFound).toBe(false)
    const html = renderReceipt(view)
    expect(html).toContain('Its plan was not found')
    // Nothing says how much it freed, so the headline does not guess.
    expect(view.summary.headline).toBe('Partly done: 1 deleted · 1 failed · 1 skipped · 1 left out')
  })
})

describe('explanations', () => {
  test('a held lost row explains itself, with the flags that would run it, and the legend lists it', () => {
    const view = planView(thePlan(), { tilde })
    const held = view.groups.find((g) => g.plugin === 'vscode')!.candidates[0]!
    expect(held.explain?.title).toBeTruthy()
    const flags = (held.explain?.todo ?? []).map((t) => t.flag ?? '').join(' ')
    expect(flags).toContain('--pick workspace-storage:~/vscode/abc')
    expect(flags).toContain('--allow discard-user-data')
    const keys = view.legend.map((r) => r.key)
    expect(held.explainKey).toBeDefined()
    expect(keys).toContain(held.explainKey)
    // The legend speaks of the state, not of one row.
    for (const r of view.legend)
      for (const t of r.todo) expect(t.flag ?? '').not.toContain('/home/me')
  })

  test('a held row whose own step already names the pick and allow does not get it twice', () => {
    const plan = thePlan()
    plan.candidates = plan.candidates.map((c) =>
      c.id === 'workspace-storage:/home/me/vscode/abc'
        ? {
            ...c,
            heldBecause: {
              title: 'Chat history',
              means: 'm',
              todo: [
                {
                  text: 'Pick it and allow the loss',
                  flag: '--pick workspace-storage:/home/me/vscode/abc --allow discard-user-data',
                },
              ],
            },
          }
        : c,
    )
    const held = planView(plan, { tilde }).groups.find((g) => g.plugin === 'vscode')!.candidates[0]!
    const picks = (held.explain?.todo ?? []).filter((t) => (t.flag ?? '').includes('--pick'))
    expect(picks).toHaveLength(1)
  })

  test('the plan HTML folds each explanation under its row and ends with what these mean, escaped', () => {
    const plan = thePlan()
    plan.objections = plan.objections.map((o) =>
      o.code === 'live-process'
        ? {
            ...o,
            explain: {
              title: 'Busy <b>',
              means: 'A program & co works in it.',
              todo: [{ text: 'Stop it', flag: 'kill "1"' }],
            },
          }
        : o,
    )
    const html = renderPlan(planView(plan, { tilde }))
    expect(html).toContain('<details class="explain">')
    expect(html).toContain('What these mean')
    expect(html).toContain('Busy &lt;b&gt;')
    expect(html).toContain('A program &amp; co works in it.')
    expect(html).toContain('<code>kill &quot;1&quot;</code>')
    expect(html).not.toContain('Busy <b>')
  })

  test('a failed step and a dropped row show their explanation and keep the exact message', () => {
    const r: Receipt = {
      version: 1,
      plan: '(swept)',
      status: 'failed',
      startedAt: '2026-11-28T12:00:00.000Z',
      finishedAt: '2026-11-28T12:00:05.000Z',
      warnings: [],
      dropped: [
        {
          id: 'artifact:/home/me/x',
          reason: 'not-allowed',
          detail: 'needs --allow lossy',
          explain: {
            title: 'Needs your permission',
            means: 'm',
            todo: [{ text: 'Allow', flag: '--allow lossy' }],
          },
        },
      ],
      steps: [
        {
          id: 'artifact:/home/me/y',
          owner: 'node',
          preparedBy: [],
          result: 'failed',
          delete: null,
          error: 'command failed (exit 1): rm y\nEACCES',
          notified: [],
          explain: { title: 'The delete failed', means: 'It did not finish.', why: 'EACCES' },
        },
      ],
    }
    const view = receiptView(r, undefined, { tilde })
    const html = renderReceipt(view)
    expect(html).toContain('The delete failed')
    expect(html).toContain('Exact message')
    expect(html).toContain('<code>--allow lossy</code>')
    expect(view.legend.map((l) => l.title)).toEqual(['The delete failed', 'Needs your permission'])
  })
})

describe('report', () => {
  const run = async (argv: string[], cwd: string) => {
    const ctx = captureContext({ cwd, env: { HOME: cwd, PATH: process.env['PATH'] ?? '' } })
    const code = await main(argv, ctx, { uid: 1000 })
    return { code, out: ctx.io.out, err: ctx.io.err }
  }

  test('writes a plan as one HTML file: styles inline, no script, nothing fetched', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'plan.json'), JSON.stringify(thePlan()))
    const r = await run(['report', 'plan.json', '-o', 'plan.html'], dir)
    expect(r.code).toBe(0)
    const html = readFileSync(join(dir, 'plan.html'), 'utf8')
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<style>')
    expect(html).toContain('--wc-bg-base')
    expect(html).toContain('prefers-color-scheme: dark')
    // In-page links to the legend (`href="#..."`) fetch nothing.
    expect(html).not.toMatch(/<(script|link|img|iframe)\b|\s(src|href)="(?!#)|@import|url\(/i)
    expect(html).toContain('this file deletes nothing')
  })

  test('a receipt finds the plan it names for sizes, or takes --plan', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'plan.json'), JSON.stringify(thePlan()))
    const receipt = {
      version: 1,
      plan: join(dir, 'plan.json'),
      status: 'complete',
      startedAt: '2026-11-28T12:00:00.000Z',
      finishedAt: '2026-11-28T12:00:01.000Z',
      warnings: [],
      dropped: [],
      steps: [
        {
          id: 'artifact:/home/me/dev/app/target',
          owner: 'cargo',
          preparedBy: [],
          result: 'ok',
          delete: 'removed it',
          error: null,
          notified: [],
        },
      ],
    }
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify(receipt))
    const r = await run(['report', 'receipt.json'], dir)
    expect(r.code).toBe(0)
    expect(r.out).toContain('1 deleted, 6 MB freed')
    expect(parseSaved(JSON.stringify(receipt), 'x').kind).toBe('receipt')
    const without = reportHtml(parseSaved(JSON.stringify(receipt), 'x'))
    expect(without).toContain('Done')
    expect(without).not.toContain('freed')
  })

  test('a file that is not a plan or receipt is refused with exit 2', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'x.json'), '{"hello": 1}')
    expect((await run(['report', 'x.json'], dir)).code).toBe(2)
    expect((await run(['report', 'missing.json'], dir)).code).toBe(2)
    expect((await run(['report'], dir)).code).toBe(2)
  })
})

describe('raw JSON', () => {
  /** A branch whose name would close the `<pre>` and start a script, were it not escaped. */
  const EVIL = '</pre><script>x</script>'
  const evilPlan = (): Plan =>
    plan(
      {
        candidates: [
          ...candidates,
          {
            id: `branch:/home/me/dev/app:${EVIL}`,
            kind: 'branch',
            ref: EVIL,
            at: '/home/me/dev/app',
            owner: 'git',
            why: `fully merged; ${EVIL}`,
            evidence: { branch: EVIL, sha: 'a'.repeat(40) },
          },
        ],
        objections: [
          ...objections,
          {
            by: 'git',
            candidate: `branch:/home/me/dev/app:${EVIL}`,
            level: 'note',
            code: 'odd-name',
            reason: `the branch ${EVIL} has an odd name`,
          },
        ],
        warnings: [],
      },
      { targets: ['/home/me/dev'], now: new Date('2026-11-28T12:00:00Z') },
    )
  const pres = (html: string): string[] =>
    [...html.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].map((m) => m[1]!)
  const unescape = (text: string): string =>
    text
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')

  test('a plan report has a raw fold on each row: the candidate as read, with the objections to it', () => {
    const p = evilPlan()
    const html = reportHtml(parseSaved(JSON.stringify(p), 'plan.json'), { raw: true })
    const folds = [
      ...html.matchAll(
        /<details class="raw"><summary>raw<\/summary><pre>([\s\S]*?)<\/pre><\/details>/g,
      ),
    ]
    expect(folds).toHaveLength(p.candidates.length)
    const shown = folds.map((m) => JSON.parse(unescape(m[1]!)) as { candidate: { id: string } })
    for (const c of p.candidates) {
      const fold = shown.find((x) => x.candidate.id === c.id)
      expect(fold, c.id).toEqual({
        candidate: c,
        objections: p.objections.filter((o) => o.candidate === c.id),
      })
    }
    // The wip worktree's fold holds its protest.
    expect(html).toContain('&quot;code&quot;: &quot;abandon-unmerged&quot;')
  })

  test("the whole file's data comes last, re-formatted", () => {
    const p = evilPlan()
    const html = reportHtml(parseSaved(JSON.stringify(p), 'plan.json'), { raw: true })
    const doc =
      /<details class="card raw raw-doc"><summary>[^<]*<\/summary><pre>([\s\S]*?)<\/pre><\/details>/.exec(
        html,
      )
    expect(doc).not.toBeNull()
    expect(unescape(doc![1]!)).toBe(JSON.stringify(p, null, 2))
    // Last on the page.
    expect(html.endsWith(`${doc![0]}\n</div>\n</body>\n</html>\n`)).toBe(true)
  })

  test('a receipt shows its file as read, even a field this version does not know', () => {
    const receipt = {
      version: 1,
      plan: '/home/me/plan.json',
      status: 'complete',
      startedAt: '2026-11-28T12:00:00.000Z',
      finishedAt: '2026-11-28T12:00:01.000Z',
      warnings: [],
      dropped: [],
      steps: [
        {
          id: 'artifact:/home/me/dev/app/target',
          owner: 'cargo',
          preparedBy: [],
          result: 'ok',
          delete: 'removed it',
          error: null,
          notified: [],
        },
      ],
      later: { added: 'by a newer version' },
    }
    const html = reportHtml(parseSaved(JSON.stringify(receipt), 'receipt.json'), { raw: true })
    expect(html).toContain('&quot;later&quot;: {')
    // Each step's row folds its step.
    expect(pres(html).map(unescape)).toContain(rawJson(receipt.steps[0]))
  })

  test(`a branch named ${EVIL} is escaped in every fold, and no script gets in`, () => {
    const html = reportHtml(parseSaved(JSON.stringify(evilPlan()), 'plan.json'), { raw: true })
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toContain(EVIL)
    expect(html).toContain('&lt;/pre&gt;&lt;script&gt;x&lt;/script&gt;')
    // Every <pre> closes where it should: as many closes as opens.
    expect(html.split('<pre>').length).toBe(html.split('</pre>').length)
    // The fold of that branch reads back as the candidate.
    const evil = pres(html).find((t) => t.includes('odd-name'))
    expect(evil).toBeDefined()
    expect(JSON.parse(unescape(evil!)).candidate.ref).toBe(EVIL)
  })

  test('rowData finds a candidate with its objections, or a step; nothing for an unknown id', () => {
    const p = thePlan()
    expect(rowData(p, 'worktree:/home/me/dev/wt-busy')).toEqual({
      candidate: p.candidates.find((c) => c.id === 'worktree:/home/me/dev/wt-busy'),
      objections: [p.objections.find((o) => o.code === 'live-process')],
    })
    expect(rowData(p, 'nope')).toBeUndefined()
    expect(rowData({ steps: [{ id: 'a', x: 1 }] }, 'a')).toEqual({ id: 'a', x: 1 })
    expect(rowData(null, 'a')).toBeUndefined()
  })

  test('the web view gets empty folds for its script to fill; no raw at all without options', () => {
    const view = planView(thePlan(), { tilde })
    const lazy = renderPlan(view, {})
    expect(
      lazy.match(
        /<details class="raw" data-raw-id="[^"]+"><summary>raw<\/summary><pre><\/pre><\/details>/g,
      ),
    ).toHaveLength(thePlan().candidates.length)
    expect(lazy).toContain(`data-raw-id="${escapeHtml(`artifact:${NASTY}`)}"`)
    expect(renderPlan(view)).not.toContain('class="raw')
  })

  test('report has no raw JSON unless asked with --raw', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'plan.json'), JSON.stringify(evilPlan()))
    const plain = captureContext({ cwd: dir, env: { HOME: dir, PATH: process.env['PATH'] ?? '' } })
    expect(await main(['report', 'plan.json'], plain, { uid: 1000 })).toBe(0)
    expect(plain.io.out).toContain('<!doctype html>')
    expect(plain.io.out).not.toContain('<details class="raw')
    expect(plain.io.out).not.toContain('<details class="card raw')
    expect(reportHtml(parseSaved(JSON.stringify(evilPlan()), 'plan.json'))).not.toContain(
      '<details class="raw',
    )
    const full = captureContext({ cwd: dir, env: { HOME: dir, PATH: process.env['PATH'] ?? '' } })
    expect(await main(['report', 'plan.json', '--raw'], full, { uid: 1000 })).toBe(0)
    expect(full.io.out).toContain(
      `<details class="card raw raw-doc"><summary>Raw JSON: the file's data, re-formatted</summary>`,
    )
    expect(full.io.out.match(/<details class="raw">/g)).toHaveLength(evilPlan().candidates.length)
  })
})

describe('what a plain clean would delete', () => {
  const MB = 1024 * 1024
  const row = (
    owner: string,
    name: string,
    bytes: number,
    cost?: 'rebuild' | 're-download' | 'none',
  ): Candidate => ({
    id: `artifact:/home/me/dev/${name}`,
    kind: 'artifact',
    path: `/home/me/dev/${name}`,
    owner,
    why: 'idle',
    bytes,
    evidence: {},
    ...(cost === undefined ? {} : { costDescription: cost }),
  })
  const mixed = (): Plan =>
    plan(
      {
        candidates: [
          row('node', 'a/node_modules', 2 * MB, 're-download'),
          row('node', 'b/.next', 1 * MB, 'rebuild'),
          row('node', 'c/node_modules', 3 * MB, 're-download'),
          row('cargo', 'd/target', 6 * MB, 'rebuild'),
          row('docker', 'e', 4 * MB),
        ],
        objections: [],
        warnings: [],
      },
      { targets: ['/home/me/dev'], now: new Date('2026-11-28T12:00:00Z') },
    )

  test('one table: each plugin with the costs of its rows, then the totals by cost', () => {
    const view = planView(mixed(), { tilde })
    const node = view.wouldDelete.byPlugin.find((r) => r.plugin === 'node')!
    expect(node).toMatchObject({ count: 3, bytes: 6 * MB })
    expect(node.costs).toEqual([
      { cost: 're-download', count: 2, bytes: 5 * MB, unsized: 0 },
      { cost: 'rebuild', count: 1, bytes: 1 * MB, unsized: 0 },
    ])
    // The plugins' costs add up to the totals by cost.
    const summed = new Map<string, number>()
    for (const p of view.wouldDelete.byPlugin)
      for (const c of p.costs) summed.set(c.cost, (summed.get(c.cost) ?? 0) + c.count)
    expect(Object.fromEntries(summed)).toEqual(
      Object.fromEntries(view.wouldDelete.byCost.map((c) => [c.cost, c.count])),
    )
    expect(view.wouldDelete.byCost).toEqual([
      { cost: 're-download', count: 2, bytes: 5 * MB, unsized: 0 },
      { cost: 'rebuild', count: 2, bytes: 7 * MB, unsized: 0 },
      { cost: 'not said', count: 1, bytes: 4 * MB, unsized: 0 },
    ])

    const html = renderPlan(view)
    expect(html.match(/<table class="mini summary">/g)).toHaveLength(1)
    expect(html).toContain(
      '<th>Plugin</th><th class="num">Items</th><th class="num">Size</th><th>Cost of deleting</th>',
    )
    const rowOf = (plugin: string): string =>
      new RegExp(`<tr><td>${plugin}</td>.*?</tr>`).exec(html)?.[0] ?? ''
    // Two labels: each with its count and size, on the plugin's own row.
    expect(rowOf('node')).toContain(
      '<span class="cost c-re-download">re-download</span> 2 · 5 MB</span>, <span class="nowrap"><span class="cost c-rebuild">rebuild</span> 1 · 1 MB',
    )
    expect(rowOf('node')).toContain('<td class="num">3</td><td class="num">6 MB</td>')
    // One label: the pill alone; none: "not said".
    expect(rowOf('cargo')).toContain('<td><span class="cost c-rebuild">rebuild</span></td>')
    expect(rowOf('docker')).toContain('<td><span class="muted">not said</span></td>')
    expect(html).toContain(
      '<p class="muted by-cost">By cost: re-download 2 items, 5 MB · rebuild 2 items, 7 MB · not said 1 item, 4 MB</p>',
    )
  })

  test('none has a pill of its own, apart from not said, in the table and the By cost line', () => {
    const p = plan(
      {
        candidates: [
          row('vscode', 'a', 1 * MB, 'none'),
          row('vscode', 'b', 2 * MB, 'none'),
          row('docker', 'c', 4 * MB),
        ],
        objections: [],
        warnings: [],
      },
      { targets: ['/home/me/dev'], now: new Date('2026-11-28T12:00:00Z') },
    )
    const html = renderPlan(planView(p, { tilde }))
    expect(html).toContain('<td><span class="cost c-none">none</span></td>')
    expect(html).toContain(
      '<p class="muted by-cost">By cost: none 2 items, 3 MB · not said 1 item, 4 MB</p>',
    )
    const css = readFileSync(new URL('../src/web/styles.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.c-none \{[^}]*color: var\(--wc-text-secondary\)/)
  })
})
