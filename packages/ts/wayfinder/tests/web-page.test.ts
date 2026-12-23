// @vitest-environment jsdom
/**
 * What the page does when its rows, runners or groups change under it: which
 * row the keyboard is on, which runner is selected, what the runner order
 * keeps, and what each control then says.
 */
import { mountPage } from './dom.ts'

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { RunnerReport, Task } from '@osdlc/system-model/detect'

import { load, setTokenForTest } from '../src/web/api.ts'
import { saveRunnerOrder, wireInput } from '../src/web/input.ts'
import { $, state, type CatalogDocument } from '../src/web/state.ts'
import { render, runnerOrder, setFocusedRow } from '../src/web/view.ts'

function task(runner: string, name: string, over: Partial<Task> = {}): Task {
  return {
    id: `${runner}:${name}`,
    runner,
    path: [runner, name],
    argv: [runner, name],
    cwd: '.',
    display: `${runner} ${name}`,
    parameters: [],
    source: 'justfile',
    origin: 'declared',
    tags: [],
    persistent: { value: false, declared: false },
    executes: 'local',
    ...over,
  }
}

function report(runner: string, tasks: Task[], over: Partial<RunnerReport> = {}): RunnerReport {
  return {
    runner,
    status: 'ok',
    chain: [{ label: 'target', hint: 'The target name.' }],
    tasks,
    skippedForExec: false,
    diagnostics: [],
    ...over,
  }
}

function doc(reports: RunnerReport[], over: Partial<CatalogDocument> = {}): CatalogDocument {
  return {
    schemaVersion: 1,
    kind: 'catalog',
    root: '/tmp/repo',
    generatedAt: new Date(0).toISOString(),
    discovery: 'walk',
    allowExec: false,
    source: 'fresh',
    reports,
    skills: [],
    cache: [],
    unknowns: [],
    trustedTools: [],
    ...over,
  }
}

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Press `key` on `el`, and return the event, to see whether it was used. */
function press(el: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  el.dispatchEvent(event)
  return event
}

const q = (): HTMLInputElement => $('q') as HTMLInputElement
const rows = (): HTMLElement[] => [...$('out').querySelectorAll<HTMLElement>('tbody tr')]
const row = (id: string): HTMLElement => rows().find((r) => r.dataset['id'] === id)!
const tab = (runner: string): HTMLElement =>
  $('tabs').querySelector<HTMLElement>(`button[data-runner="${runner}"]`)!
const activeRow = (): string | undefined => document.activeElement?.closest('tr')?.dataset['id']
/** Each group on screen with whether it is folded. */
const groups = (): Record<string, boolean> =>
  Object.fromEntries(
    [...$('out').querySelectorAll<HTMLElement>('.node')].map((n) => [
      n.dataset['key'],
      n.dataset['collapsed'] === 'true',
    ]),
  )

/** What each call answers, and the calls made. */
let answer: (url: string, body: Record<string, unknown>) => unknown
let calls: { url: string; body: Record<string, unknown> }[] = []

/** Answers as a server whose config files set `order` in `source`; other calls get `rest`. */
function configured(
  order: string[],
  source = 'user',
  rest: typeof answer = () => doc([]),
): typeof answer {
  return (url, body) => {
    if (url.endsWith('/config/list'))
      return { settings: [{ key: 'runners.order', value: order, source }], locations: [] }
    if (url.endsWith('/trust')) return { roots: [{ trusted: false, by: null }] }
    return rest(url, body)
  }
}

/** Load `next` as a read of the repository answers it. */
async function read(next: CatalogDocument): Promise<void> {
  answer = () => next
  await load({ join: true })
}

const nativeFetch = globalThis.fetch
const nativeCss = globalThis.CSS
const nativeFocus = HTMLElement.prototype.focus

beforeAll(() => {
  mountPage()
  // jsdom has no CSS.escape, scrollIntoView or modal dialogs.
  globalThis.CSS ??= { escape: (s: string) => s } as typeof CSS
  Element.prototype.scrollIntoView = () => {}
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  // A browser refuses focus in an undisplayed subtree. jsdom has no styles.
  HTMLElement.prototype.focus = function (this: HTMLElement, ...args) {
    if (this.closest('.node[data-collapsed="true"] > .kids') === null) nativeFocus.apply(this, args)
  }
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    value: { writeText: () => Promise.resolve() },
    configurable: true,
  })
  setTokenForTest('t')
  wireInput()
})

afterAll(() => {
  globalThis.fetch = nativeFetch
  globalThis.CSS = nativeCss
  HTMLElement.prototype.focus = nativeFocus
})

