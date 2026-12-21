# @sdlc/terminal

The frontend of the integrated terminal ([[D-5C19-integrated-terminal]]). It draws a
`terminal-host` session with xterm.js 6.0 and talks to the host over Tauri IPC on desktop or a
WebSocket in a browser: the loopback dev server, or the app's own origin behind web access
([[D-9UR1-admin-web-access-and-the-terminal]]). Source-shipped, like the other packages here.

| Entry | Contents |
|---|---|
| `@sdlc/terminal/core` | Imports no Vue (`tests/noVue.test.ts` holds that). The frame codec, the transports, the client, the xterm view, the theme, the keyboard policy and the settings store. |
| `@sdlc/terminal/module` | The terminal frame module's Vue-free half (T-AVJA): `createTerminalModule`, the controller, `TerminalService` and detach. |
| `@sdlc/terminal/view` | `<TerminalView>` for a host that does not extend the layer. |
| `@sdlc/terminal` | A Nuxt layer: `<TerminalView>` (`app/components/`) and the terminal frame module (`app/plugins/terminal.client.ts`). |

Out of scope here: links to files and entities, and shell-integration marks (T-SEGF).

## Core

```ts
import {
  TerminalClient,
  connectBrowserTransport,
  createTauriTransport,
  createTerminalView,
  createWsTransport,
  isTauri,
} from '@sdlc/terminal/core'

const transport = isTauri()
  ? createTauriTransport()
  : await connectBrowserTransport(window.location.origin) // or createWsTransport(baseUrl, token)
const { id } = await transport.spawn({ profile: 'zsh', cols: 120, rows: 40 })

const view = createTerminalView(element)
const client = new TerminalClient({ transport, sessionId: id, sink: view })
view.onData((data) => client.input(data))
view.onResize(({ cols, rows }) => client.resize(cols, rows))
await client.attach()
```

- **Frame codec** (`frame.ts`). One type byte, a big-endian u64 `seq` (a `bigint`) and a payload.
  `tests/frame.test.ts` decodes and re-encodes every vector in
  `packages/rust/terminal-host/tests/fixtures/frames.json`.
- **Transports.** One `TerminalTransport` interface. `createTauriTransport()` invokes
  `plugin:terminal|<op>`, receives frames on a `Channel` as raw `ArrayBuffer`s and writes stdin as a
  raw-body invoke, chained so keystrokes keep their order. `createWsTransport(baseUrl, token?)`
  posts JSON to `/api/terminal/<op>` and attaches over a binary WebSocket. With a `token` it goes in
  the header or, on the socket, the query (token mode). Without one nothing is sent but the page's
  same-origin cookies, which both a `fetch` and a WebSocket handshake carry (cookie mode).
