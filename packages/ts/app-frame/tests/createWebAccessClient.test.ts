import { describe, expect, it } from 'vitest'

import { createWebAccessClient } from '../app/utils/web-access'

const never = () => Promise.reject(new Error('unused'))

describe('createWebAccessClient over IPC', () => {
  it('sends the config and the rotated grant on the wire shape', async () => {
    const calls: Array<[string, unknown]> = []
    const client = createWebAccessClient({
      invoke: (async (command: string, args?: unknown) => {
        calls.push([command, args])
        return {}
      }) as never,
      fetch: never,
    })
    await client.status()
    await client.interfaces()
    await client.set({ enabled: true, listen: 'allInterfaces', port: 20026, admin: true })
    await client.set({ enabled: true, listen: 'loopback', port: 1, admin: true, adminLink: true })
    await client.rotateToken('read')
    await client.rotateToken('admin')
    expect(calls).toEqual([
      ['web_access_status', undefined],
      ['web_access_interfaces', undefined],
      [
        'web_access_set',
        { config: { enabled: true, listen: 'allInterfaces', port: 20026, admin: true } },
      ],
      [
        'web_access_set',
        {
          config: { enabled: true, listen: 'loopback', port: 1, admin: true, adminLink: true },
        },
      ],
      ['web_access_rotate_token', { grant: 'read' }],
      ['web_access_rotate_token', { grant: 'admin' }],
    ])
  })
})

describe('pairing over IPC', () => {
  it('is there only when the host has the commands', async () => {
    const calls: Array<[string, unknown]> = []
    const invoke = (async (command: string, args?: unknown) => {
      calls.push([command, args])
    }) as never
    expect(createWebAccessClient({ invoke, fetch: never }).pairing).toBeUndefined()
    expect(createWebAccessClient({ pairing: true, fetch: never }).pairing).toBeUndefined()

    const { pairing } = createWebAccessClient({ invoke, pairing: true, fetch: never })
    await pairing?.open('admin')
    await pairing?.current()
    await pairing?.devices()
    await pairing?.revoke('p1')
    await pairing?.close()
    expect(calls).toEqual([
      ['web_access_open_pairing', { grant: 'admin' }],
      ['web_access_pairing', undefined],
      ['web_access_devices', undefined],
      ['web_access_revoke_device', { id: 'p1' }],
      ['web_access_close_pairing', undefined],
    ])
  })
})

describe('createWebAccessClient over HTTP', () => {
  it('reads the tokenless routes and refuses to change anything', async () => {
    const paths: string[] = []
    const client = createWebAccessClient({
      fetch: async (path) => {
        paths.push(path)
        return { ok: true, status: 200, json: async () => ({ port: 20026 }) }
      },
    })
    expect(client.readOnly).toBe(true)
    expect(await client.status()).toMatchObject({ port: 20026 })
    await client.interfaces()
    expect(paths).toEqual(['/api/web-access/status', '/api/web-access/interfaces'])
    await expect(
      client.set({ enabled: true, listen: 'loopback', port: 1, admin: false }),
    ).rejects.toThrow()
    await expect(client.rotateToken('full')).rejects.toThrow()
  })

  it('returns no share-link tokens even when the server sends them', async () => {
    const client = createWebAccessClient({
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          port: 20026,
          shareUrls: {
            read: ['http://h/?t=r'],
            full: ['http://h/?t=f'],
            admin: ['http://h/?t=a'],
          },
        }),
      }),
    })
    const status = await client.status()
    expect(status.shareUrls).toEqual({ read: [], full: [], admin: [] })
    expect(JSON.stringify(status)).not.toContain('t=')
  })

  it('names the route and status when a read fails', async () => {
    const client = createWebAccessClient({
      fetch: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    })
    await expect(client.status()).rejects.toThrow('web access status: HTTP 401')
  })
})
