# terminal-host

The Rust core of the integrated terminal ([[D-5C19-integrated-terminal]]). It owns PTY sessions for
Determined and SDF: a `SessionHost` trait, and `InProcessHost`, which runs the PTYs inside the app's
process. The Tauri plugin and the axum router are separate adapters (features `tauri` and `http`);
the daemon host comes later behind the same trait. Unix only for now.

## What a session is

Each session has three threads, plus a reaper that `kill(None)` starts.

- **Reader.** A blocking read off the PTY. It stops while reading is paused for flow control or
  while 64 KiB are already waiting for the pump.
- **Pump.** Flushes at once when nothing went out in the last 5 ms (a keystroke echo pays no
  timer), else when that window ends or at 64 KiB. Idle, it sleeps with no timer.
- **Waiter.** Reaps the child, lets the reader drain (up to 1 s, for a grandchild that keeps the PTY
  open), flushes, and sends `Exit`.

A flush feeds the screen model and the OSC scan, advances the stream offset and hands frames to
every attachment's sink. `attach` flushes under the session lock before it snapshots and records
`seq`, so no byte is lost or repeated between the snapshot and the first frame.

A program's query (device attributes, cursor position, a mode report) is answered by the view that
receives it. A query flushed while no view takes the raw frame (before the first attach, or while
every view awaits a resync) is answered by the screen model (`ScreenSnapshot::take_replies`), as
tmux does, so exactly one answer reaches a running program. Otherwise a shell stalls until a view
attaches: fish 4 waits 10 s for device attributes before its first prompt.

## Operations

| Operation | Notes |
|---|---|
| `profiles` | `$SHELL` (the default), `/etc/shells`, then well-known shells on `PATH`; first path per id wins. `HostConfig::extra_profiles` adds profiles, replacing a detected one with the same id. |
| `spawn` | A `profile` (login shell: `-l`) or a `command` + `args`, at `cols`×`rows` (80×24 when unset). `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM` from config, `LANG=en_US.UTF-8` when unset or empty; then profile env, request env, `EnvPolicy`. `SpawnPolicy` can refuse the merged argv and cwd (`check`) or the request's env (`check_env`). A profile's own args come first; the request's `args` are appended only if it `takes_args`. |
| `attach` | Returns `{attachment, snapshot, seq, cols, rows, exit}`. Frames follow on the `FrameSink`. |
| `write` | Raw stdin. `from: Some(attachment)` counts as input. |
| `resize` / `focus` | See size ownership. |
| `ack` | Bytes the client has processed since its last ack. |
| `detach`, `kill`, `list`, `stats` | `kill(None)` sends SIGHUP to the process group, then SIGKILL if the child outlives `HostConfig::sigkill_timeout` (2 s). `kill(Some(sig))` sends that signal only. Killing an exited session forgets it. Dropping the host SIGKILLs every session. |

### Size ownership

The attachment with the latest focus or input owns the PTY size (tmux `latest`); before any, the
earliest does. Others store the size they report; when one takes focus, its size is applied and the
rest receive `Resized`. A non-owner reporting another size is sent `Resized` with the PTY's, so a
second window renders at the owner's size. The owner is also the flow-control primary.

### Flow control

Per attachment the host counts bytes handed to the sink (`sent`) and bytes acked. When the primary
has more than 2 MiB unacked (`PAUSE_ABOVE_UNACKED`, about 32 full frames) the reader pauses; below
512 KiB (`RESUME_BELOW_UNACKED`) it resumes. VS Code's 100,000 / 5,000 assume small uncoalesced
messages: with 64 KiB frames that is about 1.5 frames in flight, and a `cat` ran at one ack round
trip per frame. A session with no attachment never pauses. Nor does one that `kill` asked to close
(`None`, SIGHUP, SIGINT, SIGQUIT, SIGTERM or SIGKILL) or that finished, so a child blocked on a full
PTY can exit. An attachment whose sink returns `Delivery::Lagging` drops frames until the next flush
(or, at session end, before `Exit`), which resyncs it with one `Output` frame: `ESC c` plus a fresh
snapshot, whose `seq` is where the stream resumes.

### Screen model

