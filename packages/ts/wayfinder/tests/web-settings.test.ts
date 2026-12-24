// @vitest-environment jsdom
/**
 * The settings screen: what the Execution section claims, the read-only
 * settings, and what Save says it wrote.
 */
import { mountPage } from './dom.ts'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { setTokenForTest, type ConfigView } from '../src/web/api.ts'
import { saveRunnerOrder } from '../src/web/input.ts'
import { commit, handleSettingsClick, openSettings } from '../src/web/settings.ts'
import { state } from '../src/web/state.ts'

function config(over: Partial<ConfigView> = {}, settings: ConfigView['settings'] = []): ConfigView {
  return {
    settings: [
      { key: 'allowExec', value: true, source: 'default' },
      { key: 'discovery', value: 'auto', source: 'default' },
      ...settings,
    ],
    locations: [
      { layer: 'user', path: '/home/.config/wayfinder/config.json', exists: false },
      { layer: 'project', path: '/repo/wayfinder.config.json', exists: false },
    ],
    trusted: false,
    trustedBy: null,
    ...over,
  }
}

beforeEach(() => {
  mountPage()
  state.catalog = null
  state.trustable = false
})

describe('the Runners section', () => {
  test('lists runners by the name a person reads, and the default order in words', () => {
    state.catalog = { allowExec: true, reports: [] } as never
    const html = openSettings(config(), ['procfile', 'package-manager', 'node-scripts', 'just'])
    const names = [...html.matchAll(/<td><code>([^<]+)<\/code>/g)].map((m) => m[1])
    expect(names).toEqual(['dependencies', 'just', 'node-scripts', 'procfile'])
    expect(html).toContain('Order: alphabetical')
    expect(html).not.toContain('the default the default')
  })

  test('says which file a reorder is saved in', () => {
    const from = (source: string): string =>
      openSettings(config({}, [{ key: 'runners.order', value: ['just'], source }]), ['just'])
    expect(from('user')).toContain('the order is saved in your user config')
    expect(from('project')).toContain('the order is saved in the project file')
  })
})

describe('the Execution section', () => {
  test('says execution is off for this session when a grant would not change it', () => {
    state.catalog = { allowExec: false, reports: [] } as never
    const html = openSettings(config(), [])
    expect(html).toContain('Execution is off for this session')
    expect(html).not.toContain('data-trust-repo-settings')
  })

  test('offers the grant when trust is what is missing', () => {
    state.catalog = { allowExec: false, reports: [] } as never
    state.trustable = true
    const html = openSettings(config(), [])
    expect(html).toContain('This repository is not trusted')
    expect(html).toContain('data-trust-repo-settings')
  })

  test('makes no promise about what restarting would do', () => {
    state.catalog = { allowExec: true, reports: [] } as never
    const html = openSettings(config(), [])
    expect(html).not.toContain('start wayfinder again')
  })

  test('a repository trusted by marker offers Untrust', () => {
    state.catalog = { allowExec: true, reports: [] } as never
    const html = openSettings(config({ trusted: true, trustedBy: 'marker' }), [])
    expect(html).toContain('This repository is trusted')
    expect(html).toContain('data-untrust-repo')
  })

  test('a repository trusted by policy names the rule and has no Untrust', () => {
    state.catalog = { allowExec: true, reports: [] } as never
    const html = openSettings(config({ trusted: true, trustedBy: 'owner' }), [])
    expect(html).toContain('by your trust policy (owner)')
    expect(html).not.toContain('data-untrust-repo')
  })

  test('shows the effective allowExec, read-only, with its command', () => {
    const html = openSettings(
      { ...config(), settings: [{ key: 'allowExec', value: false, source: 'user' }] },
      [],
    )
    expect(html).toContain('<code>allowExec</code>: <code>false</code>')
    expect(html).toContain('way config set allowExec true --user')
    expect(html).not.toContain('data-set-key="allowExec"')
  })
})

describe('the command-line-only section', () => {
  test('shows trust settings with the commands that change them', () => {
    const html = openSettings(
      config({}, [{ key: 'trust.paths', value: ['~/work'], source: 'user' }]),
      [],
    )
    expect(html).toContain('Command line only')
    expect(html).toContain('trust.paths')
    expect(html).toContain('way trust')
    expect(html).not.toContain('data-set-key="trust.paths"')
  })
})