beforeEach(() => {
  calls = []
  answer = () => doc([])
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    calls.push({ url, body })
    const result = await answer(url, body)
    return result instanceof Response ? result : Response.json(result)
  }) as unknown as typeof fetch
  document.getElementById('runbar')?.remove()
  for (const dialog of document.querySelectorAll('dialog')) dialog.removeAttribute('open')
  Object.assign(state, {
    catalog: null,
    query: '',
    runner: 'all',
    collapsed: new Set(),
    focusedId: null,
    enabled: null,
    knownRunners: new Set(),
    fingerprint: '',
    runnerOrder: [],
    runnerOrderSource: 'default',
    unknowns: [],
    cache: [],
    trustable: false,
    tools: [],
  })
  q().value = ''
  $('status').textContent = ''
  document.documentElement.focus()
})

describe('an unchanged read', () => {
  const wide = (): void => {
    // Wide enough for the Runs column, which holds a task's detail.
    $('out').style.padding = '0px'
    Object.defineProperty($('out'), 'clientWidth', { value: 1400, configurable: true })
  }

  test('a change to anything a row shows or does is drawn', async () => {
    wide()
    const build = (over: Partial<Task>): CatalogDocument =>
      doc([report('npm', [task('npm', 'build', over)])])
    await read(build({ detail: 'tsc -p old' }))
    expect($('out').textContent).toContain('tsc -p old')
    await read(build({ detail: 'tsc -p new' }))
    expect($('out').textContent).toContain('tsc -p new')
    await read(build({ detail: 'tsc -p new', persistent: { value: true, declared: true } }))
    expect($('out').querySelector('.ind-svc')).not.toBeNull()
    // The directory changes only what Copy hands over.
    await read(build({ detail: 'tsc -p new', cwd: 'pkg' }))
    expect($('out').querySelector<HTMLElement>('.copy')!.dataset['run']).toContain('cd pkg')
  })

  test('a new warning from a runner is drawn', async () => {
    const tasks = [task('just', 'a')]
    await read(doc([report('just', tasks)]))
    await read(
      doc([report('just', tasks, { diagnostics: [{ severity: 'warning', message: 'line 9' }] })]),
    )
    expect($('out').querySelector('.banner')?.textContent).toContain('line 9')
  })

  test('leaves the rows alone, and the count at what the search matched', async () => {
    const many = doc([
      report(
        'just',
        Array.from({ length: 450 }, (_, i) => task('just', `t${i}`)),
      ),
    ])
    await read(many)
    state.query = 't'
    render()
    const first = rows()[0]
    const count = (): string => $('status').querySelector('span')!.textContent!
    // Only the first 400 hits are drawn; all of them are counted.
    expect(count()).toBe('450 of 450 tasks, all runners')
    await read(many)
    expect(rows()[0] === first).toBe(true)
    expect(count()).toBe('450 of 450 tasks, all runners')
  })
})

describe('the first load failing', () => {
  test('leaves no spinner beside the rows that did arrive', async () => {
    const line = (o: object): string => JSON.stringify(o) + '\n'
    const progress = { schemaVersion: 1, kind: 'catalog-progress', total: 2 }
    answer = () =>
      new Response(
        line({ ...progress, pending: ['just', 'make'] }) +
          line({
            ...progress,
            pending: ['make'],
            report: report('just', [task('just', 'a')]),
            unknowns: [],
          }) +
          line({ kind: 'error', message: 'boom' }),
        { headers: { 'content-type': 'application/x-ndjson' } },
      )
    await load({ cached: true })
    expect($('out').textContent).toContain('just a')
    expect($('out').querySelector('.loading-row')).toBeNull()
    expect($('tabs').querySelector('.tab-loading')).toBeNull()
    expect($('status').textContent).toBe('refresh failed: boom')
  })

  test('does not keep saying Loading', async () => {
    // Answered once the page has said it.
    let answered: () => void = () => {}
    const saidLoading = new Promise<void>((done) => (answered = done))
    answer = async () => {
      await saidLoading
      return Response.json({ message: 'boom' }, { status: 500 })
    }
    const loaded = load({ cached: true })
    await vi.waitFor(() => expect($('out').textContent).toBe('Loading…'))
    answered()
    await loaded
    expect($('out').textContent).toBe('Nothing could be loaded. Refresh tries again.')
    expect($('status').textContent).toBe('refresh failed: boom')
  })
})

