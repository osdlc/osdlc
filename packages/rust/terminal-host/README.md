# terminal-host

A PTY session host for an application that embeds a terminal. It runs shells and other programs on
pseudo-terminals, keeps each session alive when a view goes away, lets several views attach to the
same session at once, and hands each view the exact screen to start from. Output travels as
coalesced binary frames with acknowledgement-based flow control, so a `cat` of a large file does
not flood a slow client.

It is for Rust applications that put a terminal in a window or a browser tab: a desktop shell, a
web IDE, a remote-shell feature. `SessionHost` is the one set of operations; the host in this
process is `InProcessHost`. Two optional adapters carry the same operations to a client: a Tauri 2
plugin (feature `tauri`) and an axum router with a WebSocket per attachment (feature `http`).

Not for you if you only need to run a child on a PTY and read its bytes: use
[`portable-pty`](https://crates.io/crates/portable-pty), which this crate builds on. Not for you
either if you only need a terminal screen model: use
[`alacritty_terminal`](https://crates.io/crates/alacritty_terminal), which provides the default
screen model here. A crate that covers the whole job (sessions, flow control, multi-attach
snapshots, frame protocol, adapters) and not part of it was not found when this crate was written.
[`pty-session`](https://crates.io/crates/pty-session) is the nearest by name and was not compared
in depth.

Unix only (Linux and macOS): the host signals each child's process group. On other targets the
crate compiles to nothing.

## Install

```sh
cargo add terminal-host
cargo add terminal-host --features http   # the axum router
cargo add terminal-host --features tauri  # the Tauri 2 plugin
```

Neither feature is on by default. The default features and `http` build on the Rust version in
`rust-version`; the `tauri` feature needs Rust 1.92, because Tauri's gtk dependencies do.

## Quick start

```rust
use std::sync::{Arc, Mutex};

use terminal_host::{
    Delivery, Frame, FrameSink, HostConfig, InProcessHost, SessionHost, SpawnRequest,
};

/// A sink that keeps every frame; a real one hands them to a channel or a socket queue.
struct Collect(Mutex<Vec<Frame>>);

impl FrameSink for Collect {
    fn send(&self, frame: &Frame) -> Delivery {
        self.0.lock().unwrap().push(frame.clone());
        Delivery::Sent
    }
}

let host = InProcessHost::new(HostConfig::default());
let session = host.spawn(SpawnRequest::default().with_command("/bin/cat")).unwrap();

let sink = Arc::new(Collect(Mutex::new(Vec::new())));
let attached = host.attach(&session.id, sink.clone()).unwrap();
assert_eq!((attached.cols, attached.rows), (80, 24));

host.write(&session.id, Some(attached.attachment), b"hello\n").unwrap();
host.kill(&session.id, None).unwrap();
```

## Stability

The crate is 0.x. Each item has a tier. Stable items change only in a breaking release; the rest
are experimental and may change in any minor release.

| Tier | Items |
|---|---|
| Stable | `SessionHost`, `InProcessHost`, `HostConfig`, `SpawnRequest`, `SessionInfo` |
| Experimental | everything else: `frame`, `osc`, `policy`, `profile`, `screen`, `stats`, `wire`, `FrameSink`, `Delivery`, `AttachInfo`, `ExitInfo`, `HostError`, `SessionId`, `AttachmentId`, and the `http` and `ipc` modules |

The enums `HostError`, `Delivery`, `Body`, `Event` and `FrameError`, and the structs a host
returns or takes as options, are `#[non_exhaustive]`, so a variant or field can be added in a minor
release. Build a `HostConfig` or a `SpawnRequest` from its `Default` with the `with_*` methods.

The `http` feature's public signatures name `web_access::{AccessContext, Grant}`, so this crate's
major version follows `web-access`'s.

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

The attachment with the latest focus or input owns the PTY size (as tmux's `latest` setting does); before any, the
earliest does. Others store the size they report; when one takes focus, its size is applied and the
rest receive `Resized`. A non-owner reporting another size is sent `Resized` with the PTY's, so a
second window renders at the owner's size. The owner is also the flow-control primary.

### Flow control

Per attachment the host counts bytes handed to the sink (`sent`) and bytes acked. When the primary
has more than 2 MiB unacked (`PAUSE_ABOVE_UNACKED`, about 32 full frames) the reader pauses; below
512 KiB (`RESUME_BELOW_UNACKED`) it resumes. A window of 100,000 and 5,000 bytes assumes small uncoalesced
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
(`Term` buffers it, so the column is stale).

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

`tests/fixtures/frames.json` holds golden vectors, shared with clients in other languages. `hex` is the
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
capability may name `terminal:default`. `capabilities/terminal.json`
is an example: copy it into the application's own capabilities and set `windows` to the labels
of the windows that may run terminals.

### Feature `http`

`TerminalHttp::router()` returns an axum router, generic over its state so it merges into a router
that has none yet. A `TerminalHttp` is built in one of two modes.

- **Token mode**, `TerminalHttp::new(host, token)`: a loopback server with no web-access guard in
  front, for a server bound to loopback. Mint the
  token with `web_access::Token::mint()`. Checks below.
- **Guarded mode**, `TerminalHttp::guarded(host, admit)`: a server that `web-access` guards and
  shares on the local network. The guard has authenticated the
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
| `POST /api/terminal/resize`, `focus`, `ack`, `detach`, `kill`, `stats` | JSON: `{id, attachmentId, ...}`, `kill` `{id, signal?}`, `stats` `{id}` | 204, or `stats` JSON |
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

The routes exist only where a caller builds a `TerminalHttp` and mounts its router.

### Dev server

`cargo run -p terminal-host --features http --example dev_server` serves a real shell in token
mode for browser tests of a terminal client; see `examples/dev_server.rs`.

### Attach reply

One binary message: `u32` big-endian header length, a JSON header
`{attachmentId, seq, cols, rows, exit}`, then the snapshot bytes. `wire::encode_attach_reply` and
`wire::decode_attach_reply` write and read it.

### Measuring the Tauri channel

Whether a `Channel` carries a 100 MB `cat` in a macOS webview is open; it needs
a real webview, so no test runs it. Open an application that registers the plugin, then in its console:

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

- Shell-integration script injection (the OSC scan already reads the 133 and 633 marks), and
  `resolve_paths` and `open_path`.
- A `criterion` bench of the coalescer.
- A host in a separate daemon process behind the same trait.
