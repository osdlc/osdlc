import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  FrameError,
  clientFrame,
  decodeAttachReply,
  decodeFrame,
  encodeFrame,
  type FrameBody,
} from '../src/core/frame.ts'

// The `terminal-host` crate's golden vectors, copied from version 0.3.3 (see
// tests/fixtures/README.md): `hex` is canonical, `frame` describes it.
const fixtures = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures/frames.json'), 'utf8'),
) as { name: string; frame: { seq: number; body: Record<string, unknown> }; hex: string }[]

const fromHex = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16))
const toHex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

/** The fixture's body with `data` hex turned into bytes, to compare with a decoded body. */
function expectedBody(body: Record<string, unknown>): FrameBody {
  if ('data' in body) return { ...body, data: fromHex(body.data as string) } as FrameBody
  // A u64 is a bigint here; the JSON number is exact for the small values fixtures use.
  if (body.type === 'Ack') return { ...body, bytes: BigInt(body.bytes as number) } as FrameBody
  return body as FrameBody
}

describe('frame codec against the golden vectors', () => {
  it('reads the fixture file', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(15)
  })

  for (const fixture of fixtures) {
    it(`decodes ${fixture.name}`, () => {
      const frame = decodeFrame(fromHex(fixture.hex))
      // JSON parsed `seq` as a double; the same rounding applies to the bigint.
      expect(Number(frame.seq)).toBe(fixture.frame.seq)
      expect(frame.body).toEqual(expectedBody(fixture.frame.body))
    })

    it(`encodes ${fixture.name} byte for byte`, () => {
      const decoded = decodeFrame(fromHex(fixture.hex))
      expect(toHex(encodeFrame(decoded))).toBe(fixture.hex)
    })
  }

  it('keeps every bit of a u64 seq', () => {
    const frame = decodeFrame(fromHex('010102030405060708'))
    expect(frame.seq).toBe(0x0102030405060708n)
  })
})

describe('frame errors', () => {
  it('refuses a message shorter than the header', () => {
    expect(() => decodeFrame(new Uint8Array(8))).toThrow(FrameError)
  })

  it('refuses an unknown type', () => {
    expect(() => decodeFrame(fromHex('ff0000000000000000'))).toThrow(/unknown frame type 0xff/)
  })

  it('refuses a short fixed payload', () => {
    expect(() => decodeFrame(fromHex('03000000000000000700'))).toThrow(FrameError)
    expect(() => decodeFrame(fromHex('12000000000000000000'))).toThrow(FrameError)
  })

  it('keeps a leading U+FEFF of a text payload, as the Rust codec does', () => {
    const body = { type: 'Cwd', path: '\uFEFF/work' } as const
    expect(decodeFrame(encodeFrame({ seq: 0n, body })).body).toEqual(body)
  })

  it('refuses invalid UTF-8 text', () => {
    expect(() => decodeFrame(fromHex('0400000000000000ffff'))).toThrow(/UTF-8/)
  })
})

describe('client frames', () => {
  it('carry seq 0', () => {
    expect(toHex(clientFrame({ type: 'Input', data: fromHex('6c730d') }))).toBe(
      '1000000000000000006c730d',
    )
    expect(toHex(clientFrame({ type: 'Resize', cols: 80, rows: 24 }))).toBe(
      '11000000000000000000500018',
    )
    expect(toHex(clientFrame({ type: 'Ack', bytes: 5000n }))).toBe(
      '1200000000000000000000000000001388',
    )
  })
})

describe('attach reply', () => {
  const header = JSON.stringify({ attachmentId: 7, seq: 42, cols: 80, rows: 24, exit: null })
  const json = new TextEncoder().encode(header)

  function reply(snapshot: number[]): Uint8Array {
    const out = new Uint8Array(4 + json.length + snapshot.length)
    new DataView(out.buffer).setUint32(0, json.length)
    out.set(json, 4)
    out.set(snapshot, 4 + json.length)
    return out
  }

  it('splits the header from the snapshot untouched', () => {
    const { reply: r, snapshot } = decodeAttachReply(reply([0x1b, 0x63, 0, 255]))
    expect(r).toEqual({ attachmentId: 7, seq: 42, cols: 80, rows: 24, exit: null })
    expect([...snapshot]).toEqual([0x1b, 0x63, 0, 255])
  })

  it('refuses a truncated reply', () => {
    expect(() => decodeAttachReply(new Uint8Array([0, 0, 0]))).toThrow(FrameError)
    expect(() => decodeAttachReply(new Uint8Array([0, 0, 0, 9, 0x7b]))).toThrow(FrameError)
  })
})