describe('the selected runner', () => {
  test('falls back to all when the catalog no longer reports it', async () => {
    const make = report('make', [task('make', 'b')])
    await read(doc([report('just', [task('just', 'a')]), make]))
    tab('just').click()
    expect(state.runner).toBe('just')
    await read(doc([make]))
    expect(state.runner).toBe('all')
    expect(tab('all').getAttribute('aria-pressed')).toBe('true')
    expect(rows()).toHaveLength(1)
  })

  test('its tab keeps focus when a poll rebuilds the tabs', async () => {
    const make = report('make', [task('make', 'b')])
    await read(doc([report('just', [task('just', 'a')]), make]))
    tab('make').focus()
    tab('make').click()
    await read(doc([report('just', [task('just', 'new')]), make]))
    expect(document.activeElement === tab('make')).toBe(true)
  })

  test('an arrow from the tab of an empty runner focuses the tab it selects', async () => {
    const at = (runner: string, names: string[]): RunnerReport =>
      report(
        runner,
        names.map((n) => task(runner, n)),
      )
    await read(doc([at('a1', ['x']), at('b1', ['x']), at('c1', ['x']), at('d1', ['x'])]))
    tab('b1').click()
    // Selected, b1 keeps its tab with no tasks. Left, it folds away.
    await read(doc([at('a1', ['x']), at('b1', []), at('c1', ['x']), at('d1', ['x'])]))
    tab('b1').focus()
    press(tab('b1'), 'ArrowRight')
    expect(state.runner).toBe('c1')
    expect((document.activeElement as HTMLElement).dataset['runner']).toBe('c1')
  })
})

describe('the runner picker', () => {
  const button = (): HTMLElement => document.getElementById('pickbtn')!
  const box = (runner: string): HTMLInputElement =>
    document.querySelector<HTMLInputElement>(`input[data-toggle-runner="${runner}"]`)!

  test('counts the runners off among the ones it lists', async () => {
    const one = (runner: string): RunnerReport => report(runner, [task(runner, 'x')])
    await read(doc([one('just'), one('make'), one('npm')]))
    await read(doc([one('make'), one('npm')]))
    expect(button().textContent).toBe('Runners')
    box('npm').click()
    expect(button().textContent).toBe('Runners 1 off')
  })

  test('a sort shows as active, and a second press reverses it, with several groups', async () => {
    answer = configured([])
    const one = (runner: string): RunnerReport => report(runner, [task(runner, 'x')])
    state.catalog = doc(['make', 'just', 'package-manager', 'hook-manager'].map(one))
    render()
    const byName = (): HTMLElement =>
      document.querySelector<HTMLElement>('[data-sort-runners="name"]')!
    byName().click()
    expect(runnerOrder()).toEqual(['just', 'make', 'package-manager', 'hook-manager'])
    expect(byName().getAttribute('aria-pressed')).toBe('true')
    byName().click()
    expect(runnerOrder()).toEqual(['make', 'just', 'package-manager', 'hook-manager'])
    expect(byName().getAttribute('aria-pressed')).toBe('true')
    await tick()
  })

  test('says it is closed after a click elsewhere', () => {
    state.catalog = doc([report('just', [task('just', 'a')])])
    render()
    button().click()
    expect(button().getAttribute('aria-expanded')).toBe('true')
    document.body.click()
    expect(document.getElementById('pickmenu')!.hidden).toBe(true)
    expect(button().getAttribute('aria-expanded')).toBe('false')
  })
})