`ScreenSnapshot` is the seam; the default `HostConfig::screen` is `AlacrittyScreen`, a headless
`alacritty_terminal` grid with a grid-to-VT serializer. Its snapshot holds the scrollback (10,000
lines), the visible screen, the cursor, the input modes and, under a full-screen program, the
alternate screen behind `CSI ? 1049 h`. It restores the state a program relies on between redraws:
SGR pen, scroll region, tab stops, the G0..G3 charsets and the active one (G0 or G1; `Term` ignores
`ESC n`/`ESC o`), and the saved cursor. `Term` keeps the region, tab stops and active charset
private, so a second parser over the same bytes mirrors them. Not restored: a pending wrap at the
last column, origin mode, and a tab stop set inside an open `CSI ? 2026 h` synchronized update
(`Term` buffers it, so the column is stale). The spike that chose it is in
`docs/planning/tasks/T-OJR4-terminal-host-core.md`.

`cargo bench -p terminal-host --bench screen` times the PTY read rate (`cat` of 100 MB through
`portable-pty`) next to the model's feed rate over the same bytes.

## Frames

A frame is a type byte, a `u64` `seq` and a payload; the transport supplies the length. Integers
are big-endian. `Output.seq` is the stream offset of its first byte; other server frames carry the
offset at which they were observed; client frames carry 0.

