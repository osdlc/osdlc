import { describe, expect, it, vi } from 'vitest'
import { clientFrame, encodeFrame, type Frame } from '../src/core/frame.ts'
import { createTauriTransport, type TauriApi } from '../src/core/tauri-transport.ts'
import { TerminalHttpError, createWsTransport } from '../src/core/ws-transport.ts'

const json = new TextEncoder().encode(
  JSON.stringify({ attachmentId: 9, seq: 5, cols: 80, rows: 24, exit: null }),
)
function attachReply(snapshot: number[]): Uint8Array {
  const out = new Uint8Array(4 + json.length + snapshot.length)
  new DataView(out.buffer).setUint32(0, json.length)
  out.set(json, 4)
  out.set(snapshot, 4 + json.length)
  return out
}
const outputFrame = (seq: bigint, ...data: number[]): Frame => ({
  seq,
  body: { type: 'Output', data: Uint8Array.from(data) },
})
const buffer = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

describe('tauri transport', () => {
  function fakeApi() {
    const calls: { cmd: string; args: unknown; headers?: Record<string, string> }[] = []
    const channels: { onmessage: (m: ArrayBuffer) => void }[] = []
    class FakeChannel {
      onmessage: (m: ArrayBuffer) => void = () => {}
    }
    const MakeChannel = new Proxy(FakeChannel, {
      construct(target) {
        const c = new target()
        channels.push(c)
        return c
      },
    })
    const api: TauriApi = {
      invoke: (async (
        cmd: string,
        args?: unknown,
        options?: { headers: Record<string, string> },
      ) => {
        calls.push({ cmd, args, ...(options ? { headers: options.headers } : {}) })
        if (cmd === 'plugin:terminal|attach') return buffer(attachReply([1, 2, 3]))
        return undefined
      }) as TauriApi['invoke'],
      Channel: MakeChannel as unknown as TauriApi['Channel'],
    }
    return { api, calls, channel: () => channels[channels.length - 1]! }
  }

  it('attaches with a channel and decodes the raw reply', async () => {
    const f = fakeApi()
    const frames: Frame[] = []
    const a = await createTauriTransport({ ...f.api }).attach('s1', {
      onFrame: (fr) => frames.push(fr),
    })
    expect(f.calls[0]).toMatchObject({ cmd: 'plugin:terminal|attach', args: { id: 's1' } })
    expect(a.reply.attachmentId).toBe(9)
    expect([...a.snapshot]).toEqual([1, 2, 3])
    f.channel().onmessage(buffer(encodeFrame(outputFrame(5n, 65))))
    expect(frames).toEqual([outputFrame(5n, 65)])
  })

  it('treats a frame that does not decode as a closed stream, not an uncaught throw', async () => {
    const f = fakeApi()
    const frames: Frame[] = []
    const errors: string[] = []
    let closed = 0
    await createTauriTransport({ ...f.api, onError: (op) => errors.push(op) }).attach('s1', {
      onFrame: (fr) => frames.push(fr),
      onClose: () => closed++,
    })
    expect(() => f.channel().onmessage(buffer(Uint8Array.of(0xff)))).not.toThrow()
    expect(errors).toEqual(['decode'])
    expect(closed).toBe(1)
    // Frames after the break are ignored.
    f.channel().onmessage(buffer(encodeFrame(outputFrame(5n, 65))))
    expect(frames).toEqual([])
  })

  it('detaches the host attachment when a frame does not decode', async () => {
    const f = fakeApi()
    await createTauriTransport({ ...f.api, onError() {} }).attach('s1', { onFrame() {} })
    f.channel().onmessage(buffer(Uint8Array.of(0xff)))
    await vi.waitFor(() => expect(f.calls.filter((c) => c.cmd.endsWith('|detach'))).toHaveLength(1))
    expect(f.calls.find((c) => c.cmd.endsWith('|detach'))).toMatchObject({
      args: { id: 's1', attachmentId: 9 },
    })
    // Frames after the break are ignored and detach only once.
    f.channel().onmessage(buffer(Uint8Array.of(0xff)))
    expect(f.calls.filter((c) => c.cmd.endsWith('|detach'))).toHaveLength(1)
  })

  it('detaches once attach resolves when a frame broke the stream before the reply', async () => {
    const f = fakeApi()
    const invoke = f.api.invoke
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    f.api.invoke = (async (cmd: string, ...rest: unknown[]) => {
      if (cmd === 'plugin:terminal|attach') await gate
      return (invoke as (...a: unknown[]) => Promise<unknown>)(cmd, ...rest)
    }) as TauriApi['invoke']
    const closed = vi.fn()
    const pending = createTauriTransport({ ...f.api, onError() {} }).attach('s1', {
      onFrame() {},
      onClose: closed,
    })
    f.channel().onmessage(buffer(Uint8Array.of(0xff)))
    expect(closed).toHaveBeenCalledTimes(1)
    release()
    await pending
    await vi.waitFor(() => expect(f.calls.filter((c) => c.cmd.endsWith('|detach'))).toHaveLength(1))
  })

  it('does not detach or report the close again when a broken stream is detached', async () => {
    const f = fakeApi()
    const onClose = vi.fn()
    const a = await createTauriTransport({ ...f.api, onError() {} }).attach('s1', {
      onFrame() {},
      onClose,
    })
    f.channel().onmessage(buffer(Uint8Array.of(0xff)))
    await a.detach()
    expect(f.calls.filter((c) => c.cmd.endsWith('|detach'))).toHaveLength(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('detaches without rejecting when the host has already forgotten the session', async () => {
    const f = fakeApi()
    const invoke = f.api.invoke
    f.api.invoke = (async (cmd: string, ...rest: unknown[]) => {
      if (cmd === 'plugin:terminal|detach') throw 'no session s1'
      return (invoke as (...a: unknown[]) => Promise<unknown>)(cmd, ...rest)
    }) as TauriApi['invoke']
    const onError = vi.fn()
    const onClose = vi.fn()
    const a = await createTauriTransport({ ...f.api, onError }).attach('s1', {
      onFrame() {},
      onClose,
    })
    await expect(a.detach()).resolves.toBeUndefined()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('reports any other detach failure instead of rejecting', async () => {
    const f = fakeApi()
    const invoke = f.api.invoke
    f.api.invoke = (async (cmd: string, ...rest: unknown[]) => {
      if (cmd === 'plugin:terminal|detach') throw new Error('ipc down')
      return (invoke as (...a: unknown[]) => Promise<unknown>)(cmd, ...rest)
    }) as TauriApi['invoke']
    const onError = vi.fn()
    const onClose = vi.fn()
    const a = await createTauriTransport({ ...f.api, onError }).attach('s1', {
      onFrame() {},
      onClose,
    })
    await expect(a.detach()).resolves.toBeUndefined()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('detach', expect.any(Error))
  })

  it('writes raw bytes in order with id and attachment headers', async () => {
    const f = fakeApi()
    const a = await createTauriTransport({ ...f.api }).attach('s1', { onFrame() {} })
    a.write(Uint8Array.of(1))
    a.write(Uint8Array.of(2))
    await vi.waitFor(() => expect(f.calls.filter((c) => c.cmd.endsWith('|write'))).toHaveLength(2))
    const writes = f.calls.filter((c) => c.cmd.endsWith('|write'))
    expect(writes.map((w) => [...(w.args as Uint8Array)])).toEqual([[1], [2]])
    expect(writes[0]!.headers).toEqual({ id: 's1', attachment: '9' })
  })

  it('sends camelCase JSON for resize and ack', async () => {
    const f = fakeApi()
    const a = await createTauriTransport({ ...f.api }).attach('s1', { onFrame() {} })
    a.resize(100, 30)
    a.ack(5000)
    await vi.waitFor(() => expect(f.calls.length).toBeGreaterThanOrEqual(3))
    expect(f.calls[1]).toMatchObject({
      cmd: 'plugin:terminal|resize',
      args: { id: 's1', attachmentId: 9, cols: 100, rows: 30 },
    })
    expect(f.calls[2]).toMatchObject({
      cmd: 'plugin:terminal|ack',
      args: { id: 's1', attachmentId: 9, bytes: 5000 },
    })
  })

  it('reports a failed fire-and-forget command instead of throwing', async () => {
    const onError = vi.fn()
    const api: TauriApi = {
      invoke: (async (cmd: string) => {
        if (cmd.endsWith('|attach')) return buffer(attachReply([]))
        throw new Error('gone')
      }) as TauriApi['invoke'],
      Channel: class {
        onmessage = () => {}
      } as unknown as TauriApi['Channel'],
    }
    const a = await createTauriTransport({ ...api, onError }).attach('s1', { onFrame() {} })
    a.ack(5000)
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('ack', expect.any(Error)))
  })
})

describe('websocket transport', () => {
  class FakeSocket {
    static OPEN = 1
    static last: FakeSocket
    readyState = 1
    binaryType = ''
    sent: Uint8Array[] = []
    onmessage: ((e: { data: ArrayBuffer }) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor(readonly url: string) {
      FakeSocket.last = this
    }
    send(b: Uint8Array) {
      this.sent.push(b)
    }
    close() {
      this.onclose?.()
    }
    deliver(bytes: Uint8Array) {
      this.onmessage?.({ data: buffer(bytes) })
    }
  }
  const Socket = FakeSocket as unknown as typeof WebSocket

  it('puts the token on the socket URL and treats the first message as the reply', async () => {
    const frames: Frame[] = []
    const pending = createWsTransport('http://127.0.0.1:4801/', 'tok', {
      WebSocket: Socket,
    }).attach('a b', {
      onFrame: (f) => frames.push(f),
    })
    expect(FakeSocket.last.url).toBe('ws://127.0.0.1:4801/api/terminal/attach?id=a%20b&token=tok')
    FakeSocket.last.deliver(attachReply([7]))
    const a = await pending
    expect([...a.snapshot]).toEqual([7])
    FakeSocket.last.deliver(encodeFrame(outputFrame(5n, 66)))
    expect(frames).toEqual([outputFrame(5n, 66)])
  })

  it('sends no token on the socket URL in cookie mode', async () => {
    const pending = createWsTransport('http://127.0.0.1:4801', undefined, {
      WebSocket: Socket,
    }).attach('a', { onFrame() {} })
    expect(FakeSocket.last.url).toBe('ws://127.0.0.1:4801/api/terminal/attach?id=a')
    FakeSocket.last.deliver(attachReply([]))
    await pending
  })

  it('sends no token header in cookie mode', async () => {
    const doFetch = vi.fn(async () => new Response(JSON.stringify([]), { status: 200 }))
    await createWsTransport('http://127.0.0.1:1', undefined, {
      fetch: doFetch,
    }).list()
    const init = (doFetch.mock.calls as unknown as [string, RequestInit][])[0]![1]
    expect(init.headers).toEqual({})
    expect(init.credentials).toBeUndefined()
  })

  it('sends input, resize and ack as client frames', async () => {
    const pending = createWsTransport('http://127.0.0.1:1', 't', { WebSocket: Socket }).attach(
      's',
      { onFrame() {} },
    )
    FakeSocket.last.deliver(attachReply([]))
    const a = await pending
    a.write(Uint8Array.of(0x6c))
    a.resize(90, 20)
    a.ack(5000)
    expect(FakeSocket.last.sent).toEqual([
      clientFrame({ type: 'Input', data: Uint8Array.of(0x6c) }),
      clientFrame({ type: 'Resize', cols: 90, rows: 20 }),
      clientFrame({ type: 'Ack', bytes: 5000n }),
    ])
  })

  it('rejects when the socket closes before the reply', async () => {
    const pending = createWsTransport('http://127.0.0.1:1', 't', { WebSocket: Socket }).attach(
      's',
      { onFrame() {} },
    )
    FakeSocket.last.close()
    await expect(pending).rejects.toBeInstanceOf(TerminalHttpError)
  })

  it('rejects the attach when the reply does not decode, and closes the socket', async () => {
    const pending = createWsTransport('http://127.0.0.1:1', 't', { WebSocket: Socket }).attach(
      's',
      { onFrame() {} },
    )
    const close = vi.spyOn(FakeSocket.last, 'close')
    FakeSocket.last.deliver(Uint8Array.of(1, 2))
    await expect(pending).rejects.toBeDefined()
    expect(close).toHaveBeenCalled()
  })

  it('closes the stream, reporting onClose, when a later frame does not decode', async () => {
    const onClose = vi.fn()
    const pending = createWsTransport('http://127.0.0.1:1', 't', { WebSocket: Socket }).attach(
      's',
      { onFrame() {}, onClose },
    )
    FakeSocket.last.deliver(attachReply([]))
    await pending
    expect(() => FakeSocket.last.deliver(Uint8Array.of(255))).not.toThrow()
    expect(onClose).toHaveBeenCalled()
  })

  it('posts control calls with the token header and reads errors', async () => {
    const doFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/spawn')) return new Response(JSON.stringify({ id: 's1' }), { status: 200 })
      if (url.endsWith('/kill')) return new Response(null, { status: 204 })
      return new Response(JSON.stringify({ error: 'no such session' }), { status: 404 })
    })
    const t = createWsTransport('http://127.0.0.1:1', 'tok', {
      fetch: doFetch,
    })
    await expect(t.spawn({ command: '/bin/sh' })).resolves.toMatchObject({ id: 's1' })
    expect((doFetch.mock.calls as unknown as [string, RequestInit][])[0]![1]).toMatchObject({
      method: 'POST',
      headers: { 'x-terminal-token': 'tok', 'content-type': 'application/json' },
      body: JSON.stringify({ command: '/bin/sh' }),
    })
    await expect(t.kill('s1')).resolves.toBeUndefined()
    await expect(t.list()).rejects.toMatchObject({ status: 404, message: 'no such session' })
  })

  it('reads a plain-text error body as the message', async () => {
    const doFetch = vi.fn(
      async () => new Response('origin is not local', { status: 403, statusText: 'Forbidden' }),
    )
    const t = createWsTransport('http://127.0.0.1:1', 'tok', {
      fetch: doFetch,
    })
    await expect(t.list()).rejects.toMatchObject({ status: 403, message: 'origin is not local' })
  })
})