describe('saving the runner order', () => {
  /** The order the last `config set` wrote. */
  const written = (): unknown =>
    JSON.parse(String(calls.filter((c) => c.url.endsWith('/config/set')).at(-1)?.body['value']))

  test('keeps the runners the page does not show, each after the one it followed', async () => {
    state.catalog = doc(['just', 'make', 'npm'].map((r) => report(r, [task(r, 'x')])))
    answer = configured(['moon', 'just', 'cargo', 'uv', 'make', 'npm'])
    await saveRunnerOrder(['npm', 'just', 'make'])
    expect(written()).toEqual(['moon', 'npm', 'just', 'cargo', 'uv', 'make'])
    expect(runnerOrder()).toEqual(['npm', 'just', 'make'])
  })

  test('a sort in the picker keeps them too', async () => {
    state.catalog = doc(['make', 'just'].map((r) => report(r, [task(r, 'x')])))
    state.runnerOrder = ['make', 'moon', 'just']
    answer = configured(state.runnerOrder)
    render()
    document.querySelector<HTMLElement>('[data-sort-runners="name"]')!.click()
    await vi.waitFor(() => expect(written()).toEqual(['just', 'make', 'moon']))
  })

  test('starts from the files as they are now, and writes the one that sets it', async () => {
    state.catalog = doc(['just', 'make'].map((r) => report(r, [task(r, 'x')])))
    // The project file gained an order since the page read the settings.
    answer = configured(['cargo', 'just', 'make'], 'project')
    await saveRunnerOrder(['make', 'just'])
    expect(written()).toEqual(['cargo', 'make', 'just'])
    expect(calls.at(-1)!.body).toMatchObject({ project: true })
  })

  test('a settings read that began before a save does not undo it on the page', async () => {
    await read(doc([report('just', [task('just', 'x')]), report('make', [task('make', 'x')])]))
    const tabs = () =>
      [...$('tabs').querySelectorAll<HTMLElement>('button[data-runner]')].map(
        (b) => b.dataset['runner'],
      )
    // The read Settings starts is answered only after the save has ended.
    let release = (): void => {}
    const gate = new Promise<void>((done) => (release = done))
    let reads = 0
    answer = configured(['just', 'make'], 'user', () => ({ providers: [] }))
    const now = answer
    answer = (url, body) => {
      if (url.endsWith('/config/list') && reads++ === 0) return gate.then(() => now(url, body))
      return now(url, body)
    }
    $('settingsbtn').click()
    await saveRunnerOrder(['make', 'just'])
    release()
    await vi.waitFor(() => expect($('settings-body').textContent).not.toContain('Reading'))
    expect(state.runnerOrder).toEqual(['make', 'just'])
    expect(tabs()).toEqual(['all', 'make', 'just'])
    $('settings').removeAttribute('open')
  })

  test('of two quick reorders, only the last is written', async () => {
    await read(doc([report('just', [task('just', 'x')]), report('make', [task('make', 'x')])]))
    answer = configured([])
    calls = []
    await Promise.all([saveRunnerOrder(['make', 'just']), saveRunnerOrder(['just', 'make'])])
    const sets = calls.filter((c) => c.url.endsWith('/config/set')).map((c) => c.body['value'])
    expect(sets).toEqual(['["just","make"]'])
  })

  test('Settings opened takes the order the files hold now', async () => {
    state.catalog = doc(['just', 'make'].map((r) => report(r, [task(r, 'x')])))
    render()
    answer = configured(['make', 'just'], 'project', () => ({ providers: [] }))
    $('settingsbtn').click()
    await vi.waitFor(() => expect(runnerOrder()).toEqual(['make', 'just']))
    expect(state.runnerOrderSource).toBe('project')
    expect(
      [...$('tabs').querySelectorAll<HTMLElement>('button[data-runner]')].map(
        (b) => b.dataset['runner'],
      ),
    ).toEqual(['all', 'make', 'just'])
  })

  test('a poll during a drag draws nothing until the drag ends', async () => {
    const at = (...names: string[]): CatalogDocument =>
      doc(
        ['just', 'make'].map((r) =>
          report(
            r,
            names.map((n) => task(r, n)),
          ),
        ),
      )
    await read(at('a'))
    const source = tab('just')
    const drag = (type: string): void => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, { dataTransfer: { setData() {}, setDragImage() {} }, clientX: 0 })
      source.dispatchEvent(event)
    }
    drag('dragstart')
    await read(at('a', 'b'))
    expect(source.isConnected).toBe(true)
    expect(rows()).toHaveLength(2)
    drag('dragend')
    expect(rows()).toHaveLength(4)
    expect(document.querySelector('[data-drag-ghost]')).toBeNull()
  })
})