| Type | Name | Direction | Payload |
|---|---|---|---|
| `0x01` | `Output` | server | raw bytes |
| `0x02` | `Exit` | server | flags (`1` code, `2` signal), `i32` code, signal text (UTF-8, the platform's `strsignal`, e.g. `Hangup`) |
| `0x03` | `Resized` | server | `u16` cols, `u16` rows |
| `0x04` | `Title` | server | UTF-8 (OSC 0, 2) |
| `0x05` | `Cwd` | server | UTF-8 path (OSC 7, 633;P;Cwd=) |
| `0x06` | `CommandStarted` | server | none (OSC 133;C, 633;C) |
| `0x07` | `CommandFinished` | server | flags (`1` has exit), `i32` exit (OSC 133;D, 633;D) |
| `0x08` | `Bell` | server | none |
| `0x10` | `Input` | client | raw bytes |
| `0x11` | `Resize` | client | `u16` cols, `u16` rows |
| `0x12` | `Ack` | client | `u64` bytes |

`tests/fixtures/frames.json` holds golden vectors, shared with the TypeScript client. `hex` is the
canonical encoding; `frame` describes it (read `seq` as a 64-bit integer, not a JS number).
Regenerate with `UPDATE_FIXTURES=1 cargo test -p terminal-host --test frames`.

## Adapters

Both adapters serve the same operations. Neither is on by default.

### Feature `tauri`

`terminal_host::ipc::init(host)` is a Tauri 2 plugin named `terminal`: `plugin:terminal|profiles`,
`spawn`, `attach`, `write`, `resize`, `focus`, `ack`, `detach`, `kill`, `list`, `stats`. Arguments
are camelCase JSON (`{id, attachmentId, cols, rows}`), except:

- **`attach`** takes `{id, channel}` (a `Channel<ArrayBuffer>`) and returns the attach reply as a
  raw response; later frames arrive on the channel as raw binary, skipping Tauri's JSON events.
- **`write`** is a raw-body invoke: the body is stdin, addressed by the `id` and optional
  `attachment` headers.

An error is the `HostError` text.

**Permissions.** `build.rs` generates `allow-<command>` per command; `permissions/default.toml`
bundles them as `terminal:default`. Keep the command list there and in `ipc::init` in step. Tauri
takes the plugin name from `links = "tauri-plugin-terminal"` and resolves permissions from the app
crate's dependency graph, so an app must list `terminal-host` in `src-tauri/Cargo.toml` before a
capability may name `terminal:default`. `capabilities/terminal.json` is the canonical capability
(`main`, `focus-*`, `surface-*`); `bun scripts/sync-tauri-capabilities.ts` copies it into every
frame-mounting app that lists the dependency, and `--check` fails on drift.

### Feature `http`

`TerminalHttp::router()` returns an axum router, generic over its state so it merges into a router
that has none yet. A `TerminalHttp` is built in one of two modes.

- **Token mode**, `TerminalHttp::new(host, token)`: a loopback server with no web-access guard in
  front (SDF's always-on loopback server, `platform-server --terminal` without a token). Mint the
  token with `web_access::Token::mint()`. Checks below.
- **Guarded mode**, `TerminalHttp::guarded(host, admit)`: the LAN web-access server (the Determined
  and SDF sharing servers, `platform-server --terminal --token`). The guard has authenticated the
  request and stored its `AccessContext` and `Grant`; no terminal token, no loopback requirement.
  Mount the router inside the host policy so the `/api/terminal/*` rule applies. A request gets 403
  unless it carries both extensions (missing means mounted without the guard), `admit(context,
  grant)` is true, and any `Origin` names the same authority as `Host`. The guard checks `Origin`
  only on mutating methods and upgrades, and lets a desktop webview's own origin upgrade; this
  check keeps every terminal request same-origin. `GET /api/terminal/token` is a 404, which tells a
  page to rely on the cookie.

| Route | Body | Reply |
|---|---|---|
| `POST /api/terminal/profiles`, `list` | none | JSON |
| `POST /api/terminal/spawn` | `SpawnRequest` JSON | `SessionInfo` |
| `POST /api/terminal/resize`, `focus`, `ack`, `detach`, `kill`, `stats` | JSON as in the decision's table: `{id, attachmentId, ...}`, `kill` `{id, signal?}`, `stats` `{id}` | 204, or `stats` JSON |
| `POST /api/terminal/write?id=&attachment=` | raw stdin bytes | 204 |
| `GET /api/terminal/attach?id=` | WebSocket upgrade | see below |
| `GET /api/terminal/token` | none, and no token needed | `{"token": ...}`; mounted only in token mode after `TerminalHttp::expose_token(origins)`; an `Origin`, when sent, must be one of `origins` exactly |

The socket is the attachment: the attach reply first, then one frame per server message; the
client sends `Input`, `Resize` and `Ack` frames. Closing it detaches. An unknown session is a 404
before the upgrade.

In token mode every request must pass these checks, in order, before any handler runs.

1. The peer address is loopback, else 403. A server must be made with
   `into_make_service_with_connect_info::<SocketAddr>()`; a request with no peer address is refused.
2. `Host` is `localhost`, `127.0.0.1`, `[::1]` or `tauri.localhost`, else 403 (DNS rebinding).
3. An `Origin`, when present, passes `web_access::is_local_origin`, else 403.
4. The per-boot token is in the `x-terminal-token` header or, on `attach` only, the `token` query
   parameter (a browser WebSocket cannot set headers), compared in constant time, else 401.

`GET /api/terminal/token`, when exposed, passes checks 1 to 3 and needs no token.

The routes exist only where a caller builds a `TerminalHttp`. Determined's `http_app` takes
`Option<TerminalRoutes>`: its in-app web-access server passes guarded mode, `platform-server`
either. SDF's `desktop_app` (the sharing server) takes guarded mode, its loopback
`desktop_app_guarded` token mode, and its headless `serve.rs` none. Tests fail if Determined's LAN
path mounts token mode or SDF's `serve.rs` names the terminal.

### Dev server

`cargo run -p terminal-host --features http --example dev_server` serves a real shell in token
mode for `packages/ts/terminal`'s Playwright specs; see `examples/dev_server.rs`.

### Attach reply

One binary message: `u32` big-endian header length, a JSON header
`{attachmentId, seq, cols, rows, exit}`, then the snapshot bytes. `wire::encode_attach_reply` and
`wire::decode_attach_reply` write and read it.

### Measuring the Tauri channel

Whether a `Channel` carries a 100 MB `cat` in WKWebView is the decision's open question; it needs
a real webview, so no test runs it. Open an app that registers the plugin, then in its console:

```js
const { invoke, Channel } = window.__TAURI__.core
const ch = new Channel(); let bytes = 0, t0 = 0
ch.onmessage = (b) => { if (!t0) t0 = performance.now(); bytes += b.byteLength - 9 /* header */ }
const s = await invoke('plugin:terminal|spawn', { request: { command: '/bin/cat',
  args: ['/path/to/100MB-file'], cols: 120, rows: 40 } })
await invoke('plugin:terminal|attach', { id: s.id, channel: ch })
// then ack each frame once processed: invoke('plugin:terminal|ack', {id, attachmentId, bytes: frameBytes})
```

Compare `bytes / (performance.now() - t0)` with `pty_read` from the screen bench, and watch
`plugin:terminal|stats` for pauses. If the channel stalls or drops frames, the fallback is the
loopback WebSocket on desktop too.

## Not in this crate yet

- Shell-integration script injection (the OSC scan already reads the 133 and 633 marks),
  `resolve_paths` and `open_path`: [[T-SEGF-terminal-links-shell-integration]].
- The `criterion` bench of the coalescer.
- The daemon host.
