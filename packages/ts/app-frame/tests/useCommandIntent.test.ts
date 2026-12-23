/**
 * Intents: a command reaches a control that lives in a page's own state, even
 * when the page mounts after the command ran.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { effectScope } from 'vue'

import {
  INTENT_TTL_MS,
  registerIntentHandler,
  requestIntent,
  resetCommandIntents,
} from '../app/composables/useCommandIntent'

afterEach(() => resetCommandIntents())

describe('requestIntent', () => {
  test('runs the mounted handler now, with the payload', () => {
    const run = vi.fn()
    registerIntentHandler('x.go', run)
    expect(requestIntent('x.go', { id: 7 })).toBe(true)
    expect(run).toHaveBeenCalledWith({ id: 7 })
  })

  test('waits for a handler that mounts later, and runs once', () => {
    expect(requestIntent('x.go')).toBe(false)
    const run = vi.fn()
    registerIntentHandler('x.go', run)
    expect(run).toHaveBeenCalledTimes(1)
    registerIntentHandler('x.go', run)
    expect(run).toHaveBeenCalledTimes(1)
  })

  test('a waiting intent is for its own id only', () => {
    requestIntent('x.go')
    const other = vi.fn()
    registerIntentHandler('y.go', other)
    expect(other).not.toHaveBeenCalled()
  })

  test('an intent nobody claimed in time is dropped', () => {
    let now = 1000
    resetCommandIntents(() => now)
    requestIntent('x.go')
    now += INTENT_TTL_MS + 1
    const run = vi.fn()
    registerIntentHandler('x.go', run)
    expect(run).not.toHaveBeenCalled()
  })

  test('only the latest waiting intent is kept', () => {
    requestIntent('x.first')
    requestIntent('x.second')
    const first = vi.fn()
    const second = vi.fn()
    registerIntentHandler('x.first', first)
    registerIntentHandler('x.second', second)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })
})

describe('handler lifetime', () => {
  test('disposing the scope releases the handler', () => {
    const run = vi.fn()
    const scope = effectScope()
    scope.run(() => registerIntentHandler('x.go', run))
    scope.stop()
    expect(requestIntent('x.go')).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  test('the newest handler wins, and the older one returns when it goes', () => {
    const older = vi.fn()
    const newer = vi.fn()
    registerIntentHandler('x.go', older)
    const drop = registerIntentHandler('x.go', newer)
    requestIntent('x.go')
    expect(newer).toHaveBeenCalledTimes(1)
    expect(older).not.toHaveBeenCalled()
    drop()
    requestIntent('x.go')
    expect(older).toHaveBeenCalledTimes(1)
  })
})