describe('the keyboard in the list', () => {
  test('arrows pass over the rows of a collapsed group', async () => {
    const two = (runner: string): RunnerReport =>
      report(runner, [task(runner, 'a'), task(runner, 'b')])
    await read(doc([two('just'), two('make'), two('zed')]))
    $('out').querySelectorAll<HTMLElement>('.head')[1]!.click()
    setFocusedRow('just:a')
    row('just:a').focus()
    const seen = [1, 2, 3, 4].map(() => {
      press(document.activeElement!, 'ArrowDown')
      return activeRow()
    })
    expect(seen).toEqual(['just:b', 'zed:a', 'zed:b', 'zed:b'])
  })

  test('collapsing the first group moves the tab stop to a row on screen', async () => {
    const one = (runner: string): RunnerReport => report(runner, [task(runner, 'x')])
    await read(doc([one('just'), one('make')]))
    const stops = (): (string | undefined)[] =>
      rows()
        .filter((r) => r.tabIndex === 0)
        .map((r) => r.dataset['id'])
    expect(stops()).toEqual(['just:x'])
    $('out').querySelector<HTMLElement>('.head')!.click()
    expect(stops()).toEqual(['make:x'])
  })

  test('a poll keeps focus on the row whose button was clicked', async () => {
    const some = (...names: string[]): CatalogDocument =>
      doc([
        report(
          'just',
          names.map((n) => task('just', n)),
        ),
      ])
    await read(some('a', 'b', 'c'))
    const copy = row('just:c').querySelector<HTMLElement>('.copy')!
    copy.focus()
    copy.click()
    await tick()
    await read(some('a', 'b', 'c', 'd'))
    expect(activeRow()).toBe('just:c')
    // On the same button: Enter on Run must not turn into Enter on the row.
    expect((document.activeElement as HTMLElement).className).toBe('copy')
    // With the row gone the first one takes focus, and not its button.
    await read(some('a', 'b'))
    expect(document.activeElement === row('just:a')).toBe(true)
  })

  test('two tasks that share an id each run what their own row shows', async () => {
    answer = (url) => (url === '/run' ? new Response('taken', { status: 409 }) : doc([]))
    const twin = (word: string): Task =>
      task('just', 'x', { argv: ['just', word], display: `just ${word}` })
    state.catalog = doc([report('just', [twin('one'), twin('two')])])
    render()
    rows()[1]!.querySelector<HTMLElement>('.runbtn')!.click()
    await tick()
    expect(calls[0]!.body['seen']).toEqual({ argv: ['just', 'two'], cwd: '.' })
    rows()[1]!.focus()
    press(rows()[1]!, 'Enter', { shiftKey: true })
    await tick()
    expect(calls[1]!.body['seen']).toEqual({ argv: ['just', 'two'], cwd: '.' })
  })

  test('the key that opened the argument bar, still held, runs nothing', async () => {
    await read(doc([report('just', [task('just', 'deploy', { parametersUnknown: 'not-read' })])]))
    calls = []
    row('just:deploy').focus()
    press(row('just:deploy'), 'Enter', { shiftKey: true })
    const field = document.querySelector<HTMLInputElement>('.runbar-args')!
    press(field, 'Enter', { shiftKey: true, repeat: true })
    await tick()
    expect(document.querySelector('.runbar-args') === field).toBe(true)
    expect(calls.filter((c) => c.url === '/run')).toEqual([])
    press(field, 'Escape')
  })

  test('the argument bar shows a direction control in a parameter name replaced', async () => {
    const parameters = [{ name: 'a\u202eb', required: true, variadic: false }]
    await read(doc([report('just', [task('just', 'deploy', { parameters })])]))
    row('just:deploy').focus()
    press(row('just:deploy'), 'Enter', { shiftKey: true })
    expect(document.querySelector('.runbar-shape')!.textContent).not.toContain('\u202e')
    press(document.querySelector('.runbar-args')!, 'Escape')
  })

  test('the argument bar gives focus back to where it was opened from', async () => {
    const needsArgs = { parameters: [{ name: 'env' }] as never }
    await read(doc([report('just', [task('just', 'a'), task('just', 'b', needsArgs)])]))
    const field = (): HTMLElement => document.querySelector<HTMLElement>('.runbar-args')!
    setFocusedRow('just:b')
    row('just:b').focus()
    press(row('just:b'), 'Enter', { shiftKey: true })
    press(field(), 'Escape')
    expect(document.activeElement === row('just:b')).toBe(true)

    state.query = 'b'
    render()
    q().focus()
    press(q(), 'Enter', { shiftKey: true })
    press(field(), 'Escape')
    expect(document.activeElement === q()).toBe(true)
  })
})

describe('the trust controls', () => {
  const withheld = (...names: string[]): CatalogDocument =>
    doc(
      [
        report('mise', [], { skippedForExec: true }),
        report(
          'just',
          names.map((n) => task('just', n)),
        ),
      ],
      {
        unknowns: [{ kind: 'withheld', runner: 'mise', reason: 'untrusted', label: 'not trusted' }],
      },
    )
  const button = (): HTMLElement => document.querySelector<HTMLElement>('#trustbar button')!

  test('the bar keeps focus on its button through a poll', async () => {
    await read(withheld('a'))
    button().focus()
    await read(withheld('a'))
    expect(document.activeElement === button()).toBe(true)
    await read(withheld('a', 'b'))
    expect(document.activeElement === button()).toBe(true)
    // Changed itself, the bar is painted again.
    const more = withheld('a')
    more.reports.push(report('moon', [], { skippedForExec: true }))
    await read(more)
    expect($('trustbar').textContent).toContain('moon')
    expect(document.activeElement === button()).toBe(true)
  })

  test("a failed grant from a runner's info is shown in that dialog", async () => {
    await read(withheld('a'))
    document.querySelector<HTMLElement>('[data-info-runner="mise"]')!.click()
    answer = () => Response.json({ message: 'cannot write the store' }, { status: 500 })
    const failed = (): string[] =>
      [...$('help-body').querySelectorAll('[role="alert"]')].map((n) => n.textContent)
    const trust = $('help-body').querySelector<HTMLElement>('[data-trust-repo]')!
    trust.click()
    await vi.waitFor(() => expect(failed()).toEqual(['trust failed: cannot write the store']))
    trust.click()
    await tick()
    expect(failed()).toEqual(['trust failed: cannot write the store'])
  })
})

