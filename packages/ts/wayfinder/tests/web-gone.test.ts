// @vitest-environment jsdom
/**
 * The page once another call's 401 has signed it out: every read, timer and
 * dialog still at work then must end quietly, with nothing left to draw on.
 */
import { mountPage } from './dom.ts'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { load, setTokenForTest, trustRepo } from '../src/web/api.ts'
import { wireInput } from '../src/web/input.ts'
import { commit, handleSettingsClick, openSettings } from '../src/web/settings.ts'
import { state, type CatalogDocument } from '../src/web/state.ts'
import { pageGone, render, showSignedOut } from '../src/web/view.ts'

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))
const unauthorized = (): Response => new Response('unauthorized', { status: 401 })
const CONFIG = {
  settings: [{ key: 'runners.order', value: ['just'], source: 'user' }],
  locations: [],
  trusted: false,
  trustedBy: null,
}
const EMPTY = {
  kind: 'catalog',
  reports: [],
  unknowns: [],
  cache: [],
  skills: [],
} as unknown as CatalogDocument

const errors: unknown[] = []
const onError = (e: ErrorEvent): void => {
  errors.push(e.error)
  e.preventDefault()
}

beforeEach(() => {
  mountPage()
  setTokenForTest('t')
  Object.assign(state, { catalog: EMPTY, runner: 'all', query: '', fingerprint: '', enabled: null })
  errors.length = 0
  window.addEventListener('error', onError)
})

afterEach(() => {
  window.removeEventListener('error', onError)
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
  expect(document.body.textContent).toContain('not signed in')
})

test('a read of the catalog, first or later', async () => {
  vi.stubGlobal('fetch', async () => unauthorized())
  await expect(load()).resolves.toBeUndefined()
  mountPage()
  state.catalog = null
  await expect(load()).resolves.toBeUndefined()
})

test('a slow first read, signed out before it says Loading', async () => {
  state.catalog = null
  let answer: (r: Response) => void = () => {}
  vi.stubGlobal('fetch', () => new Promise<Response>((done) => (answer = done)))
  const loading = load()
  showSignedOut()
  await tick(230)
  answer(unauthorized())
  await expect(loading).resolves.toBeUndefined()
})

test('a trust grant', async () => {
  vi.stubGlobal('fetch', async () => unauthorized())
  await expect(trustRepo(() => true)).resolves.toMatchObject({ ok: false })
})

test('a save and a reset from Settings', async () => {
  vi.stubGlobal('fetch', async () => unauthorized())
  const body = document.getElementById('settings-body')!
  body.innerHTML = openSettings(CONFIG, [])
  handleSettingsClick(body.querySelector('[data-set-key="discovery"]')!)
  await expect(commit()).resolves.toBeUndefined()
  mountPage()
  const again = document.getElementById('settings-body')!
  again.innerHTML = openSettings(CONFIG, [])
  // The write goes through, and the read after it is refused.
  vi.stubGlobal('fetch', async (url: string) =>
    url.endsWith('/config/unset') ? Response.json({ file: '/u.json' }) : unauthorized(),
  )
  handleSettingsClick(again.querySelector('[data-reset-order]')!)
  await vi.waitFor(() => expect(pageGone()).toBe(true))
  await tick(20)
})

test('a search typed and a resize just before', async () => {
  vi.stubGlobal('fetch', async () => unauthorized())
  wireInput()
  render()
  const q = document.getElementById('q') as HTMLInputElement
  q.value = 'x'
  q.dispatchEvent(new Event('input', { bubbles: true }))
  window.dispatchEvent(new Event('resize'))
  showSignedOut()
  await tick(100)
})
