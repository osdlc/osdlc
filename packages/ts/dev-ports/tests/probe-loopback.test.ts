/**
 * isFree must probe loopback only. A listen on 0.0.0.0 or :: by node or bun
 * raises the macOS firewall's "accept incoming connections?" prompt, once per
 * probe, on every `tauri dev` launch and test run.
 */
import { expect, test, vi } from 'vitest'

const hosts = vi.hoisted(() => [] as unknown[])

vi.mock('node:net', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:net')>()
  const createServer = ((...args: Parameters<typeof real.createServer>) => {
    const server = real.createServer(...args)
    const listen = server.listen.bind(server) as (...a: unknown[]) => typeof server
    server.listen = ((...a: unknown[]) => {
      hosts.push(a[1])
      return listen(...a)
    }) as typeof server.listen
    return server
  }) as typeof real.createServer
  return { ...real, default: { ...real, createServer }, createServer }
})

const { isFree } = await import('../src/resolve.ts')

test('isFree never listens on a wildcard address', async () => {
  await isFree(29460)
  expect(hosts.length).toBeGreaterThan(0)
  for (const h of hosts) expect(['127.0.0.1', '::1']).toContain(h)
})