describe('the chip for empty runners', () => {
  test('keeps focus through a poll that changes the rows', async () => {
    const at = (...names: string[]): CatalogDocument =>
      doc([
        report('make', []),
        report(
          'just',
          names.map((n) => task('just', n)),
        ),
      ])
    await read(at('a'))
    $('tabs').querySelector<HTMLElement>('[data-open-picker]')!.focus()
    await read(at('a', 'b'))
    expect((document.activeElement as HTMLElement).textContent).toBe('1 empty runner')
  })
})

describe('the keyboard in the search box', () => {
  const runs = (): unknown[] => calls.filter((c) => c.url === '/run').map((c) => c.body['id'])

  beforeEach(() => {
    answer = (url) => (url === '/run' ? new Response('taken', { status: 409 }) : doc([]))
    state.catalog = doc([report('just', [task('just', 'build'), task('just', 'deploy')])])
    render()
    q().focus()
  })

  test('Shift+Enter with nothing typed runs nothing', async () => {
    press(q(), 'Enter', { shiftKey: true })
    await tick()
    expect(runs()).toEqual([])
  })

  test('a second Shift+Enter before the answer asks for no second run', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((done) => (release = done))
    answer = async (url) => {
      if (url !== '/run') return doc([])
      await gate
      return new Response('taken', { status: 409 })
    }
    state.query = 'deploy'
    render()
    press(q(), 'Enter', { shiftKey: true })
    press(q(), 'Enter', { shiftKey: true })
    // A render during the request draws a new, enabled button.
    render()
    rows()[0]!.querySelector<HTMLElement>('.runbtn')!.click()
    release()
    await tick()
    expect(runs()).toEqual(['just:deploy'])
    // The button that asked is gone, so the answer goes to the status line.
    expect($('status').textContent).toBe('another run already took the terminal.')
    press(q(), 'Enter', { shiftKey: true })
    await tick()
    expect(runs()).toHaveLength(2)
  })

  test('Enter in the argument bar during another run request keeps the bar and its text', async () => {
    const needsArgs = task('just', 'args', { parametersUnknown: 'not-read' })
    state.catalog = doc([report('just', [task('just', 'deploy'), needsArgs])])
    render()
    let release: () => void = () => {}
    const gate = new Promise<void>((done) => (release = done))
    answer = async (url) => {
      if (url !== '/run') return doc([])
      await gate
      return new Response('taken', { status: 409 })
    }
    try {
      press(row('just:deploy'), 'Enter', { shiftKey: true })
      press(row('just:args'), 'Enter', { shiftKey: true })
      const field = document.querySelector<HTMLInputElement>('.runbar-args')!
      field.value = 'prod'
      press(field, 'Enter')
      expect(document.querySelector('.runbar-args') === field).toBe(true)
      expect(field.value).toBe('prod')
      press(field, 'Escape')
    } finally {
      release()
      await tick()
    }
    expect(runs()).toEqual(['just:deploy'])
  })

  test('a held Shift+Enter does not run the changed command it was refused', async () => {
    const changed = report('just', [task('just', 'deploy', { argv: ['just', 'NEW'] })])
    answer = (url) =>
      url === '/run'
        ? Response.json({ code: 'task-changed', message: 'changed' }, { status: 412 })
        : doc([changed])
    row('just:deploy').focus()
    press(row('just:deploy'), 'Enter', { shiftKey: true })
    await vi.waitFor(() => expect(state.catalog!.reports[0]!.tasks[0]!.argv).toContain('NEW'))
    await tick()
    press(row('just:deploy'), 'Enter', { shiftKey: true, repeat: true })
    const button = row('just:deploy').querySelector('.runbtn')!
    expect(press(button, 'Enter', { repeat: true }).defaultPrevented).toBe(true)
    expect(press(button, 'Enter').defaultPrevented).toBe(false)
    state.query = 'deploy'
    render()
    press(q(), 'Enter', { shiftKey: true, repeat: true })
    await tick()
    expect(runs()).toEqual(['just:deploy'])
  })

  test('Enter again on the task a run is asked for copies nothing; another row still copies', async () => {
    const copied = vi.spyOn(navigator.clipboard, 'writeText')
    let release: () => void = () => {}
    const gate = new Promise<void>((done) => (release = done))
    answer = async (url) => {
      if (url !== '/run') return doc([])
      await gate
      return new Response('taken', { status: 409 })
    }
    state.catalog = doc([report('just', [task('just', 'deploy'), task('just', 'other')])])
    render()
    try {
      press(row('just:deploy'), 'Enter', { shiftKey: true })
      press(row('just:deploy'), 'Enter')
      press(q(), 'Enter')
      expect(copied).not.toHaveBeenCalled()
      press(row('just:other'), 'Enter')
      expect(copied).toHaveBeenCalledTimes(1)
    } finally {
      release()
      await tick()
      copied.mockRestore()
    }
  })

  test('the reason a run was refused does not come back over a newer one', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((done) => (release = done))
    const messages = ['first', 'second']
    answer = async (url) => {
      if (url === '/run') {
        const message = messages.shift()
        const code = message === 'first' ? 'task-changed' : 'other'
        return Response.json({ code, message }, { status: 412 })
      }
      await gate
      return doc([report('just', [task('just', 'deploy')])])
    }
    row('just:deploy').querySelector<HTMLElement>('.runbtn')!.click()
    await vi.waitFor(() => expect($('status').textContent).toContain('first'))
    row('just:deploy').querySelector<HTMLElement>('.runbtn')!.click()
    await vi.waitFor(() => expect($('status').textContent).toContain('second'))
    release()
    await tick(20)
    expect($('status').textContent).toBe('run failed: second')
  })

  test('Enter acts on what is typed, not on the hit drawn before it', async () => {
    q().value = 'deploy'
    q().dispatchEvent(new Event('input', { bubbles: true }))
    press(q(), 'Enter', { shiftKey: true })
    await tick()
    expect(runs()).toEqual(['just:deploy'])
  })

  test('Escape clears the query first, and closes the Filters menu on the next press', () => {
    $('filtersbtn').click()
    q().focus()
    q().value = 'x'
    q().dispatchEvent(new Event('input', { bubbles: true }))
    press(q(), 'Escape')
    expect(state.query).toBe('')
    expect($('filtersbtn').getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement === q()).toBe(true)
    press(q(), 'Escape')
    expect($('filtersbtn').getAttribute('aria-expanded')).toBe('false')
  })
})

