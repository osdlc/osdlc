// `TerminalTransport` is the contract every host implements. A fake one drives the
// ack-paced `TerminalClient` the same way the Tauri and WebSocket transports do.
import {
  TerminalClient,
  type AttachHandlers,
  type SessionInfo,
  type TerminalTransport,
  type TransportAttachment,
} from '@osdlc/terminal-vue/core'
import { expect, test } from 'vitest'

const session: SessionInfo = {
  id: 's1',
  pid: 1,
  cwd: '/work',
  title: 'sh',
  cols: 80,
  rows: 24,
  exit: null,
  lastCommand: null,
  lastExit: null,
  foregroundPid: null,
  attachments: 0,
}

function fakeTransport() {
  const written: string[] = []
  let handlers: AttachHandlers | undefined
  const transport: TerminalTransport = {
    profiles: async () => [{ id: 'sh', path: '/bin/sh' }],
    spawn: async () => session,
    list: async () => [session],
    kill: async () => {},
    async attach(_id, h): Promise<TransportAttachment> {
      handlers = h
      return {
        reply: { attachmentId: 1, seq: 0, cols: 80, rows: 24, exit: null },
        snapshot: new Uint8Array(0),
        write: (data) => void written.push(new TextDecoder().decode(data)),
        resize() {},
        ack() {},
        focus: async () => {},
        detach: async () => {},
      }
    },
  }
  return { transport, written, handlers: () => handlers }
}

test('a client attaches to a transport and sends input through it', async () => {
  const host = fakeTransport()
  const output: string[] = []
  const client = new TerminalClient({
    transport: host.transport,
    sessionId: 's1',
    sink: {
      write: (data, done) => {
        output.push(new TextDecoder().decode(data))
        done()
      },
    },
  })
  await client.attach()
  client.input('ls\r')
  expect(host.written).toEqual(['ls\r'])
  expect(host.handlers()).toBeDefined()
})
