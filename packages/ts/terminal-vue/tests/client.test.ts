import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalClient, type TerminalSink } from '../src/core/client.ts'
import type { Frame } from '../src/core/frame.ts'
import type {
  AttachHandlers,
  TerminalTransport,
  TransportAttachment,
} from '../src/core/transport.ts'

const bytes = (n: number, fill = 0x61) => new Uint8Array(n).fill(fill)

/** A transport whose attachment records what the client sends, and lets a test push frames. */
function fakeTransport(
  opts: {
    snapshot?: Uint8Array
    seq?: number
    cols?: number
    rows?: number
    exit?: { code: number | null; signal: string | null }
  } = {},
) {
  const calls: string[] = []
  const acks: number[] = []
  const resizes: [number, number][] = []
  const writes: Uint8Array[] = []
  let handlers!: AttachHandlers
  const attachment: TransportAttachment = {
    reply: {
      attachmentId: 1,
      seq: opts.seq ?? 0,
      cols: opts.cols ?? 80,
      rows: opts.rows ?? 24,
      exit: opts.exit ?? null,
    },
    snapshot: opts.snapshot ?? new Uint8Array(0),
    write: (d) => writes.push(d),
    resize: (c, r) => resizes.push([c, r]),
    ack: (n) => acks.push(n),
    focus: async () => void calls.push('focus'),
    detach: async () => void calls.push('detach'),
  }
  const transport: TerminalTransport = {
    profiles: async () => [],
    spawn: async () => {
      throw new Error('unused')
    },
    list: async () => [],
    kill: async () => {},
    attach: async (_id, h) => {
      handlers = h
      return attachment
    },
  }
  return {
    transport,
    calls,
    acks,
    resizes,
    writes,
    push: (frame: Frame) => handlers.onFrame(frame),
    output: (seq: number, data: Uint8Array) =>
      handlers.onFrame({ seq: BigInt(seq), body: { type: 'Output', data } }),
    close: () => handlers.onClose?.(),
  }
}

/** A sink whose parser finishes writes only when the test says so. */
function fakeSink() {
  const written: Uint8Array[] = []
  const pending: (() => void)[] = []
  const events: string[] = []
  const sink: TerminalSink = {
    write: (data, done) => {
      written.push(data)
      pending.push(done)
    },
    resized: (c, r) => events.push(`resized ${c}x${r}`),
    title: (t) => events.push(`title ${t}`),
    exited: (i) => events.push(`exit ${i.code}`),
  }
  return {
    sink,
    written,
    events,
    /** Parse the oldest `n` queued writes; all of them by default. */
    drain: (n = pending.length) => {
      for (let i = 0; i < n; i++) pending.shift()?.()
    },
  }
}

/** Attach, parsing the snapshot as soon as the client hands it over. */
async function attachParsing(c: TerminalClient) {
  const done = c.attach()
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    s.drain()
  }
  return done
}

let t: ReturnType<typeof fakeTransport>
let s: ReturnType<typeof fakeSink>

function client() {
  return new TerminalClient({ transport: t.transport, sessionId: 's1', sink: s.sink })
}

beforeEach(() => {
  vi.useFakeTimers()
  t = fakeTransport()
  s = fakeSink()
})
afterEach(() => vi.useRealTimers())

