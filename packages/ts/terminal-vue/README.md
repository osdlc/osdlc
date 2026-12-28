# @osdlc/terminal-vue

A Vue 3 front end for a **PTY terminal session host**: the binary frame codec, Tauri and WebSocket
transports, an ack-paced client, an xterm 6 view and a `<TerminalView>` component. It draws a
session that a host process (such as the Rust `terminal-host` crate) owns, and gives the host the
keystrokes back.

Use it when your application embeds a real shell (a desktop app on Tauri, or a web page served by
the host) and you want the client half. It gives you these features:

- Output that a slow renderer can push back on.
- Reattach to a running session by id.
- Several windows on one session.
- A theme that follows your page.

Do not use it for:

- a fake terminal that runs commands you implement in JavaScript (see `vue-web-terminal`),
- a bare WebSocket attach to a process (`@xterm/addon-attach` is enough),
- the host side of a PTY (use `node-pty`, or the `terminal-host` crate).

## Install

```sh
npm install @osdlc/terminal-vue vue
```

Vue 3.5.2 or later is a peer dependency. The package is ESM only and ships compiled JavaScript with
declarations. It targets evergreen browsers and Tauri webviews; `core` and `module` import no Vue,
and the build tooling needs Node 22 or later. The xterm packages are regular dependencies.

Import the styles once, which include xterm's own, and either the default tokens or your own
mapping:

```ts
import '@osdlc/terminal-vue/style.css'
import '@osdlc/terminal-vue/tokens.css' // or map --terminal-* onto your own tokens
```

| Entry | Contents |
|---|---|
| `@osdlc/terminal-vue/core` | Imports no Vue. The frame codec, the transports, the client, the xterm view, the theme, the keyboard policy and the settings store. |
| `@osdlc/terminal-vue/module` | The terminal frame module's Vue-free half: `createTerminalModule`, the controller, `TerminalService` and detach. It talks to a host application frame through structural types. |
| `@osdlc/terminal-vue/view` | `<TerminalView>`. |

## Core

```ts
import {
  TerminalClient,
  connectBrowserTransport,
  createTauriTransport,
  createTerminalView,
  isTauri,
  observeTheme,
  readTerminalTheme,
} from '@osdlc/terminal-vue/core'
import '@osdlc/terminal-vue/style.css'

const transport = isTauri()
  ? createTauriTransport({ invoke, Channel }) // both from '@tauri-apps/api/core'
  : await connectBrowserTransport(window.location.origin)
const { id } = await transport.spawn({ profile: 'zsh', cols: 120, rows: 40 })

const view = await createTerminalView(element, { theme: readTerminalTheme(element) })
observeTheme(() => view.setTheme(readTerminalTheme(element))) // returns the unsubscribe
const client = new TerminalClient({ transport, sessionId: id, sink: view })
view.onData((data) => client.input(data))
view.onBinary((data) => client.input(data)) // mouse reports
view.onResize(({ cols, rows }) => client.resize(cols, rows))
await client.attach()
view.fit() // attach draws at the PTY's size; go back to the element's
```

- **Frame codec.** One type byte, a big-endian u64 `seq` (a `bigint`) and a payload. The tests decode
  and re-encode every golden vector in `tests/fixtures/frames.json`.
- **Transports.** One `TerminalTransport` interface. `createTauriTransport` invokes
  `plugin:terminal|<op>`, receives frames on a `Channel` as raw `ArrayBuffer`s and writes stdin as a
  raw-body invoke, chained so keystrokes keep their order. `createWsTransport(baseUrl, token?)`
  posts JSON to `/api/terminal/<op>` and attaches over a binary WebSocket. With a `token` it goes in
  the header or, on the socket, the query (token mode). Without one nothing is sent but the page's
  same-origin cookies, which both a `fetch` and a WebSocket handshake carry (cookie mode).
- **Browser transport selection.** `connectBrowserTransport(origin)` asks
  `GET <origin>/api/terminal/token`: a 200 is token mode (a loopback dev server), held in memory by
  `lazyTransport`, which fetches a new token after a 401 (a host restart); a 404 is cookie mode (a
  guarded host: a web-access cookie authenticates, there is no terminal token); anything else is an
  error. `fetchTerminalToken` and `lazyTransport` are exported for hosts that wire token mode by hand.
