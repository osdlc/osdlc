import { beforeEach, expect, test, vi } from 'vitest'

const identity = vi.hoisted(() => vi.fn<(pid: number) => string | undefined>())
vi.mock('@osdlc/file-lock', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@osdlc/file-lock')>()),
  processIdentity: identity,
}))

const PORTS = [29470, 29471, 29472, 29473, 29474]

/** Takes and drops a lease on each port, in a module that has not read its identity yet. */
async function leaseEach(): Promise<void> {
  vi.resetModules()
  const { takeLease, dropLease } = await import('../src/resolve.ts')
  for (const port of PORTS) {
    const token = takeLease(port, 'identity')
    expect(token).not.toBeNull()
    dropLease(port, token!)
  }
}

beforeEach(() => identity.mockReset())

test('an identity that was read is not read again', async () => {
  identity.mockReturnValue('then')
  await leaseEach()
  expect(identity).toHaveBeenCalledTimes(1)
})

test('a failed read is tried again', async () => {
  identity.mockReturnValueOnce(undefined).mockReturnValue('then')
  await leaseEach()
  expect(identity).toHaveBeenCalledTimes(2)
})

test('a read that keeps failing stops after three, and leases are still taken', async () => {
  identity.mockReturnValue(undefined)
  await leaseEach()
  expect(identity).toHaveBeenCalledTimes(3)
})