- **Browser transport selection** (`browser-transport.ts`). `connectBrowserTransport(origin)` asks
  `GET <origin>/api/terminal/token`: a 200 is token mode (the dev server, SDF's loopback server),
  held in memory by `lazyTransport`, which fetches a new token after a 401 (a host restart); a 404
  is cookie mode (a guarded host: the web-access cookie authenticates, there is no terminal token);
  anything else is an error. `fetchTerminalToken` and `lazyTransport` are exported for hosts that
  wire the token mode by hand.
- **Client.** `attach` writes the snapshot, then the stream. A frame that arrives before the attach
  reply (a Tauri channel can do that) waits behind the snapshot. Resizes collapse into the last one
  after 50 ms, and a size the host already has is not sent. The ack goes out from inside xterm's
  write callback, once per frame and for that frame's byte count, so a slow parser holds the host's
  `cat` back.
- **View.** xterm 6.0 with the WebGL addon, and the DOM renderer after a context loss. A hidden view
  (`setVisible(false)`) releases its WebGL context and takes one back when shown. Fit follows a
  `ResizeObserver`, one fit per frame. Search, unicode 11, web links, clipboard and image addons are
  loaded. `keyHandler` is the seam for the keyboard policy.
- **Metrics** (`view.metrics()`). Keydown to echo painted (p50, p95), parse time per write, bytes
  parsed, the active renderer and the page's live WebGL contexts.
- **Theme** (`theme.ts`). Background, foreground, cursor and selection come from `--d-bg-stage`,
  `--d-text-primary` and `--d-accent`, so a theme change restyles every terminal. The 16 ANSI
  colours are a fixed pair (VS Code dark, One Light) picked by the ground's luminance: programs
  depend on `ESC[31m` being red.

## `<TerminalView>`

```vue
<TerminalView :transport="transport" :session-id="id" :visible="active" show-hud />
```

Props: `transport`, `sessionId`, `visible`, `gpu`, `fontSize`, `fontFamily`, `scrollback`,
`cursorBlink`, `macOptionIsMeta`, `linkActivation`, `keyHandler`, `showHud`, `instrument`. Events:
`ready`, `exit`, `title`, `cwd`, `error`, `focus`. It re-themes from the tokens when `<html>`'s
theme attributes change (`observeTheme` in `src/core/theme.ts`). `defineExpose` gives `view`,
`client`, `metrics` (a ref of `ViewMetrics`: the performance HUD's data) and `retheme`. `show-hud`
draws renderer, echo p95 and mean parse time in the corner.

## Detach and dock

The panel is a detachable frame (`D-4EII`, "Detachable frames"). Two instances can leave the main
window: the whole panel (`view.terminal.panel.main`) and one tab (`view.terminal.panel.<tabId>`, the
"move tab" button or `terminal.detachTab`). The state is the layout only (`module/detach.ts`); a
session is never in it, so the shell stays in the host and the new window attaches to the same id.
The new window reports `detached` only once its sessions are attached, and only then does the
source stop drawing them (after 3 s it reports anyway, so a stuck attach shows an empty or late
terminal in the new window; the shells stay in the host). The button and `terminal.detachTab` share
one check: neither is offered in a detached window, and moving the last tab still drawn moves the
whole panel, so no empty panel is left behind.

`terminal.detachedClose` says what closing a detached window (not the dock button) does:

| Setting | Frame policy | Then |
|---|---|---|
| `redock` (default) | `dock` | The layout returns to the main window. |
| `background` | `close` | The main window's panel drops what the window held. The sessions keep running and are listed under "Background" in the panel, to reattach. |
| `kill` | `close` | The main window's panel drops what the window held, and the module ends those sessions. |

While the whole panel is out, a terminal opened in the main window (`Terminal: New Terminal`, the
service) is drawn nowhere; when the panel docks or its window closes, the main window's panel keeps
it, after the returning tabs.

The close policy runs in the main window, so `background` and `kill` apply only while it is open
(a detached window outlives the main window; closing it then leaves its sessions running). The
setting is read once per close. If the window died before it could serialize its layout, `kill`
has no session ids: it logs a warning and ends nothing.

**Multi-attach.** A session can be drawn in two windows. The attachment with the latest focus or
input owns the PTY size. Another attachment draws at that size from the `Resized` frame, and
the host sends one to a non-owner that reports a different size. A view that took focus or typed
after following another attachment refits first, so the host applies its own element's size. A
follower never reports the size it was told, only its own fitted size; when the owner leaves, the
host applies the next owner's reported size and tells it, so it leaves the old owner's size without
a focus.

**Web access.** The Nuxt plugin (`app/plugins/terminal.client.ts`) picks the transport in order:
Tauri IPC; `window.__TERMINAL_DEV` (the loopback dev server, honoured only for a loopback URL);
otherwise, when the frame's `can('terminal')` holds, `connectBrowserTransport` for
`window.location.origin`. The module declares `requiresPermissions: ['terminal']` and stamps the
same permission on its commands, settings section and context-menu rows, so a viewer without it sees
no panel, commands or settings. `terminal` is granted by an admin web link or, with a `--token`, to
a Full grant on loopback; a Full link from the LAN does not get it. Detaching a tab opens a
same-origin popup that shares the cookie and attaches through the same transport. The Playwright
spec `solutions/determined/tests/ui/terminal/terminal.e2e.ts` runs this end to end
(`--terminal --token`); screenshots are in
[`docs/screenshots/web-terminal/`](docs/screenshots/web-terminal/). Stories that register the module
grant the permission with `provideAccess`.

**Tauri.** The `terminal:default` capability covers `main`, `focus-*` and `surface-*`
(`packages/rust/terminal-host/capabilities/terminal.json`), which includes the detached windows'
labels. The browser path is tested end to end; the desktop windows are not run in CI.

## Keyboard

While a terminal has focus, a chord goes to the app only when its command is in the skip-shell set
(the palette, pane toggles, settings, the frame's peer-tab commands and every `terminal.*` command);
every other chord goes to the shell. The peer-tab commands act on the terminal tabs drawn in this
window, as they do on the notes strip: next and previous, move left and right, close (kills the
tab's shells) and reopen (a new shell in the closed tab's last directory, with its title; the last
20 closed tabs, for this session). The module registers the tabs as a frame tab source while the
host passes `tabSource`. The strip also takes a close button, a middle click to close, drag to
reorder and a tab menu (close, close others, move left and right). The `commandsToSkipShell` setting
adds ids to the set or, with a `-` prefix, removes them (`terminal.*` matches a prefix);
`sendKeybindingsToShell` narrows the set to the palette. `shell.closeTab` is in the default set on
macOS only: Cmd+W closes the tab, but on Linux and Windows Ctrl+W reaches the shell (delete word).
Add `shell.closeTab` to `commandsToSkipShell` there to give it to the app.

`mod` is Cmd on macOS and Ctrl elsewhere, where Ctrl chords are the shell's readline keys. So the
defaults differ by platform: the splits follow iTerm2, Ghostty and Warp on macOS, and the rest
follow VS Code:

| Command | macOS | Linux, Windows |
|---|---|---|
| `terminal.toggle` | `` ctrl+` `` | `` ctrl+` `` |
| `terminal.split` (right) | `cmd+d` | `ctrl+shift+5` |
| `terminal.splitDown` | `cmd+shift+d` | no chord: `ctrl+d` is the shell's end of input |
| `terminal.clear` | `cmd+k` | no chord: `ctrl+k` stays the shell's kill-line |
| `terminal.find` | `cmd+f` | `ctrl+f`, as in VS Code |
| copy, paste | `cmd+c`, `cmd+v` (the browser's own) | `ctrl+shift+c`, `ctrl+shift+v` |

`ctrl+shift+c` is always consumed on Linux and Windows: it copies when text is selected and does
nothing otherwise, because xterm would send it as `\x03`, an interrupt.

`ctrl+f` on Linux and Windows takes the shell's forward-char from a focused terminal, because
`terminal.*` is in the default skip set. To give it back, add `-terminal.find` to
`commandsToSkipShell`.

## Harness

Storybook (`bun run storybook`, port 14746) has `terminal/TerminalView`: `Scripted` (a fake shell,
follows the theme toolbar), `TwentyTabs`, `Live` and `Bench`; `terminal/Module`: `InFrame` and
`InFrameDesktop`; and `terminal/Detach`: `Main` and `Detached`. The specs in `tests-stories/` run on
host Chromium against the static build (`bun run storybook:build` first) and are not in CI's moon
run, which has no browser.

| Command | Runs |
|---|---|
| `bun run storybook:e2e` | `echo.e2e.ts`: a real shell echoes typed input, a reload reattaches by id, `stty size` matches the view, WebGL then DOM after a forced context loss. `tabs.e2e.ts`: 20 tabs hold one WebGL context. `module.e2e.ts`: the module in the frame's registry and panel region. `detach.e2e.ts`: detach, dock, multi-attach and the `detachedClose` policies. `tabParity.e2e.ts`: move, close and reopen terminal tabs; with `TAB_PARITY_SHOTS=1` it writes `docs/screenshots/tab-parity/`. |
| `bun run storybook:perf` | `echo.perf.ts` (echo p95, long tasks), `cat.perf.ts` (a 100 MB `cat`), `parse-rate.perf.ts` (xterm.js parse rate). Records to `test-results/story-perf.json`; `PW_PERF_ASSERT=1` asserts the budgets. |

The specs that need a shell start `packages/rust/terminal-host/examples/dev_server.rs` (cargo,
feature `http`). It binds `127.0.0.1` on a free port, prints `{"port":N,"token":"..."}` on stdout
and serves a real shell through the crate's own router, so the loopback-peer, local-`Host`,
local-`Origin` and token checks all apply. The one addition is CORS for local origins, because the
page is served from another local port. It exits when its stdin closes.

Perf knobs: `TERMINAL_GPU=0` keeps the DOM renderer for the `cat` run; `TERMINAL_REAL_GPU=1` runs
full Chromium on the machine's GPU (`--use-angle=metal`) instead of Playwright's default headless
shell, whose WebGL is SwiftShader, a CPU rasteriser.

## xterm.js parse rate (T-5EK1 AC-4b)

`bench/logLines.ts` builds the same fixture as `terminal-host`'s `benches/screen.rs`: about 100 MB
of colored log lines, line for line, written with `\r\n` as the PTY would have rewritten them
(100,903,724 bytes), fed in 64 KiB chunks. `tests/logLines.test.ts` pins the line format to the Rust
format string. `parse-rate.perf.ts` times xterm.js 6.0 parsing it in headless Chromium 151 (the
first write to the last write's callback; chunk generation is outside the span; a window of 16
chunks in flight, because xterm refuses an unbounded queue). Median of three runs, 80x24, 10,000
lines of scrollback, Apple M4, 2026-10-27.

| Parser | MiB/s | Rust model ÷ xterm.js |
|---|---|---|
| xterm.js, no renderer (`Terminal` not opened) | 86.9 | 1.77 |
| xterm.js, opened with the DOM renderer | 73.5 | 2.09 |
| Rust `alacritty_feed`, 153.6 MiB/s (the task's M4 baseline) | 153.6 | 1 |
| Rust `alacritty_feed`, re-run on this machine during the same session | 111.8 | 1.29 and 1.52 |

The machine was busy during the runs (load average 11 to 15), which is why the Rust rate re-ran at
111.8 rather than 153.6. **The Rust screen model parses 1.8 times as fast as xterm.js with no
renderer attached (2.1 times with the DOM renderer), against the 2x the decision wants.** The
decision's own criterion is on the no-renderer comparison, so the gap is 1.77x against 2x, and it
should be reported rather than hidden. The three runs of each mode agree to within 3%.

## End-to-end numbers

A real shell behind `dev_server`, the `Live` story, a 1440x900 viewport, 2026-10-27, one run each on
a machine at load average 2 to 5. Echo is 120 keystrokes 40 ms apart. "Before" is the host with the
5 ms timer on every echo and the 100,000-byte window; "after" has the leading-edge flush, one ack
per frame and the 2 MiB / 512 KiB window.

| Run | Echo p50 | Echo p95 (budget 16 ms) | 100 MB `cat` | Longest long task (budget 50 ms) |
|---|---|---|---|---|
| Before: headless shell, WebGL on SwiftShader | 8.4 ms | 22.8 ms | 81 s | 391 ms (262 long tasks) |
| Before: full Chromium on the GPU | 8.4 ms | 19.1 ms | 10.1 s (9.5 MiB/s) | none |
| After: headless shell, WebGL on SwiftShader | 2.9 ms | 18.8 ms | 21.8 s (4.4 MiB/s) | none |
| After: full Chromium on the GPU (`TERMINAL_REAL_GPU=1`) | 1.9 ms | 15.4 ms | 8.0 s (11.9 MiB/s) | none |
| Throughput fix (T-6T9W): full Chromium on the GPU | not re-run | not re-run | 2.0 s (46.6 to 47.1 MiB/s) | none |
| Throughput fix (T-6T9W): DOM renderer (`TERMINAL_GPU=0`) | not re-run | not re-run | 2.0 s (47.1 MiB/s) | none |

- The leading-edge flush removed the 5 ms timer from the echo path: p50 fell from 8.4 ms to 1.9 ms
  (2.9 ms on SwiftShader). On the GPU p95 is 15.4 ms, inside the 16 ms budget; on SwiftShader it is
  18.8 ms, still over. The span runs from keydown to the animation frame after the echo was parsed,
  so it includes waiting for the next 60 Hz frame.
- The wider window did **not** lift `cat` throughput much (9.5 to 11.9 MiB/s on the GPU), and the
  cause was not in the browser or the transport. The dev profile builds dependencies at
  `opt-level = 0`, and `alacritty_terminal` and the `vte` scan run on every PTY byte, so a debug
  `dev_server` took 8.2 s for 96 MiB (11.8 MiB/s) with a bare WebSocket client that acks at once.
  The same host built `--release` took 1.3 s (75.8 MiB/s). T-6T9W sets `opt-level = 3` for
  `terminal-host`, `alacritty_terminal` and `vte` in the workspace's dev profile, which puts the
  debug host at 58 to 65 MiB/s and the browser spec at 46.6 to 47.1 MiB/s (GPU) and 47.1 MiB/s
  (DOM), against 10.5 and 9.5 MiB/s with the same spec and the same browser before. The earlier
  hypotheses (ack round trips, WebSocket delivery, the frame loop) were wrong: after the fix at
  most 130 KiB is ever in flight against the 2 MiB window, so flow control never engages, and
  frames arrive 1.2 ms apart (host-bound) and parse in 0.65 ms each.
- Headless Chromium's default software WebGL stays at 4.4 MiB/s with or without the fix: SwiftShader
  rasterises on the CPU and each write takes 27 ms to finish. That is the renderer, so the perf
  spec's budget on throughput applies to `TERMINAL_REAL_GPU=1` or `TERMINAL_GPU=0`.
- The per-stage numbers come from `TerminalClient`'s opt-in `instrument` option (`flowStats()`):
  frames, bytes, acks, the most bytes in flight, the mean and maximum time from a frame arriving to
  xterm's write callback, the mean gap between arrivals, and the span and rate. The `Live` story
  turns it on and the cat spec records it (`cat.flow*`, `cat.meanWriteMs`, `cat.maxInFlightKiB`).