describe('the / key', () => {
  test('is typed in the run bar and in a settings field, and searches elsewhere', () => {
    state.catalog = doc([
      report('just', [task('just', 'deploy', { parameters: [{ name: 'env' }] as never })]),
    ])
    render()
    $('out').querySelector<HTMLElement>('.runbtn')!.click()
    const field = document.querySelector<HTMLInputElement>('.runbar-args')!
    expect(press(field, '/').defaultPrevented).toBe(false)
    expect(document.activeElement === field).toBe(true)

    $('settings-body').innerHTML = '<input type="text" id="set-path" />'
    $('set-path').focus()
    expect(press($('set-path'), '/').defaultPrevented).toBe(false)
    $('settings-body').innerHTML = ''

    expect(press(document.body, '/').defaultPrevented).toBe(true)
    expect(document.activeElement === q()).toBe(true)
    // A checkbox takes no text.
    const box = document.querySelector('input[data-toggle-runner]')!
    expect(press(box, '/').defaultPrevented).toBe(true)
  })
})

describe('the Collapse button', () => {
  const button = (): HTMLButtonElement => $('expand') as HTMLButtonElement

  test('says what it does to the groups on screen, on every tab', async () => {
    await read(
      doc([
        report('just', [task('just', 'a', { path: ['just', 'pkg', 'a'] })]),
        report('make', [task('make', 'x')]),
      ]),
    )
    button().click()
    expect(button().textContent).toBe('Expand')
    expect(Object.values(groups()).every(Boolean)).toBe(true)

    // The groups of a runner's own tab are others, and they are open.
    tab('just').click()
    expect(groups()).toEqual({ pkg: false })
    expect(button().textContent).toBe('Collapse')
    button().click()
    expect(groups()).toEqual({ pkg: true })
    expect(button().textContent).toBe('Expand')
    button().click()
    expect(groups()).toEqual({ pkg: false })

    // Opening one header by hand leaves a group to collapse.
    tab('all').click()
    expect(button().textContent).toBe('Expand')
    $('out').querySelector<HTMLElement>('.head')!.click()
    expect(button().textContent).toBe('Collapse')
  })

  test('is off where there are no groups', async () => {
    await read(doc([report('just', [task('just', 'a')])]))
    expect(button().disabled).toBe(false)
    state.query = 'a'
    render()
    expect(button().disabled).toBe(true)
    state.query = ''
    render()
    expect(button().disabled).toBe(false)
  })
})

