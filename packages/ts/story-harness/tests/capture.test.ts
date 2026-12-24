import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { chromium, type Browser } from '@playwright/test'
import { afterEach, expect, it, vi } from 'vitest'

import { captureStories, type CaptureOptions } from '../src/runner/capture.ts'
import { freePort } from './support.ts'

let dir: string | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  if (dir) await rm(dir, { recursive: true, force: true })
})

it('fails, naming the filter, when no story matches, and starts nothing', async () => {
  dir = await mkdtemp(join(tmpdir(), 'capture-empty-'))
  await writeFile(
    join(dir, 'index.json'),
    JSON.stringify({ entries: { 'card--plain': { type: 'story' } } }),
  )
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  // It returns before it serves or launches anything.
  const ok = await captureStories({ storybookDir: dir, prefix: 'crad--', outDir: dir, port: 1 })
  expect(ok).toBe(false)
  expect(error).toHaveBeenCalledWith(`no story in ${dir} matches crad--*`)
})

it('names a story whose whole id is the prefix', async () => {
  dir = await mkdtemp(join(tmpdir(), 'capture-whole-id-'))
  const entries = { 'card--plain': { type: 'story' }, 'card--plain-dark': { type: 'story' } }
  await writeFile(join(dir, 'index.json'), JSON.stringify({ entries }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  // A browser whose pages render every story at once and only note the shots.
  const shots: string[] = []
  const nothing = async () => {}
  const page = {
    on: () => {},
    addInitScript: nothing,
    clock: { install: nothing },
    goto: nothing,
    waitForFunction: async () => ({ jsonValue: async () => ({ status: 'success' }) }),
    evaluate: async () => [],
    waitForLoadState: nothing,
    waitForTimeout: nothing,
    mouse: { move: nothing },
    screenshot: async ({ path }: { path: string }) => shots.push(relative(dir!, path)),
    close: nothing,
  }
  const browser = { newPage: async () => page, close: nothing } as unknown as Browser
  vi.spyOn(chromium, 'launch').mockResolvedValue(browser)
  const run = async (options: Partial<CaptureOptions>) => {
    shots.length = 0
    const port = await freePort()
    const prefix = 'card--plain'
    expect(
      await captureStories({ storybookDir: dir!, prefix, outDir: dir!, port, ...options }),
    ).toBe(true)
    return [...shots]
  }
  expect(await run({})).toEqual(['card--plain.png', '-dark.png'])
  expect(
    await run({ contains: 'plain', themes: ['light', 'dark'], outLayout: 'by-theme' }),
  ).toEqual(['light.png', 'dark.png', join('-dark', 'light.png'), join('-dark', 'dark.png')])
})
