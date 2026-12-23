// @vitest-environment jsdom
/**
 * The scripts `preparePage` and `observeLongTasks` put in a page, run in this
 * document with stand-ins for what the browser adds. tests/clock.spec.ts and
 * tests/helpers.spec.ts run them in Chromium, where the latter polls for a long
 * task, so only this file covers a read right after one.
 */
import type { Page } from '@playwright/test'
import { afterEach, expect, it, vi } from 'vitest'
import { longTasks, observeLongTasks, preparePage } from '../src/playwright/index.ts'

/** A page whose init scripts and evaluations run here, at once. */
const page = {
  clock: { install: async () => {} },
  addInitScript: async (fn: (arg: unknown) => void, arg: unknown) => fn(arg),
  evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg),
} as unknown as Page

afterEach(() => {
  vi.unstubAllGlobals()
})

it('rethrows an error from every callback the clock fakes, idle callbacks included', async () => {
  const random = Math.random
  // The clock runs a callback and only logs what it throws.
  const swallow = (callback: () => void) => {
    try {
      callback()
    } catch {
      // logged
    }
  }
  const names = ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback']
  for (const name of names) vi.stubGlobal(name, swallow)
  const uncaught: string[] = []
  vi.stubGlobal('queueMicrotask', (task: () => void) => {
    try {
      task()
    } catch (err) {
      uncaught.push((err as Error).message)
    }
  })
  try {
    await preparePage(page)
    for (const name of names)
      (window as any)[name](() => {
        throw new Error(name)
      })
  } finally {
    Math.random = random
  }
  expect(uncaught).toEqual(names)
})

it('longTasks counts a task the browser has not handed to the observer yet', async () => {
  let pending = [{ startTime: 10, duration: 80 }]
  let deliver = (): void => {}
  class Observer {
    constructor(callback: (list: { getEntries(): unknown[] }) => void) {
      deliver = () => {
        const entries = this.takeRecords()
        callback({ getEntries: () => entries })
      }
    }
    observe() {}
    takeRecords() {
      const entries = pending
      pending = []
      return entries
    }
  }
  vi.stubGlobal('PerformanceObserver', Observer)
  await observeLongTasks(page)
  expect(await longTasks(page)).toEqual([{ startTime: 10, duration: 80 }])
  // Read once, it is not counted again, and a delivered one is kept.
  pending = [{ startTime: 200, duration: 60 }]
  deliver()
  expect(await longTasks(page)).toEqual([
    { startTime: 10, duration: 80 },
    { startTime: 200, duration: 60 },
  ])
})
