// @vitest-environment jsdom
/**
 * The page's run hand-off: what `requestRun` makes of each answer from
 * `POST /run`, and what the Run button then shows.
 */
import { mountPage } from './dom.ts'

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { CATALOG_SCHEMA_VERSION, type Catalog, type Task } from '@osdlc/system-model/detect'

import { load, requestRun, setTokenForTest, signedIn } from '../src/web/api.ts'
import { wireInput } from '../src/web/input.ts'
import { $, state } from '../src/web/state.ts'
import { render } from '../src/web/view.ts'

function task(name: string): Task {
  return {
    id: `make:${name}`,
    runner: 'make',
    path: ['make', name],
    argv: ['make', name],
    cwd: '.',
    display: `make ${name}`,
    parameters: [],
    source: 'Makefile',
    origin: 'declared',
    tags: [],
    persistent: { value: false, declared: false },
    executes: 'local',
  }
}

function catalog(): Catalog {
  return {
    kind: 'catalog',
    schemaVersion: CATALOG_SCHEMA_VERSION,
    root: '/tmp/repo',
    generatedAt: new Date(0).toISOString(),
    discovery: 'walk',
    allowExec: false,
    reports: [
      {
        runner: 'make',
        status: 'ok' as const,
        chain: [{ label: 'target', hint: 'The target name.' }],
        tasks: [task('build')],
        skippedForExec: false,
        diagnostics: [],
      },
    ],
  }
}

/** Resolve the microtasks a delegated async click handler runs on. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** Stub fetch: `/run` answers with `answer`, and every URL asked for is kept. */
function stubRun(answer: () => Response | Promise<Response>): string[] {
  const urls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url)
      if (url === '/run') return answer()
      return new Response('{}', { status: 500 })
    }),
  )
  return urls
}

beforeAll(() => {
  mountPage()
  wireInput()
})

beforeEach(() => {
  setTokenForTest('t')
  state.catalog = catalog()
  state.query = ''
  state.runner = 'all'
  state.collapsed = new Set()
  state.focusedId = null
  render()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('requestRun', () => {
  test('a closed connection is gone: the server already handed off the terminal', async () => {
    stubRun(() => Promise.reject(new TypeError('Failed to fetch')))
    expect(await requestRun('make:build')).toEqual({ outcome: 'gone' })
  })

  test('a 409 is taken', async () => {
    stubRun(() => new Response('another run already has the terminal', { status: 409 }))
    expect(await requestRun('make:build')).toEqual({ outcome: 'taken' })
  })

  test('a task that changed fails with its message and hint, marked as changed', async () => {
    stubRun(() =>
      Response.json(
        { code: 'task-changed', message: 'make:build changed', hint: 'list again' },
        { status: 412 },
      ),
    )
    expect(await requestRun('make:build')).toEqual({
      outcome: 'failed',
      detail: 'make:build changed (list again)',
      changed: true,
    })
  })

  test('a task the server no longer knows is marked as changed too', async () => {
    stubRun(() => Response.json({ code: 'task-not-found', message: 'no task' }, { status: 404 }))
    expect(await requestRun('make:build')).toEqual({
      outcome: 'failed',
      detail: 'no task',
      changed: true,
    })
  })

  test('another failure is not marked as changed', async () => {
    const urls = stubRun(() =>
      Response.json({ code: 'not-runnable', message: 'cannot run' }, { status: 422 }),
    )
    expect(await requestRun('make:build')).toEqual({ outcome: 'failed', detail: 'cannot run' })
    await settle()
    expect(urls).toEqual(['/run'])
  })

  test('a success is handed-off with the command that runs, and sends only the id and args', async () => {
    let sent: unknown
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        sent = JSON.parse(String(init.body))
        return Response.json({ ok: true, display: 'make build', argv: ['make', 'build', 'X=1'] })
      }),
    )
    expect(await requestRun('make:build', ['X=1'])).toEqual({
      outcome: 'handed-off',
      command: 'make build X=1',
    })
    expect(sent).toEqual({ id: 'make:build', args: ['X=1'] })
  })

  test('the task a row showed is sent as `seen`, its argv and cwd and nothing else', async () => {
    let sent: unknown
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        sent = JSON.parse(String(init.body))
        return new Response('taken', { status: 409 })
      }),
    )
    await requestRun('make:build', [], task('build'))
    expect(sent).toEqual({
      id: 'make:build',
      args: [],
      seen: { argv: ['make', 'build'], cwd: '.' },
    })
  })

  test('the handed-off command quotes a word that holds a space', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ ok: true, display: 'make build', argv: ['make', 'X=a b'] }),
      ),
    )
    expect(await requestRun('make:build', ['X=a b'])).toEqual({
      outcome: 'handed-off',
      command: "make 'X=a b'",
    })
  })
})

