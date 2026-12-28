/** How the process ends after a forwarded signal. */

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { DRAIN_MS, SIGNAL_CAP_MS, signalExit } from '../src/signal-exit.ts'

const end = vi.fn<(code: number) => void>()

beforeEach(() => {
  vi.useFakeTimers()
  end.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  process.exitCode = undefined
})

test('waits for the run to settle, then ends with the code of the signal', () => {
  const stopping = signalExit(end)
  stopping.exit(143)
  expect(process.exitCode).toBe(143)
  vi.advanceTimersByTime(DRAIN_MS * 4)
  expect(end).not.toHaveBeenCalled()
  stopping.settled()
  vi.advanceTimersByTime(DRAIN_MS)
  expect(end.mock.calls).toEqual([[143]])
})

test('ends a run that does not settle after the cap', () => {
  signalExit(end).exit(143)
  vi.advanceTimersByTime(SIGNAL_CAP_MS - 1)
  expect(end).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(end.mock.calls).toEqual([[143]])
})

test('a repeated signal does not wait for the run', () => {
  const stopping = signalExit(end)
  stopping.exit(143)
  stopping.exit(130)
  vi.advanceTimersByTime(DRAIN_MS)
  expect(end).toHaveBeenCalledTimes(1)
})

test('a run already over ends at once, and one never signalled is left alone', () => {
  const stopping = signalExit(end)
  stopping.settled()
  vi.advanceTimersByTime(SIGNAL_CAP_MS)
  expect(end).not.toHaveBeenCalled()
  stopping.exit(130)
  vi.advanceTimersByTime(DRAIN_MS)
  expect(end.mock.calls).toEqual([[130]])
})
