// Service keys the terminal module shares. Layer utils are auto-imported, so
// another module writes `inject: [TerminalServiceKey]` or `ctx.use(TerminalServiceKey)`.
// `defineServiceKey` is the frame's own (auto-imported); minting the key here keeps
// one object as the identity every module sees.
import type { TerminalTransport } from '@osdlc/terminal-vue/core'
import type { TerminalService } from '@osdlc/terminal-vue/module'

/** The terminal module's `TerminalService`. */
export const TerminalServiceKey = defineServiceKey<TerminalService>('terminal.service')

/**
 * The host connection: Tauri IPC on the desktop, a WebSocket in a browser (the
 * loopback dev server, or the page's own origin behind web access). A host may
 * provide its own; the terminal module waits for one.
 */
export const TerminalTransportKey = defineServiceKey<TerminalTransport>('terminal.transport')
