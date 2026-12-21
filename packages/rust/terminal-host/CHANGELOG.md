# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `HostConfig::default_cwd`: where a session starts when the request names no cwd, ahead of
  `$HOME`. Unset by default.
- Consumer note (`platform-server --terminal`, no changelog of its own): every terminal session now
  starts without `PLATFORM_TOKEN`, `PLATFORM_ADMIN_TOKEN` and `FOLDER_SYNC_TOKEN` in its
  environment, with or without `--allow-remote-shell`. An intentional hygiene change; the cwd
  default (`HostConfig::default_cwd` = the vault) applies only with `--allow-remote-shell`.
- The guarded router checks a WebSocket `Origin` with `web_access::origin_matches_public_host` on a
  request marked `web_access::PublicHost`, so a terminal behind a TLS-terminating proxy attaches.

### Fixed

- The screen model's replies to queries in the output flushed at the child's exit (DA, DSR) are
  dropped; an attach after the exit no longer writes them to the PTY
  ([#4687](https://github.com/sksizer/dev/issues/4687)).
- A snapshot taken while a full-screen program runs no longer changes the screen model. It used to
  rebuild the alternate screen by replaying bytes through the live parser, so a sequence or UTF-8
  character split across reads, an open synchronized update, a shifted charset or origin mode
  corrupted the model for every later attach.
- A tab stop set or cleared by a sequence split across reads lands on the right column when the
  later read holds no escape byte.
- A soft-wrapped row followed by a blank row keeps its rows in the snapshot.
- A synchronized update (`CSI ? 2026 h`) left open now ends at the first output or snapshot after
  its 150 ms timeout, so the model and its query answers no longer freeze until 2 MiB of output
  arrive. There is no timer: an idle session stays frozen until the next output or snapshot.
- Titles and OSC 633;P paths keep text after a `;`.
- A view lagging when the session ends gets its resync before the `Exit` frame, so it sees the final
  output.
- An exit while flow control has the reader paused ends the pause in `stats`, and a later ack no
  longer starts a new one.
- An attach that lands while a session drains after its child exits is told of the exit once. It
  used to get `AttachInfo.exit` and later an `Exit` frame (with output possibly in between), so a
  client saw `exited` twice. `AttachInfo.exit` and `SessionInfo.exit` are now set only when the
  session has finished, so exactly one of `exit` or an `Exit` frame ends an attachment.
  A `list` taken while a dead child's output drains (up to one second) therefore reports
  `exit: None`; a client that reattaches then gets the `Exit` frame.
- A session no longer stalls when the shell asks a question before a view attaches. The screen model
  answers queries no view received (device attributes, cursor position, mode reports), so fish's
  first prompt no longer waits out its 10 s device-attributes timeout.
- A spawn with no size starts at 80×24 instead of 2×2.
- A non-owner attachment that reports a size other than the PTY's is sent `Resized` with the PTY's
  size, so a second window joining a session renders at the owner's size.
- Killing a session whose reader was parked by flow control no longer hangs: a kill releases the
  reader, so a child blocked writing to a full PTY can exit.
- `Session::resize` stores an attachment's size only after the PTY accepts it; a failed resize
  leaves the previous size.

### Added

- `http::TerminalHttp::guarded(host, admit)`: a second mode for routes mounted behind the web-access
  guard. It needs the guard's `AccessContext` and `Grant` extensions (403 without), the caller's
  `admit(context, grant)`, and an `Origin`, when sent, that matches `Host` (the WebSocket upgrade is
  a GET the guard's own Origin check skips). No terminal token, no loopback requirement, no
  `?token=` on `attach`, and `GET /api/terminal/token` is a 404. `web_access::origin_matches_host`
  backs the Origin check.
- `SpawnPolicy::check_env`: a default-allow hook that sees the request's own `env`, which `check`
  cannot (it is merged into the child afterwards). Runs with `check` on every spawn; a refusal is
  `HostError::Refused`.
- `SessionHost` and `InProcessHost`: PTY sessions with a coalescing pump, ack flow control,
  multi-attach with atomic snapshot and `seq`, size ownership, OSC 7/133/633 scan, profile detection
  and spawn policies.
- The binary frame codec and its golden vectors.
- `AlacrittyScreen`, the default screen model: an `alacritty_terminal` grid with a grid-to-VT
  serializer that restores scrollback, the alternate screen, the cursor, input modes, the SGR pen,
  the scroll region, tab stops, charsets and the saved cursor on reattach,
  and a `criterion` bench against the PTY read rate.
- Feature `tauri`: the `plugin:terminal|<op>` Tauri plugin (`ipc::init`) for every `SessionHost`
  operation, output as raw binary frames on a `Channel`, input as a raw-body invoke, and the
  `terminal:default` permission generated by the build script. `capabilities/terminal.json` is the
  canonical capability, synced into each app that depends on the crate.
- Feature `http`: `http::TerminalHttp`, an axum router at `/api/terminal/<op>` with a binary
  WebSocket per attachment. Each request must come from a loopback peer with a local `Host` and
  `Origin` and the per-boot token. The router exists only where a caller builds it.
- `wire`: the attach reply (JSON header plus raw snapshot) both adapters return.