describe("the row's Run button", () => {
  const button = () => $('out').querySelector('.runbtn') as HTMLButtonElement

  test('a failure is shown escaped, and the button works again', async () => {
    stubRun(() =>
      Response.json({ code: 'spawn', message: '<img src=x onerror=alert(1)>' }, { status: 500 }),
    )
    button().click()
    await vi.waitFor(() => expect($('status').textContent).toContain('run failed:'))
    expect($('status').querySelector('img')).toBeNull()
    expect($('status').textContent).toContain('<img src=x onerror=alert(1)>')
    expect(button().disabled).toBe(false)
  })

  test('a 409 says another run took the terminal, beside the button', async () => {
    stubRun(() => new Response('taken', { status: 409 }))
    button().click()
    await vi.waitFor(() =>
      expect(button().closest('td')?.parentElement?.textContent).toContain(
        'another run already took the terminal',
      ),
    )
    expect(button().disabled).toBe(false)
  })

  /** Stub fetch with `/run` answering `run` and `list` answering `next`; `/run` bodies are kept. */
  function stubWithList(run: () => Response, next: Catalog): Record<string, unknown>[] {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url !== '/run') return Response.json(next)
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        return run()
      }),
    )
    return bodies
  }

  test('sends the task as the row showed it, from the button and from the run bar', async () => {
    const bodies = stubWithList(() => new Response('taken', { status: 409 }), catalog())
    button().click()
    await vi.waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({
      id: 'make:build',
      args: [],
      seen: { argv: ['make', 'build'], cwd: '.' },
    })
    await settle()

    const withParameters = catalog()
    withParameters.reports[0]!.tasks = [{ ...task('build'), parametersUnknown: 'not-read' }]
    state.catalog = withParameters
    render()
    button().click()
    // The rows can be read again while the bar is open. What was on screen
    // when it opened is what the person agreed to run.
    const changed = catalog()
    changed.reports[0]!.tasks = [{ ...task('build'), argv: ['make', '-C', 'other', 'build'] }]
    state.catalog = changed
    render()
    const field = document.querySelector<HTMLInputElement>('.runbar-args')!
    field.value = 'X=1'
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toEqual({
      id: 'make:build',
      args: ['X=1'],
      seen: { argv: ['make', 'build'], cwd: '.' },
    })
  })

  test('a changed task: the rows are read again, and the reason is still shown after that', async () => {
    const next = catalog()
    next.reports[0]!.tasks = [{ ...task('build'), doc: 'new', display: 'make -k build' }]
    stubWithList(
      () =>
        Response.json(
          { code: 'task-changed', message: 'make:build changed; nothing ran' },
          { status: 412 },
        ),
      next,
    )
    // The read of the rows waits, as a slow probe does.
    let release = (): void => {}
    const gate = new Promise<void>((done) => (release = done))
    const answer = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url !== '/run') await gate
      return answer(url, init)
    })
    button().click()
    await vi.waitFor(() =>
      expect($('status').textContent).toBe('run failed: make:build changed; nothing ran'),
    )
    release()
    await vi.waitFor(() => expect($('out').textContent).toContain('make -k build'))
    await settle()
    expect($('status').textContent).toBe('run failed: make:build changed; nothing ran')
  })

  // Last of the clicks: a hand-off stops the page's polling for good.
  test('a hand-off replaces the page with the command that runs', async () => {
    stubRun(() => Response.json({ ok: true, display: 'make build', argv: ['make', 'build'] }))
    button().click()
    await vi.waitFor(() => expect(document.querySelector('[data-handoff]')).not.toBeNull())
    expect(document.querySelector('.handoff-cmd')?.textContent).toBe('make build')
    document.querySelector('[data-handoff]')?.remove()
  })

  test('a control character in the handed-off command is shown replaced', async () => {
    stubRun(() => Response.json({ ok: true, argv: ['make', 'a\u202eb'] }))
    button().click()
    await vi.waitFor(() => expect(document.querySelector('.handoff-cmd')).not.toBeNull())
    expect(document.querySelector('.handoff-cmd')?.textContent).not.toContain('\u202e')
    document.querySelector('[data-handoff]')?.remove()
  })
})

// Last of all: signing out replaces the page, so no row is left to click.
describe('requestRun signed out', () => {
  test('a 401 signs the tab out and fails', async () => {
    stubRun(() => new Response('unauthorized', { status: 401 }))
    const result = await requestRun('make:build')
    expect(result).toEqual({ outcome: 'failed', detail: 'the server answered 401' })
    expect(signedIn()).toBe(false)
    expect(document.body.textContent).toContain('not signed in')

    // The listeners and polls outlive the page they were made for.
    const urls = stubRun(() => new Response('unauthorized', { status: 401 }))
    const errors: unknown[] = []
    const onError = (e: ErrorEvent): void => {
      errors.push(e.error)
      e.preventDefault()
    }
    window.addEventListener('error', onError)
    try {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      document.body.click()
      window.dispatchEvent(new Event('resize'))
      window.dispatchEvent(new Event('focus'))
      await new Promise((r) => setTimeout(r, 80))
      await load({ join: true })
    } finally {
      window.removeEventListener('error', onError)
    }
    expect(errors).toEqual([])
    expect(urls).toEqual([])
  })
})