describe('Save', () => {
  const calls: { path: string; body: Record<string, unknown> }[] = []

  beforeEach(() => {
    calls.length = 0
    setTokenForTest('t')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
        calls.push({ path: url, body })
        if (url.endsWith('/config/set')) {
          if (body['key'] === 'excludePaths') {
            return Response.json({ kind: 'error', message: 'refused' }, { status: 400 })
          }
          const layer = body['user'] === true ? 'user' : 'project'
          const file =
            layer === 'user' ? '/home/.config/wayfinder/config.json' : '/repo/wayfinder.config.json'
          return Response.json({ key: body['key'], value: body['value'], layer, file })
        }
        if (url.endsWith('/config/list')) return Response.json(config())
        if (url.endsWith('/trust')) return Response.json({ roots: [{ trusted: false, by: null }] })
        return Response.json({ reports: [], generatedAt: 0, unknowns: [], cache: [] })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function click(selector: string): void {
    handleSettingsClick(document.querySelector(selector) as HTMLElement)
  }

  test('names each key and the file it was written to', async () => {
    document.getElementById('settings-body')!.innerHTML = openSettings(config(), [])
    click('[data-set-key="discovery"][data-set-value="walk"]')
    click('[data-set-key="theme"][data-set-value="dark"]')
    expect(document.querySelector('[data-settings-save]')!.textContent).toBe(
      'Save to the project file and your user config',
    )
    await commit()
    const sets = calls.filter((c) => c.path.endsWith('/config/set')).map((c) => c.body)
    expect(sets).toEqual([
      { key: 'discovery', value: '"walk"', project: true },
      { key: 'theme', value: '"dark"', user: true },
    ])
    const notice = document.querySelector('.set-notice')!.textContent
    expect(notice).toBe(
      'Saved discovery to /repo/wayfinder.config.json. ' +
        'Saved theme to /home/.config/wayfinder/config.json.',
    )
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  })

  test('a refused write says what was not saved, and keeps it staged', async () => {
    document.getElementById('settings-body')!.innerHTML = openSettings(config(), [])
    click('[data-set-key="discovery"][data-set-value="git"]')
    ;(document.getElementById('set-path') as HTMLInputElement).value = 'vendor'
    click('[data-add-path]')
    await commit()
    const notice = document.querySelector('.set-notice')!
    expect(notice.getAttribute('data-kind')).toBe('err')
    expect(notice.textContent).toBe(
      'Saved discovery to /repo/wayfinder.config.json. Not saved: excludePaths: refused',
    )
    expect(document.querySelector('.set-dirty')!.textContent).toBe('1 unsaved')
  })

  test('an edit made while Save writes stays staged', async () => {
    const start = config({}, [{ key: 'runners.disabled', value: [], source: 'project' }])
    document.getElementById('settings-body')!.innerHTML = openSettings(start, ['just', 'make'])
    const box = (runner: string): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(`[data-set-runner="${runner}"]`)!
    box('make').checked = false
    click('[data-set-runner="make"]')
    const saved = commit()
    box('just').checked = false
    click('[data-set-runner="just"]')
    await saved
    expect(box('just').checked).toBe(false)
    expect(document.querySelector('.set-dirty')!.textContent).toBe('1 unsaved')
    await commit()
    const values = calls.filter((c) => c.path.endsWith('/config/set')).map((c) => c.body['value'])
    expect(values).toEqual(['["make"]', '["just","make"]'])
  })

  test('an edit undone while Save writes it stays staged', async () => {
    const start = config({}, [{ key: 'runners.disabled', value: [], source: 'project' }])
    document.getElementById('settings-body')!.innerHTML = openSettings(start, ['just'])
    listing([{ key: 'runners.disabled', value: ['just'], source: 'project' }])
    const box = (): HTMLInputElement =>
      document.querySelector<HTMLInputElement>('[data-set-runner="just"]')!
    box().checked = false
    click('[data-set-runner="just"]')
    const saved = commit()
    box().checked = true
    click('[data-set-runner="just"]')
    await saved
    expect(box().checked).toBe(true)
    expect(document.querySelector('.set-dirty')!.textContent).toBe('1 unsaved')
    await commit()
    const values = calls.filter((c) => c.path.endsWith('/config/set')).map((c) => c.body['value'])
    expect(values).toEqual(['["just"]', '[]'])
  })

  test('the read after Save leaves the focus and the place in the dialog alone', async () => {
    const body = document.getElementById('settings-body')!
    document.getElementById('settings')!.setAttribute('open', '')
    body.innerHTML = openSettings(config(), ['just'])
    click('[data-set-runner="just"]')
    const rest = globalThis.fetch
    let release = (): void => {}
    const gate = new Promise<void>((done) => (release = done))
    let reading = false
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/list') && !url.endsWith('/config/list')) {
        reading = true
        await gate
      }
      return rest(url, init)
    })
    const saved = commit()
    await vi.waitFor(() => expect(reading).toBe(true))
    document.getElementById('set-path')!.focus()
    body.scrollTop = 500
    release()
    await saved
    expect(document.activeElement?.id).toBe('set-path')
    expect(body.scrollTop).toBe(500)
  })

  test('a runner name in the config with a direction control is shown replaced', () => {
    const evil = 'a\u202eb'
    const settings = ['runners.order', 'runners.disabled'].map((key) => ({
      key,
      value: [evil],
      source: 'project',
    }))
    const host = document.createElement('div')
    const locations = [{ layer: 'project', path: `/${evil}/wayfinder.config.json`, exists: true }]
    host.innerHTML = openSettings(config({ locations }, settings), [])
    expect(host.textContent).toContain('a')
    expect(host.textContent).not.toContain('\u202e')
  })

  test('a failed reset of the order keeps it', async () => {
    const order = { key: 'runners.order', value: ['moon', 'make', 'just'], source: 'user' }
    listing([order])
    const rest = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      url.endsWith('/config/unset')
        ? Promise.resolve(Response.json({ message: 'cannot write' }, { status: 500 }))
        : rest(url, init),
    )
    state.runnerOrder = order.value
    document.getElementById('settings-body')!.innerHTML = openSettings(config({}, [order]), [])
    click('[data-reset-order]')
    await vi.waitFor(() =>
      expect(document.querySelector('.set-notice')?.textContent).toContain('cannot write'),
    )
    expect(state.runnerOrder).toEqual(['moon', 'make', 'just'])
    expect(state.runnerOrderSource).toBe('user')
  })

  test('a reset of the order drops it', async () => {
    const order = { key: 'runners.order', value: ['make', 'just'], source: 'user' }
    state.runnerOrder = order.value
    document.getElementById('settings-body')!.innerHTML = openSettings(config({}, [order]), [])
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/config/unset'))
        return Response.json({ key: 'runners.order', layer: 'user', file: '/u.json' })
      if (url.endsWith('/config/list')) return Response.json(config())
      if (url.endsWith('/trust')) return Response.json({ roots: [] })
      return Response.json({ reports: [], generatedAt: 0, unknowns: [], cache: [] })
    })
    click('[data-reset-order]')
    await vi.waitFor(() => expect(state.runnerOrder).toEqual([]))
    expect(state.runnerOrderSource).toBe('default')
  })

  test('a runner turned off and on again leaves nothing to save, in any file order', () => {
    const start = config({}, [
      { key: 'runners.disabled', value: ['make', 'just'], source: 'project' },
    ])
    document.getElementById('settings-body')!.innerHTML = openSettings(start, ['just', 'npm'])
    const box = (): HTMLInputElement =>
      document.querySelector<HTMLInputElement>('[data-set-runner="npm"]')!
    box().checked = false
    click('[data-set-runner="npm"]')
    expect(document.querySelector('.set-dirty')).not.toBeNull()
    box().checked = true
    click('[data-set-runner="npm"]')
    expect(document.querySelector('.set-dirty')).toBeNull()
  })

  test('an edit keeps focus on its control and the path being typed', () => {
    const body = document.getElementById('settings-body')!
    body.innerHTML = openSettings(config(), ['just'])
    const field = (): HTMLInputElement => document.getElementById('set-path') as HTMLInputElement
    field().value = 'vendor'
    const radio = '[data-set-key="discovery"][data-set-value="walk"]'
    document.querySelector<HTMLElement>(radio)!.focus()
    click(radio)
    expect(document.activeElement === document.querySelector(radio)).toBe(true)
    expect(field().value).toBe('vendor')
    click('[data-add-path]')
    expect(field().value).toBe('')
    // The only path's button goes with the path. Focus stays in the dialog.
    document.querySelector<HTMLElement>('[data-drop-path]')!.focus()
    click('[data-drop-path]')
    expect(document.activeElement === body).toBe(true)
  })

  test('a failed grant from Settings says so in the dialog', async () => {
    state.trustable = true
    state.catalog = { allowExec: false, reports: [] } as never
    const read = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      url.endsWith('/trust') && !String(init.body).includes('show')
        ? Promise.resolve(Response.json({ message: 'cannot write the store' }, { status: 500 }))
        : read(url, init),
    )
    document.getElementById('settings-body')!.innerHTML = openSettings(config(), [])
    click('[data-trust-repo-settings]')
    await vi.waitFor(() =>
      expect(document.querySelector('.set-notice')?.textContent).toBe(
        'trust failed: cannot write the store',
      ),
    )
    expect(document.querySelector('.set-notice')!.getAttribute('data-kind')).toBe('err')
  })

  /** Answer `config list` with `settings`, and the rest as before. */
  function listing(settings: ConfigView['settings']): void {
    const rest = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      url.endsWith('/config/list')
        ? Promise.resolve(Response.json(config({}, settings)))
        : rest(url, init),
    )
  }

  test('a reorder goes to the project file when it sets the order, else the user file', async () => {
    listing([{ key: 'runners.order', value: ['just', 'make'], source: 'project' }])
    await saveRunnerOrder(['make', 'just'])
    listing([])
    await saveRunnerOrder(['just', 'make'])
    const sets = calls.filter((c) => c.path.endsWith('/config/set')).map((c) => c.body)
    expect(sets).toEqual([
      { key: 'runners.order', value: '["make","just"]', project: true },
      { key: 'runners.order', value: '["just","make"]', user: true },
    ])
    expect(state.runnerOrderSource).toBe('user')
  })
})