- **Client.** `attach` writes the snapshot, then the stream. A frame that arrives before the attach
  reply (a Tauri channel can do that) waits behind the snapshot. Resizes collapse into the last one
  after 50 ms, and a size the host already has is not sent. The ack goes out from inside xterm's
  write callback, once per frame and for that frame's byte count, so a slow parser holds the host's
  `cat` back.
- **View.** `createTerminalView` resolves once xterm has loaded; xterm is imported on first use, so
  importing the package never touches the DOM. The view uses xterm 6 with the WebGL addon, and uses
  the DOM renderer after a context loss. A hidden view (`setVisible(false)`) releases its WebGL
  context and takes one back when it is shown. Fit follows a
  `ResizeObserver`, one fit per frame; the first waits until the element has held one size for two
  frames, so a panel that is still opening never gives the PTY a sliver. The view loads the search, unicode 11, web links, clipboard and image addons.
  A link opens on a cmd or ctrl click, or on any click with `linkActivation: 'click'`; an OSC 8
  hyperlink also asks first, because its text can hide its address. `keyHandler` is the seam for the keyboard policy.
- **Metrics** (`view.metrics()`). Keydown to echo painted (p50, p95), parse time per write, bytes
  parsed, the active renderer and the page's live WebGL contexts.
- **Theme.** `readTerminalTheme` builds the xterm theme and `observeTheme` says when to read it again;
  `<TerminalView>` does both by itself. Background, foreground and cursor come from `--terminal-background`,
  `--terminal-foreground` and `--terminal-cursor`, so a theme change restyles every terminal. The 16
  ANSI colours are a fixed pair (VS Code dark, One Light) picked by the ground's luminance (dark
  without a background token that xterm can read, since its own ground is black): programs
  depend on `ESC[31m` being red.

### A Tauri host

The package does not import `@tauri-apps/api`. Your app installs it and passes the two functions the
transport needs:

```ts
import { Channel, invoke } from '@tauri-apps/api/core'
import { createTauriTransport, isTauri } from '@osdlc/terminal-vue/core'

if (isTauri()) {
  const transport = createTauriTransport({ invoke, Channel })
}
```

`isTauri()` reads the `__TAURI_INTERNALS__` window global. The Rust side registers the
`plugin:terminal|<op>` commands (`terminal-host` with its `tauri` feature).

### A browser host

A page served by (or proxied to) a `terminal-host` HTTP router needs only `core`:

```ts
import { connectBrowserTransport } from '@osdlc/terminal-vue/core'

const transport = await connectBrowserTransport(window.location.origin)
```

## `<TerminalView>`

```vue
<script setup lang="ts">
import { TerminalView } from '@osdlc/terminal-vue/view'
import '@osdlc/terminal-vue/style.css'
import '@osdlc/terminal-vue/tokens.css'
</script>

<template>
  <TerminalView :transport="transport" :session-id="id" :visible="active" show-hud />
</template>
```

