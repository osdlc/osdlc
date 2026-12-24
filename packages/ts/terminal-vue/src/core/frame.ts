/**
 * The binary frame codec, the TypeScript twin of `terminal-host`'s `frame.rs`.
 *
 * A frame is one type byte, a big-endian u64 `seq` and a payload; the transport
 * supplies the length (a Tauri raw message or one WebSocket binary message).
 * `seq` is a `bigint`: it is a u64 stream offset and a JS number loses bits
 * above 2^53. `tests/frame.test.ts` checks this file against the Rust crate's
 * golden vectors (`tests/fixtures/frames.json`, from `terminal-host` 0.3.3).
 */

/** Bytes before the payload: the type byte and the u64 `seq`. */
export const HEADER_LEN = 9

/** Type bytes. Server frames are 0x01..=0x0f, client frames 0x10..=0x1f. */
export const kind = {
  Output: 0x01,
  Exit: 0x02,
  Resized: 0x03,
  Title: 0x04,
  Cwd: 0x05,
  CommandStarted: 0x06,
  CommandFinished: 0x07,
  Bell: 0x08,
  Input: 0x10,
  Resize: 0x11,
  Ack: 0x12,
} as const

/** The payload of a frame: `Output` to `Bell` come from the host, `Input`, `Resize` and `Ack` from the client. */
export type FrameBody =
  | { type: 'Output'; data: Uint8Array }
  | { type: 'Exit'; code: number | null; signal: string | null }
  | { type: 'Resized'; cols: number; rows: number }
  | { type: 'Title'; title: string }
  | { type: 'Cwd'; path: string }
  | { type: 'CommandStarted' }
  | { type: 'CommandFinished'; exit: number | null }
  | { type: 'Bell' }
  | { type: 'Input'; data: Uint8Array }
  | { type: 'Resize'; cols: number; rows: number }
  | { type: 'Ack'; bytes: bigint }

/** One frame: the u64 stream offset `seq` and a typed body. */
export interface Frame {
  seq: bigint
  body: FrameBody
}

/** A frame the codec cannot read: too short, an unknown type, or a bad payload. */
export class FrameError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FrameError'
  }
}

