// The binary frame codec: one type byte, a big-endian u64 `seq` and a payload.
import {
  FrameError,
  HEADER_LEN,
  clientFrame,
  decodeAttachReply,
  decodeFrame,
  encodeFrame,
  kind,
} from '@osdlc/terminal-vue/core'
import { expect, test } from 'vitest'

test('a frame round-trips and keeps every bit of its u64 seq', () => {
  const bytes = encodeFrame({
    seq: 0x0102030405060708n,
    body: { type: 'Output', data: new TextEncoder().encode('hi\r\n') },
  })
  expect(bytes[0]).toBe(kind.Output)
  expect(bytes.length).toBe(HEADER_LEN + 4)

  const frame = decodeFrame(bytes)
  expect(frame.seq).toBe(0x0102030405060708n)
  expect(frame.body).toMatchObject({ type: 'Output' })
})

test('a client frame carries seq 0', () => {
  const ack = clientFrame({ type: 'Ack', bytes: 5000n })
  expect(decodeFrame(ack)).toMatchObject({ seq: 0n, body: { type: 'Ack', bytes: 5000n } })
})

test('a message shorter than the header is a FrameError', () => {
  expect(() => decodeFrame(new Uint8Array(HEADER_LEN - 1))).toThrow(FrameError)
})

test('an attach reply is a length-prefixed JSON header followed by the snapshot', () => {
  const json = new TextEncoder().encode(
    JSON.stringify({ attachmentId: 7, seq: 42, cols: 80, rows: 24, exit: null }),
  )
  const raw = new Uint8Array(4 + json.length + 2)
  new DataView(raw.buffer).setUint32(0, json.length)
  raw.set(json, 4)
  raw.set([0x1b, 0x63], 4 + json.length)

  const { reply, snapshot } = decodeAttachReply(raw)
  expect(reply.attachmentId).toBe(7)
  expect([...snapshot]).toEqual([0x1b, 0x63])
})
