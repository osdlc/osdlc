import { describe, expect, test } from 'vitest'

import { toJobCardInfo, type JobCardSource } from '../app/utils/jobCard'

const base: JobCardSource = {
  state: 'running',
  started_at: Date.UTC(2026, 0, 2, 3, 4, 5),
  finished_at: null,
  exit_code: null,
  error: null,
  progress: { done: 2, total: 10, msg: 'copying' },
}

describe('toJobCardInfo', () => {
  test('a missing job has no card', () => {
    expect(toJobCardInfo(null)).toBeUndefined()
    expect(toJobCardInfo(undefined)).toBeUndefined()
  })

  test('maps a running job, with times as ISO strings', () => {
    expect(toJobCardInfo(base)).toEqual({
      state: 'running',
      startedAt: '2026-01-02T03:04:05.000Z',
      finishedAt: undefined,
      exitCode: null,
      error: null,
      progress: { done: 2, total: 10, msg: 'copying' },
    })
  })

  test('keeps the four known states', () => {
    for (const state of ['running', 'ok', 'error', 'cancelled']) {
      expect(toJobCardInfo({ ...base, state })?.state).toBe(state)
    }
  })

  test('folds a state it does not know to idle', () => {
    expect(toJobCardInfo({ ...base, state: 'queued' })?.state).toBe('idle')
  })

  test('maps a finished job with its exit code and error', () => {
    const info = toJobCardInfo({
      ...base,
      state: 'error',
      finished_at: Date.UTC(2026, 0, 2, 3, 5, 0),
      exit_code: 2,
      error: 'boom',
      progress: null,
    })
    expect(info).toMatchObject({
      state: 'error',
      finishedAt: '2026-01-02T03:05:00.000Z',
      exitCode: 2,
      error: 'boom',
      progress: undefined,
    })
  })
})