describe('attach', () => {
  it('writes the snapshot before any streamed frame, even one that arrived early', async () => {
    t = fakeTransport({ snapshot: bytes(3, 0x73), seq: 10 })
    const c = new TerminalClient({
      transport: {
        ...t.transport,
        // A Tauri channel can deliver a frame before the invoke's reply resolves.
        attach: async (id, h) => {
          const a = await t.transport.attach(id, h)
          t.output(10, bytes(2, 0x6f))
          return a
        },
      },
      sessionId: 's1',
      sink: s.sink,
    })
    await attachParsing(c)
    expect(s.written.map((w) => [...w])).toEqual([
      [0x73, 0x73, 0x73],
      [0x6f, 0x6f],
    ])
  })

  it('resolves only after the snapshot is parsed, so the caller fits after it, not before', async () => {
    t = fakeTransport({ snapshot: bytes(5), cols: 80, rows: 40 })
    const order: string[] = []
    const sink: TerminalSink = {
      write: (_d, done) => {
        order.push('snapshot queued')
        setTimeout(() => {
          order.push('snapshot parsed')
          done()
        }, 10)
      },
      resized: (c, r) => order.push(`resized ${c}x${r}`),
      holdFit: (hold) => order.push(hold ? 'hold fit' : 'release fit'),
    }
    const c = new TerminalClient({ transport: t.transport, sessionId: 's1', sink })
    await Promise.all([
      vi.advanceTimersByTimeAsync(10),
      c.attach().then(() => {
        // What TerminalView does next: fit, then report the fitted size.
        order.push('fit')
        c.resize(80, 12)
      }),
    ])
    await vi.advanceTimersByTimeAsync(60)
    expect(order).toEqual([
      'hold fit', // no fit to the element while the snapshot is in flight
      'resized 80x40',
      'snapshot queued',
      'snapshot parsed',
      'release fit',
      'fit',
    ])
    expect(t.resizes).toEqual([[80, 12]])
  })

  it('skips output the snapshot already covers and trims an overlap', async () => {
    t = fakeTransport({ snapshot: bytes(1), seq: 100 })
    await attachParsing(client())
    t.output(90, bytes(10)) // ends at 100: covered
    t.output(98, new Uint8Array([1, 2, 3, 4])) // 98..102, 100 is the first wanted
    expect(s.written.slice(1).map((w) => [...w])).toEqual([[3, 4]])
  })

  it('takes a resync frame whole and resumes the stream at its seq', async () => {
    await attachParsing(client())
    t.output(0, bytes(7, 0x68))
    // The host resyncs a lagging attachment with ESC c plus a snapshot whose seq
    // is the offset the stream resumes from, not the offset of its first byte.
    t.output(50, bytes(39, 0x73))
    t.output(50, bytes(11, 0x6e))
    t.output(61, bytes(6, 0x6d))
    expect(s.written.map((w) => w.length)).toEqual([7, 39, 11, 6])
    s.drain()
    expect(t.acks).toEqual([7, 39, 11, 6])
  })

  it('detaches an attachment that resolves after detach, and draws nothing from it', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const c = new TerminalClient({
      transport: {
        ...t.transport,
        attach: async (id, h) => {
          const a = await t.transport.attach(id, h)
          await gate
          return a
        },
      },
      sessionId: 's1',
      sink: s.sink,
    })
    const attached = c.attach()
    await c.detach()
    release()
    await attached.catch(() => {})
    await c.detach()
    t.output(0, bytes(4, 0x4c))
    expect(t.calls).toEqual(['detach'])
    expect(s.written).toEqual([])
  })

  it('reports an exited session', async () => {
    t = fakeTransport({ exit: { code: 3, signal: null } })
    await client().attach()
    expect(s.events).toContain('exit 3')
  })

  it('does not report the exit of a session detached while its snapshot was parsed', async () => {
    t = fakeTransport({ snapshot: bytes(5), exit: { code: 3, signal: null } })
    const c = client()
    const attached = c.attach()
    await vi.waitFor(() => expect(s.written).toHaveLength(1))
    await c.detach()
    s.drain()
    await attached
    expect(s.events).toEqual(['resized 80x24'])
  })

  it('routes the non-output frames to the sink', async () => {
    await client().attach()
    t.push({ seq: 1n, body: { type: 'Title', title: 'vim' } })
    t.push({ seq: 2n, body: { type: 'Resized', cols: 100, rows: 30 } })
    // The attach itself draws at the PTY's size first, so the snapshot is not squeezed.
    expect(s.events).toEqual(['resized 80x24', 'title vim', 'resized 100x30'])
  })

  it('tells the caller when the stream closes, but not after detach', async () => {
    const onClose = vi.fn()
    const c = new TerminalClient({ transport: t.transport, sessionId: 's1', sink: s.sink, onClose })
    await c.attach()
    t.close()
    expect(onClose).toHaveBeenCalledTimes(1)
    await c.detach()
    t.close()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('ack cadence', () => {
  it('acks each frame after its own write callback, for the frame byte count', async () => {
    await client().attach()
    t.output(0, bytes(3000))
    t.output(3000, bytes(70_000))
    expect(t.acks).toEqual([]) // received, not yet parsed
    s.drain(1)
    expect(t.acks).toEqual([3000])
    s.drain(1)
    expect(t.acks).toEqual([3000, 70_000])
  })

  it('sends no ack once detach has begun', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const c = new TerminalClient({
      transport: {
        ...t.transport,
        attach: async (id, h) => ({ ...(await t.transport.attach(id, h)), detach: () => gate }),
      },
      sessionId: 's1',
      sink: s.sink,
      instrument: true,
    })
    await c.attach()
    t.output(0, bytes(100))
    const detached = c.detach()
    s.drain() // the parser gets to the queued write while the host detaches
    release()
    await detached
    expect(t.acks).toEqual([])
    expect(c.flowStats()).toMatchObject({ frames: 1, acks: 0 })
  })

  it('does not count the snapshot toward acks', async () => {
    t = fakeTransport({ snapshot: bytes(20_000) })
    await attachParsing(client())
    s.drain()
    expect(t.acks).toEqual([])
  })
})

describe('flow stats', () => {
  it('records nothing unless instrumented', async () => {
    const c = client()
    await c.attach()
    t.output(0, bytes(100))
    s.drain()
    expect(c.flowStats()).toBeUndefined()
  })

  it('counts frames, bytes and acks, and times receipt to the parser finishing', async () => {
    const c = new TerminalClient({
      transport: t.transport,
      sessionId: 's1',
      sink: s.sink,
      instrument: true,
    })
    await c.attach()
    t.output(0, bytes(1000))
    vi.advanceTimersByTime(2)
    t.output(1000, bytes(3000))
    expect(c.flowStats()).toMatchObject({ frames: 2, bytes: 4000, acks: 0, maxInFlightBytes: 4000 })
    vi.advanceTimersByTime(10)
    s.drain()
    const stats = c.flowStats()!
    expect(stats).toMatchObject({ frames: 2, bytes: 4000, acks: 2 })
    expect(stats.maxWriteMs).toBeGreaterThanOrEqual(10)
    expect(stats.meanArrivalGapMs).toBeGreaterThanOrEqual(2)
    expect(stats.spanMs).toBeGreaterThanOrEqual(12)
    expect(stats.mibPerSecond).toBeGreaterThan(0)
  })

  it('averages the write time over the frames parsed so far, not those still queued', async () => {
    const c = new TerminalClient({
      transport: t.transport,
      sessionId: 's1',
      sink: s.sink,
      instrument: true,
    })
    await c.attach()
    t.output(0, bytes(1024))
    t.output(1024, bytes(1024 * 1024))
    vi.advanceTimersByTime(10)
    s.drain(1)
    const stats = c.flowStats()!
    expect(stats.meanWriteMs).toBe(stats.maxWriteMs)
    expect(stats.mibPerSecond).toBeCloseTo(1 / 1024 / (stats.spanMs / 1000))
  })

  it('counts a resync frame like any other', async () => {
    const c = new TerminalClient({
      transport: t.transport,
      sessionId: 's1',
      sink: s.sink,
      instrument: true,
    })
    await c.attach()
    t.output(0, bytes(7))
    t.output(50, bytes(39))
    s.drain()
    expect(c.flowStats()).toMatchObject({ frames: 2, bytes: 46, acks: 2 })
  })
})

describe('resize', () => {
  it('collapses a burst into the last size, 50 ms after the last change', async () => {
    const c = client()
    await c.attach()
    c.resize(81, 24)
    vi.advanceTimersByTime(30)
    c.resize(90, 30)
    vi.advanceTimersByTime(49)
    expect(t.resizes).toEqual([])
    vi.advanceTimersByTime(1)
    expect(t.resizes).toEqual([[90, 30]])
  })

  it('does not send the size the host already has', async () => {
    const c = client()
    await c.attach() // reply is 80x24
    c.resize(80, 24)
    vi.advanceTimersByTime(100)
    expect(t.resizes).toEqual([])
  })

  it('sends a local resize back to the old size after another attachment resized the PTY', async () => {
    const c = client()
    await c.attach() // reply is 80x24
    t.push({ seq: 1n, body: { type: 'Resized', cols: 120, rows: 40 } })
    c.resize(80, 24)
    vi.advanceTimersByTime(100)
    expect(t.resizes).toEqual([[80, 24]])
  })

  it('keeps its own newer size when the host sends one before it is reported', async () => {
    const c = client()
    await c.attach()
    c.resize(90, 30)
    // The new owner is told the size it reported last, which the view has left meanwhile.
    t.push({ seq: 1n, body: { type: 'Resized', cols: 100, rows: 40 } })
    expect(s.events).toEqual(['resized 80x24'])
    vi.advanceTimersByTime(100)
    expect(t.resizes).toEqual([[90, 30]])
    // The answer to a view that does not own the size.
    t.push({ seq: 1n, body: { type: 'Resized', cols: 100, rows: 40 } })
    expect(s.events).toEqual(['resized 80x24', 'resized 100x40'])
  })

  it.each(['answers', 'refuses'])('waits until the host %s a focus call', async (how) => {
    let settle!: () => void
    const focus = () =>
      new Promise<void>((resolve, reject) => {
        settle = how === 'answers' ? resolve : () => reject(new Error('no session s1'))
      })
    const c = new TerminalClient({
      transport: {
        ...t.transport,
        attach: async (id, h) => ({ ...(await t.transport.attach(id, h)), focus }),
      },
      sessionId: 's1',
      sink: s.sink,
    })
    await c.attach()
    // Over HTTP the focus can take longer than the debounce. A size from a view
    // that does not own the PTY yet is answered with the owner's.
    const focused = c.focus().catch(() => {})
    c.resize(120, 40)
    vi.advanceTimersByTime(100)
    expect(t.resizes).toEqual([])
    settle()
    await focused
    expect(t.resizes).toEqual([[120, 40]])
  })

  it('claims the size again when the owner’s arrives while a focus is answered', async () => {
    let settle!: () => void
    const c = new TerminalClient({
      transport: {
        ...t.transport,
        attach: async (id, h) => ({
          ...(await t.transport.attach(id, h)),
          focus: () => new Promise<void>((resolve) => (settle = resolve)),
        }),
      },
      sessionId: 's1',
      sink: { ...s.sink, claimSize: () => c.resize(120, 40) },
    })
    await c.attach()
    c.resize(120, 40)
    vi.advanceTimersByTime(50) // sent as a non-owner's
    const focused = c.focus()
    t.push({ seq: 1n, body: { type: 'Resized', cols: 80, rows: 24 } }) // the host's answer to it
    settle()
    await focused
    vi.advanceTimersByTime(50)
    expect(t.resizes).toEqual([
      [120, 40],
      [120, 40],
    ])
  })

  it('leaves the view alone when a focus is answered after detach', async () => {
    let settle!: () => void
    const claimSize = vi.fn()
    const c = new TerminalClient({
      transport: {
        ...t.transport,
        attach: async (id, h) => ({
          ...(await t.transport.attach(id, h)),
          focus: () => new Promise<void>((resolve) => (settle = resolve)),
        }),
      },
      sessionId: 's1',
      sink: { ...s.sink, claimSize },
    })
    await c.attach()
    const focused = c.focus()
    t.push({ seq: 1n, body: { type: 'Resized', cols: 80, rows: 24 } })
    await c.detach()
    settle()
    await focused
    expect(claimSize).not.toHaveBeenCalled()
  })

  it('sends one size, the last, once every overlapping focus call is answered', async () => {
    const settle: (() => void)[] = []
    const c = new TerminalClient({
      transport: {
        ...t.transport,
        attach: async (id, h) => ({
          ...(await t.transport.attach(id, h)),
          focus: () => new Promise<void>((resolve) => settle.push(resolve)),
        }),
      },
      sessionId: 's1',
      sink: s.sink,
    })
    await c.attach()
    const first = c.focus()
    const second = c.focus()
    c.resize(100, 30)
    vi.advanceTimersByTime(50)
    settle[0]!()
    await first
    expect(t.resizes).toEqual([])
    c.resize(120, 40) // still debounced when the last focus is answered
    settle[1]!()
    await second
    expect(t.resizes).toEqual([])
    vi.advanceTimersByTime(50)
    expect(t.resizes).toEqual([[120, 40]])
  })

  it('detaches the transport once however often detach is called', async () => {
    const c = client()
    await c.attach()
    await Promise.all([c.detach(), c.detach()])
    expect(t.calls.filter((x) => x === 'detach')).toHaveLength(1)
  })

  it('detaches an attachment that arrives after detach, and draws nothing from it', async () => {
    let resolveAttach!: () => void
    const gate = new Promise<void>((r) => (resolveAttach = r))
    const inner = t.transport.attach
    const transport = {
      ...t.transport,
      attach: async (...args: Parameters<typeof inner>) => {
        await gate
        return inner(...args)
      },
    }
    const c = new TerminalClient({ transport, sessionId: 's1', sink: s.sink })
    const attached = c.attach()
    await c.detach()
    resolveAttach()
    await expect(attached).rejects.toThrow('detached during attach')
    t.output(0, bytes(3))
    s.drain()
    expect(t.calls).toEqual(['detach'])
    expect(s.written).toEqual([])
    expect(t.acks).toEqual([])
  })

  it('sends nothing after detach', async () => {
    const c = client()
    await c.attach()
    c.resize(90, 30)
    await c.detach()
    vi.advanceTimersByTime(100)
    expect(t.resizes).toEqual([])
  })
})

describe('input and focus', () => {
  it('encodes a string as UTF-8 and passes bytes through', async () => {
    const c = client()
    await c.attach()
    c.input('é')
    c.input(new Uint8Array([1, 2]))
    expect(t.writes.map((w) => [...w])).toEqual([
      [0xc3, 0xa9],
      [1, 2],
    ])
  })

  it('forwards focus and detach', async () => {
    const c = client()
    await c.attach()
    await c.focus()
    await c.detach()
    expect(t.calls).toEqual(['focus', 'detach'])
  })
})
