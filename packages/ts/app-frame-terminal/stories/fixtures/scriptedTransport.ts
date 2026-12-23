import type {
  AttachHandlers,
  TerminalTransport,
  TransportAttachment,
} from '@osdlc/terminal-vue/core'

const enc = new TextEncoder()

const BANNER = [
  '\x1b[1mscripted terminal\x1b[0m  (a fake shell, no PTY behind it)',
  '',
  '\x1b[2mdim\x1b[0m \x1b[1mbold\x1b[0m \x1b[3mitalic\x1b[0m \x1b[4munderline\x1b[0m',
  [30, 31, 32, 33, 34, 35, 36, 37].map((c) => `\x1b[${c}m ${c} \x1b[0m`).join(''),
  [90, 91, 92, 93, 94, 95, 96, 97].map((c) => `\x1b[${c}m ${c} \x1b[0m`).join(''),
  '\x1b[7m reverse \x1b[0m  café  日本語  ✓',
  '',
].join('\r\n')

/**
 * A transport with no host behind it: attaching shows a banner, and typed
 * input is echoed back as a shell would (`\r` becomes `\r\n`, then a prompt).
 * For stories that need a view and a client but no PTY.
 */
export function scriptedTransport(): TerminalTransport {
  return {
    profiles: async () => [],
    list: async () => [],
    kill: async () => {},
    spawn: async () => {
      throw new Error('the scripted transport spawns nothing')
    },
    async attach(_id: string, handlers: AttachHandlers): Promise<TransportAttachment> {
      let seq = 0n
      const emit = (text: string) => {
        const data = enc.encode(text)
        handlers.onFrame({ seq, body: { type: 'Output', data } })
        seq += BigInt(data.length)
      }
      return {
        reply: { attachmentId: 1, seq: 0, cols: 100, rows: 24, exit: null },
        snapshot: enc.encode(`${BANNER}\r\n$ `),
        write(data) {
          const text = new TextDecoder().decode(data).replace(/\r/g, '\r\n$ ')
          queueMicrotask(() => emit(text))
        },
        resize() {},
        ack() {},
        focus: async () => {},
        detach: async () => {},
      }
    },
  }
}