const utf8 = new TextEncoder()
// `fatal` so a bad payload is a FrameError rather than silent U+FFFD; `ignoreBOM`
// so a leading U+FEFF stays in the text, as in the Rust codec.
const utf8Strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function text(bytes: Uint8Array, what: string): string {
  try {
    return utf8Strict.decode(bytes)
  } catch {
    throw new FrameError(`${what} is not valid UTF-8`)
  }
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function need(payload: Uint8Array, len: number, what: string): DataView {
  if (payload.length < len)
    throw new FrameError(`${what} payload is ${payload.length} bytes, needs ${len}`)
  return view(payload)
}

/** Reads one frame from a complete message. The `Output`/`Input` data aliases `bytes`. */
export function decodeFrame(bytes: Uint8Array): Frame {
  if (bytes.length < HEADER_LEN)
    throw new FrameError(`frame is ${bytes.length} bytes, needs ${HEADER_LEN}`)
  const type = bytes[0]!
  const seq = view(bytes).getBigUint64(1)
  const payload = bytes.subarray(HEADER_LEN)
  return { seq, body: decodeBody(type, payload) }
}

function decodeBody(type: number, payload: Uint8Array): FrameBody {
  switch (type) {
    case kind.Output:
      return { type: 'Output', data: payload }
    case kind.Exit: {
      const v = need(payload, 5, 'Exit')
      const flags = v.getUint8(0)
      return {
        type: 'Exit',
        code: flags & 1 ? v.getInt32(1) : null,
        signal: flags & 2 ? text(payload.subarray(5), 'Exit signal') : null,
      }
    }
    case kind.Resized:
    case kind.Resize: {
      const v = need(payload, 4, 'Resize')
      const size = { cols: v.getUint16(0), rows: v.getUint16(2) }
      return type === kind.Resized ? { type: 'Resized', ...size } : { type: 'Resize', ...size }
    }
    case kind.Title:
      return { type: 'Title', title: text(payload, 'Title') }
    case kind.Cwd:
      return { type: 'Cwd', path: text(payload, 'Cwd') }
    case kind.CommandStarted:
      return { type: 'CommandStarted' }
    case kind.CommandFinished: {
      const v = need(payload, 5, 'CommandFinished')
      return { type: 'CommandFinished', exit: v.getUint8(0) & 1 ? v.getInt32(1) : null }
    }
    case kind.Bell:
      return { type: 'Bell' }
    case kind.Input:
      return { type: 'Input', data: payload }
    case kind.Ack: {
      const v = need(payload, 8, 'Ack')
      return { type: 'Ack', bytes: v.getBigUint64(0) }
    }
    default:
      throw new FrameError(`unknown frame type 0x${type.toString(16).padStart(2, '0')}`)
  }
}

function payloadOf(body: FrameBody): { type: number; payload: Uint8Array } {
  switch (body.type) {
    case 'Output':
      return { type: kind.Output, payload: body.data }
    case 'Input':
      return { type: kind.Input, payload: body.data }
    case 'Exit': {
      const signal = body.signal === null ? new Uint8Array(0) : utf8.encode(body.signal)
      const payload = new Uint8Array(5 + signal.length)
      const v = view(payload)
      v.setUint8(0, (body.code === null ? 0 : 1) | (body.signal === null ? 0 : 2))
      v.setInt32(1, body.code ?? 0)
      payload.set(signal, 5)
      return { type: kind.Exit, payload }
    }
    case 'Resized':
    case 'Resize': {
      const payload = new Uint8Array(4)
      const v = view(payload)
      v.setUint16(0, body.cols)
      v.setUint16(2, body.rows)
      return { type: body.type === 'Resized' ? kind.Resized : kind.Resize, payload }
    }
    case 'Title':
      return { type: kind.Title, payload: utf8.encode(body.title) }
    case 'Cwd':
      return { type: kind.Cwd, payload: utf8.encode(body.path) }
    case 'CommandStarted':
      return { type: kind.CommandStarted, payload: new Uint8Array(0) }
    case 'CommandFinished': {
      const payload = new Uint8Array(5)
      const v = view(payload)
      v.setUint8(0, body.exit === null ? 0 : 1)
      v.setInt32(1, body.exit ?? 0)
      return { type: kind.CommandFinished, payload }
    }
    case 'Bell':
      return { type: kind.Bell, payload: new Uint8Array(0) }
    case 'Ack': {
      const payload = new Uint8Array(8)
      view(payload).setBigUint64(0, body.bytes)
      return { type: kind.Ack, payload }
    }
  }
}

/** The wire bytes of a frame. */
export function encodeFrame(frame: Frame): Uint8Array {
  const { type, payload } = payloadOf(frame.body)
  const out = new Uint8Array(HEADER_LEN + payload.length)
  out[0] = type
  view(out).setBigUint64(1, frame.seq)
  out.set(payload, HEADER_LEN)
  return out
}

/** A client frame (`Input`, `Resize`, `Ack`): the host reads no `seq` from it, so it is 0. */
export function clientFrame(
  body: Extract<FrameBody, { type: 'Input' | 'Resize' | 'Ack' }>,
): Uint8Array {
  return encodeFrame({ seq: 0n, body })
}

/** The attach reply's JSON header (`terminal-host`'s `wire.rs`). */
export interface AttachReply {
  attachmentId: number
  /** The stream offset the snapshot covers up to; the first `Output` starts here. */
  seq: number
  cols: number
  rows: number
  exit: { code: number | null; signal: string | null } | null
}

/** Splits an attach reply: a u32 big-endian header length, the JSON header, then the snapshot bytes. */
export function decodeAttachReply(bytes: Uint8Array): { reply: AttachReply; snapshot: Uint8Array } {
  if (bytes.length < 4) throw new FrameError('attach reply is shorter than its length prefix')
  const len = view(bytes).getUint32(0)
  if (bytes.length < 4 + len) throw new FrameError('attach reply is truncated')
  let reply: AttachReply
  try {
    reply = JSON.parse(utf8Strict.decode(bytes.subarray(4, 4 + len))) as AttachReply
  } catch {
    throw new FrameError('attach reply header is not valid JSON')
  }
  return { reply, snapshot: bytes.subarray(4 + len) }
}
