import { expect, it } from 'vitest'
import { cacheUntilRejected } from '../src/core/view.ts'

it('a failed load is not cached: the next call tries again', async () => {
  let calls = 0
  const load = cacheUntilRejected(async () => {
    calls += 1
    if (calls === 1) throw new Error('import failed')
    return 'loaded'
  })
  await expect(load()).rejects.toThrow('import failed')
  await expect(load()).resolves.toBe('loaded')
  expect(calls).toBe(2)
})

it('a successful load is shared by every caller', async () => {
  let calls = 0
  const load = cacheUntilRejected(async () => {
    calls += 1
    return {}
  })
  const [a, b] = await Promise.all([load(), load()])
  expect(a).toBe(b)
  await load()
  expect(calls).toBe(1)
})