describe('repository text', () => {
  const BIDI = '\u202e'

  test('a bidi control is replaced in group headers, search hits and banners', () => {
    state.catalog = doc([
      report('just', [task('just', 'x', { path: ['just', `dir${BIDI}x`, `deploy${BIDI}gnp`] })], {
        diagnostics: [{ severity: 'warning', message: `bad${BIDI}\nline`, source: `a${BIDI}b` }],
        chain: [
          { label: 'tool', hint: '' },
          { label: `kind${BIDI}`, hint: `hint${BIDI}` },
        ],
      }),
    ])
    render()
    expect($('out').textContent).toContain('deploy')
    expect($('out').textContent).toContain('kind')
    expect($('out').textContent).not.toContain(BIDI)
    const titles = [...$('out').querySelectorAll('[title]')].map((e) => e.getAttribute('title'))
    expect(titles.join()).toContain('hint')
    expect(titles.join()).not.toContain(BIDI)
    // A message may span lines.
    expect($('out').querySelector('.banner')!.textContent).toContain('\nline')
    state.query = 'deploy'
    render()
    expect(rows()).toHaveLength(1)
    expect($('out').textContent).not.toContain(BIDI)
  })

  test("a bidi control is replaced in a runner's info", () => {
    state.catalog = doc([
      report('just', [], {
        diagnostics: [{ severity: 'info', message: `see${BIDI}this` }],
        chain: [
          { label: 'tool', hint: `hint${BIDI}` },
          { label: `kind${BIDI}`, hint: '' },
        ],
      }),
    ])
    state.runner = 'just'
    render()
    document.querySelector<HTMLElement>('[data-info-runner="just"]')!.click()
    expect($('help-body').textContent).toContain('see')
    expect($('help-body').textContent).not.toContain(BIDI)
  })

  test('a search highlight after an emoji marks the matched letters', () => {
    state.catalog = doc([report('just', [task('just', 'x', { path: ['just', '🚀 build'] })])])
    state.query = 'build'
    render()
    const marks = [...$('out').querySelectorAll('td.name mark')].map((m) => m.textContent)
    expect(marks).toEqual(['build'])
  })
})

describe('the toolbar', () => {
  test("a segment's tab stop follows the button pressed", async () => {
    const [fuzzy, exact] = [...$('mode').children] as HTMLElement[]
    exact!.click()
    await tick()
    expect([fuzzy!.tabIndex, exact!.tabIndex]).toEqual([-1, 0])
    fuzzy!.click()
    await tick()
    expect([fuzzy!.tabIndex, exact!.tabIndex]).toEqual([0, -1])
  })

  test('Settings closed while it was still reading stays closed', async () => {
    answer = async (url) => {
      await tick(20)
      if (url.endsWith('/trust')) return { roots: [{ trusted: false, by: null }] }
      if (url.endsWith('/providers')) return { providers: [] }
      return { settings: [], locations: [] }
    }
    $('settingsbtn').click()
    expect($('settings').hasAttribute('open')).toBe(true)
    $('settings').removeAttribute('open')
    await tick(80)
    expect($('settings').hasAttribute('open')).toBe(false)
  })

  test('Settings opened again while an older read runs shows the newer one', async () => {
    let reads = 0
    answer = async (url) => {
      if (url.endsWith('/trust')) return { roots: [{ trusted: false, by: null }] }
      if (url.endsWith('/providers')) return { providers: [] }
      // The first read answers last.
      const first = ++reads === 1
      await tick(first ? 40 : 0)
      const path = first ? '/old.json' : '/new.json'
      return { settings: [], locations: [{ layer: 'user', path, exists: true }] }
    }
    $('settingsbtn').click()
    $('settings').removeAttribute('open')
    $('settingsbtn').click()
    await vi.waitFor(() => expect($('settings-body').textContent).toContain('/new.json'))
    await tick(80)
    expect($('settings-body').textContent).toContain('/new.json')
  })

  test('back to the System theme: a failed write is shown, a theme never set is not', async () => {
    const toSystem = async (message: string): Promise<void> => {
      answer = () => Response.json({ message }, { status: 500 })
      $('status').textContent = ''
      $('theme').dataset['themeChoice'] = 'dark'
      $('theme').click()
      await tick()
    }
    await toSystem('theme is not set in /home/config.json')
    expect($('status').textContent).toBe('')
    await toSystem('cannot write /home/config.json')
    expect($('status').textContent).toBe('theme not saved: cannot write /home/config.json')
  })
})
