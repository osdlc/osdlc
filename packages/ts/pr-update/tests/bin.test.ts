/** The entry file: which command lines get signals forwarded to a repair agent's process group. */

import { afterEach, describe, expect, test, vi } from 'vitest'

const installed = vi.hoisted(() => ({ count: 0, exit: undefined as unknown }))
const stopping = vi.hoisted(() => ({ exit: () => {}, steps: [] as string[] }))

vi.mock('@osdlc/command-seam', async (original) => ({
  ...(await original<typeof import('@osdlc/command-seam')>()),
  installGroupSignalForwarding: (opts?: { exit?: unknown }) => {
    installed.count += 1
    installed.exit = opts?.exit
    return () => {}
  },
}))
vi.mock('@osdlc/cli-tool', async (original) => ({
  ...(await original<typeof import('@osdlc/cli-tool')>()),
  runMain: async () => {
    await Promise.resolve()
    stopping.steps.push('ran')
  },
}))
vi.mock('../src/signal-exit.ts', () => ({
  signalExit: () => ({ exit: stopping.exit, settled: () => stopping.steps.push('settled') }),
}))

const argv = process.argv

describe('signal forwarding', () => {
  afterEach(() => {
    process.argv = argv
  })

  test.each([
    [['update', '--apply'], 1],
    [['--json', 'update', '--apply'], 1],
    [['--output', 'json', 'update', '--apply'], 1],
    [['--output=json', 'update', '--apply'], 1],
    [['survey'], 0],
    [['--output', 'json', 'survey', '--branch', 'update'], 0],
    [['config', 'get', 'update'], 0],
    [['--', 'update'], 0],
    [[], 0],
  ])('%j installs it %i time(s)', async (words, times) => {
    installed.count = 0
    process.argv = [argv[0]!, 'pr-update', ...words]
    vi.resetModules()
    await import('../src/bin.ts')
    expect(installed.count).toBe(times)
  })

  test('its exit waits for the run, and is told when the run is over', async () => {
    stopping.steps = []
    process.argv = [argv[0]!, 'pr-update', 'update']
    vi.resetModules()
    await import('../src/bin.ts')
    expect(installed.exit).toBe(stopping.exit)
    expect(stopping.steps).toEqual(['ran', 'settled'])
  })
})