Props: `transport`, `sessionId`, `visible`, `gpu`, `fontSize`, `fontFamily`, `scrollback`,
`cursorBlink`, `macOptionIsMeta`, `linkActivation`, `keyHandler`, `showHud`, `instrument`. Events:
`ready`, `exit`, `title`, `cwd`, `error`, `focus`. It re-themes from the tokens when `<html>`'s
theme attributes change or the system switches between light and dark. `defineExpose` gives `view`, `client`, `metrics` (a ref of `ViewMetrics`:
the performance HUD's data) and `retheme`. `show-hud` draws renderer, echo p95 and mean parse time
in the corner.

### Theming

`<TerminalView>` and the xterm theme read these custom properties. Without `tokens.css` the view still
renders, as light text on xterm's own black ground. `tokens.css` gives a neutral light and dark default; a host with a
design system maps them onto its own tokens instead.

| Variable | Used for |
|---|---|
| `--terminal-background` | The terminal ground; its luminance picks the dark or light ANSI palette. |
| `--terminal-foreground` | Text colour. |
| `--terminal-cursor` | The cursor; the selection is the cursor colour at 30% alpha. |
| `--terminal-font-mono` | The performance HUD's font. |
| `--terminal-hud-foreground` | The HUD's values. |
| `--terminal-hud-muted` | The HUD's labels. |
| `--terminal-hud-background` | The HUD's background. |
| `--terminal-hud-border` | The HUD's border. |
| `--terminal-hud-radius` | The HUD's corner radius. |

## The module

`createTerminalModule` returns a plain manifest for a host application frame that has a module
registry, commands, settings sections and service keys. The host supplies a `TerminalFrameHost`
(the slice of its frame the module uses; structurally typed, so the frame's own types are assignable
to it), the panel and settings components, and per-device storage. The module provides a
`TerminalService` that other modules use to open, drive and find terminals. The components that draw
the panel (tabs and splits) are the host's: the package gives the controller they subscribe to.

Settings and the layout are stored per device under `osdlc.terminal.settings.v1` and
`osdlc.terminal.layout.v1:<window>`. A store reads the earlier `sdlc.terminal.*` keys when the new
one holds nothing, and writes the new key from then on.

## When a shell exits

The `closeOnExit` setting says what its pane does:

| Setting | A shell that exits with code 0 | Any other end |
|---|---|---|
| `onCleanExit` (default) | The pane closes. | The pane stays and says how the shell ended. |
| `always` | The pane closes. | The pane closes. |
| `never` | The pane stays and says so. | The pane stays and says so. |

A pane that closes goes the way Kill sends it: its neighbour takes the space, a tab with no pane left
goes on the reopen stack, and the host forgets the session. A panel that draws `<TerminalView>` itself
passes the view's `exit` event to `controller.sessionExited`, which applies the setting and resolves
to whether the pane closed. When it did not, that panel writes the line saying how the shell ended;
`@osdlc/app-frame-terminal` does so.

## Detach and dock

Two instances can leave the main window: the whole panel and one tab. The state that travels is the
layout only (`module/detach.ts`); a session is never in it, so the shell stays in the host and the new
window attaches to the same id. The new window reports `detached` only once its sessions are
attached, and only then does the source stop drawing them (after 3 s it reports anyway, so a stuck
attach shows an empty or late terminal in the new window; the shells stay in the host).

The `detachedClose` setting says what closing a detached window (not the dock button) does:

| Setting | Frame policy | Then |
|---|---|---|
| `redock` (default) | `dock` | The layout returns to the main window. |
| `background` | `close` | The main window's panel drops what the window held. The sessions keep running, to reattach. |
| `kill` | `close` | The main window's panel drops what the window held, and the module ends those sessions. |

The close policy runs in the main window, so `background` and `kill` apply only while it is open. If
the window died before it could serialize its layout, `kill` has no session ids: it logs a warning
and ends nothing.

**Multi-attach.** A session can be drawn in two windows. The attachment with the latest focus or
input owns the PTY size. Another attachment draws at that size from the `Resized` frame, and the host
sends one to a non-owner that reports a different size. A view that took focus or typed after
following another attachment refits first, so the host applies its own element's size. A follower
never reports the size it was told, only its own fitted size; when the owner leaves, the host applies
the next owner's reported size and tells it.

## Keyboard

While a terminal has focus, a chord goes to the app only when its command is in the skip-shell set
(the palette, pane toggles, settings, the frame's peer-tab commands and every `terminal.*` command);
every other chord goes to the shell. The `commandsToSkipShell` setting adds ids to the set or, with
a `-` prefix, removes them (`terminal.*` matches a prefix); `sendKeybindingsToShell` narrows the set
to the palette. `shell.closeTab` is in the default set on macOS only: Cmd+W closes the tab, but on
Linux and Windows Ctrl+W reaches the shell (delete word). Add `shell.closeTab` to
`commandsToSkipShell` there to give it to the app.

`mod` is Cmd on macOS and Ctrl elsewhere, where Ctrl chords are the shell's readline keys. So the
defaults differ by platform: on macOS the splits answer both iTerm2, Ghostty and Warp's chord and
VS Code's, and the rest follow VS Code. Where the frame lets a person change shortcuts, the terminal
follows the changed ones:

| Command | macOS | Linux, Windows |
|---|---|---|
| `terminal.toggle` | `` ctrl+` `` | `` ctrl+` `` |
| `terminal.split` (right) | `cmd+d`, `cmd+\` | `ctrl+shift+5` |
| `terminal.splitDown` | `cmd+shift+d`, `cmd+shift+\` | no chord: `ctrl+d` is the shell's end of input |
| `terminal.clear` | `cmd+k` | no chord: `ctrl+k` stays the shell's kill-line |
| `terminal.find` | `cmd+f` | `ctrl+f`, as in VS Code |
| copy, paste | `cmd+c`, `cmd+v` (the browser's own) | `ctrl+shift+c`, `ctrl+shift+v` |

`ctrl+shift+c` is always consumed on Linux and Windows: it copies when text is selected and does
nothing otherwise, because xterm would send it as `\x03`, an interrupt. `ctrl+f` on Linux and
Windows takes the shell's forward-char from a focused terminal, because `terminal.*` is in the
default skip set. To give it back, add `-terminal.find` to `commandsToSkipShell`.

## Stability

The package is below 1.0, and a minor release may break a stable export; each such break is listed
in the CHANGELOG under "Breaking". The stable exports are the frame codec (`encodeFrame`,
`decodeFrame`, `clientFrame`, `decodeAttachReply`, `Frame`, `FrameBody`, `FrameError`,
`AttachReply`, `HEADER_LEN`, `kind`) and the `TerminalTransport` contract with its types
(`TransportAttachment`, `AttachHandlers`, `Profile`, `SpawnRequest`, `SessionInfo`, `ExitInfo`).
Everything else is experimental, and any release may change or remove it.

The experimental exports of `@osdlc/terminal-vue/core`:

- `createTauriTransport`
- `isTauri`
- `TauriApi`
- `TauriTransportOptions`
- `createWsTransport`
- `TerminalHttpError`
- `WsTransportOptions`
- `connectBrowserTransport`
- `fetchTerminalToken`
- `lazyTransport`
- `BrowserTransportOptions`
- `FetchLike`
- `TerminalClient`
- `TerminalClientOptions`
- `TerminalSink`
- `DEFAULT_FONT_FAMILY`
- `createTerminalView`
- `TerminalViewHandle`
- `TerminalViewOptions`
- `FlowStats`
- `RendererKind`
- `ViewMetrics`
- `observeTheme`
- `readTerminalTheme`
- `resolveToken`
- `DEFAULT_COMMANDS_TO_SKIP_SHELL`
- `PALETTE_COMMANDS`
- `isSkipShell`
- `platformChord`
- `routeChord`
- `ChordCommand`
- `ChordRoute`
- `KeyPolicyConfig`
- `PlatformChordAction`
- `RouteInput`
- `createKeyHandler`
- `KeyHandlerDeps`
- `layout`
- `DEFAULT_SETTINGS`
- `createSettingsStore`
- `normalizeSettings`
- `SETTINGS_STORAGE_KEY`
- `CloseOnExit`
- `DetachedClose`
- `LinkActivation`
- `SettingsStore`
- `TerminalSettings`

The experimental exports of `@osdlc/terminal-vue/module`:

- `TERMINAL_FOCUS_KEY`
- `TERMINAL_MODULE_ID`
- `TERMINAL_PANEL_ID`
- `TERMINAL_SETTINGS_TOPIC`
- `createTerminalModule`
- `HostCommand`
- `OpenInTerminalTarget`
- `ServiceKeyLike`
- `TerminalDetachHost`
- `TerminalFrameHost`
- `TerminalModuleContext`
- `TerminalModuleManifest`
- `TerminalModuleOptions`
- `TerminalServiceKeys`
- `createTerminalController`
- `LAYOUT_STORAGE_PREFIX`
- `TerminalController`
- `setTerminalRuntime`
- `useTerminalRuntime`
- `framePolicy`
- `layoutFromParams`
- `tabInstanceKey`
- `FrameClosePolicy`
- `OpenTerminalOptions`
- `OpenedTerminal`
- `DidOpenEvent`
- `TerminalService`

The experimental exports of `@osdlc/terminal-vue/view`:

- `TerminalView`

A test compares these lists with the `@experimental` tags in the source.

## Alternatives

- [`@xterm/addon-attach`](https://www.npmjs.com/package/@xterm/addon-attach): attaches xterm to a
  WebSocket. It has no ack flow control, no binary frame codec, no Tauri transport and no layout.
- [`vue-web-terminal`](https://www.npmjs.com/package/vue-web-terminal): a simulated command line, not
  a PTY client.
- [`tauri-pty`](https://www.npmjs.com/package/tauri-pty): a PTY plugin for Tauri with its own
  protocol; it does not share this package's host contract.

## Development

```sh
pnpm install
pnpm --filter @osdlc/terminal-vue test
pnpm --filter @osdlc/terminal-vue build
```

The tests run on Vitest in jsdom. xterm cannot draw there, so the view is tested against injected
fakes. `tests/fixtures/frames.json` is copied from the `terminal-host` crate (see
`tests/fixtures/README.md`).

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
