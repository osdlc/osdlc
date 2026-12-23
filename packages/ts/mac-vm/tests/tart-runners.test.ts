import { describe, expect, test, vi } from 'vitest'

import { tartRunners } from '../src/index.ts'

vi.mock('@osdlc/command-seam', async (actual) => {
  const seam = await actual<typeof import('@osdlc/command-seam')>()
  return {
    ...seam,
    spawnRunnerAsync: vi.fn(seam.spawnRunnerAsync),
    managedProcessRunner: vi.fn(seam.managedProcessRunner),
  }
})

describe('tartRunners', () => {
  test('both runners are made for tart and nothing else', async () => {
    const seam = await import('@osdlc/command-seam')
    const runners = tartRunners()
    expect(runners.command.binary).toBe('tart')
    expect(vi.mocked(seam.spawnRunnerAsync).mock.calls).toEqual([['tart']])
    expect(vi.mocked(seam.managedProcessRunner).mock.calls).toEqual([['tart']])
    expect(vi.mocked(seam.managedProcessRunner).mock.results[0]?.value).toBe(runners.process)
  })
})
