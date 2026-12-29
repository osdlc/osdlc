# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.5.0] - 2026-12-28

### Changed

- **Breaking:** the `http` feature takes `AccessContext` and `Grant` from
  `web-access` 0.8. An app that uses both crates moves to 0.8 with this version.

### Added

- `TerminalHttp::on_activity` tells an app of each session started and each view opened or closed
  over HTTP, with the peer address, and `TerminalHttp::attachments` lists the open views, so a
  desktop app can show who is attached and end it.

## [0.4.0] - 2026-12-25

### Changed

- **Breaking:** the `http` feature takes `AccessContext` and `Grant` from
  `web-access` 0.7. An app that uses both crates moves to 0.7 with this version.

- Behind a `web-access` server with `ServeOptions::tls`, a request's `Origin`
  must be `https://`, and one without a port matches port 443.

### Fixed

- A spawn whose folder is not a directory starts in the host's default folder,
  when the spawn policy allows that one too, and is refused otherwise. It used
  to start in the child's `HOME`, which the request can set, without a check.
- `CwdAllowlist` refuses a folder that cannot be resolved, such as one whose
  real path is too long to name.

## [0.3.5](https://github.com/osdlc/osdlc/compare/terminal-host/v0.3.4...terminal-host/v0.3.5) - 2026-12-24

### Other

- Merge pull request #1553: fix/terminal-host-screen-and-session-bugs
- views reattach to the right screen, and a blocked write no longer stalls a session

## [0.3.4](https://github.com/osdlc/osdlc/compare/terminal-host/v0.3.3...terminal-host/v0.3.4) - 2026-12-24

### Other

- Merge remote-tracking branch 'origin/main' into chore/release-holds
- *(rust)* let CI release terminal-host and idle-guard
- Merge remote-tracking branch 'origin/main' into claude/project-thread-c17mzq
- fix races in two host tests

## [0.3.3] - 2026-12-20

First public release. A PTY session host for an application's integrated terminal: sessions over
`portable-pty`, coalesced binary frames, acknowledgement-based flow control, several attachments per
session with atomic screen snapshots, an OSC scan, and shell profile detection, with optional Tauri
2 and axum adapters.

### Added

- Unix only (Linux and macOS): on other targets the crate compiles to nothing.
- `SessionHost` and `InProcessHost`: spawn, attach, write, resize, focus, ack, detach, kill, list
  and stats.
- A binary frame codec with golden test vectors.
- A headless screen model (`AlacrittyScreen`) with a serializer, so a view that attaches later sees
  the exact screen, scrollback and alternate screen.
- Feature `tauri`: the `plugin:terminal|<op>` plugin with a binary output channel and a generated
  `terminal:default` permission.
- Feature `http`: an axum router at `/api/terminal/<op>` with a binary WebSocket per attachment, in
  token mode and in guarded mode behind a web-access guard.
- `HostConfig::default_cwd`: where a session starts when the request names no directory.
- A `dev_server` example, a loopback shell for browser tests.

### Changed

- Public API for the first release: `HostError`, `Delivery`, `Body`, `Event`, `FrameError`,
  `HostConfig`, `SpawnRequest`, `SessionInfo`, `AttachInfo`, `ExitInfo`, `Stats` and `AttachReply`
  are `#[non_exhaustive]`; `HostConfig` and `SpawnRequest` take `with_*` builder methods;
  `SessionId` and `AttachmentId` keep their value private (`SessionId::as_str`, `From<&str>`,
  `AttachmentId::new` and `get`); the coalescing constants and `AlacrittyScreen`'s module are no
  longer public. Only `SessionHost`, `InProcessHost`, `HostConfig`, `SpawnRequest` and
  `SessionInfo` are stable; the rest is experimental.
- `TERM_PROGRAM` defaults to `terminal-host`.
- A kill signals the process group through `rustix`, so the crate has no `unsafe` code. A kill now sends only named signals: signal 0 and real-time signal numbers are ignored.
- The guarded router checks a WebSocket `Origin` against the public host, so a terminal behind a
  TLS-terminating proxy attaches.

### Fixed

- The screen model's replies to queries flushed at the child's exit are dropped; an attach after the
  exit no longer writes them to the PTY.
- A snapshot taken while a full-screen program runs no longer changes the screen model.
- Tab stops, soft-wrapped rows, titles and `OSC 633;P` paths are kept correct across split reads.
- A synchronized update left open ends at the first output or snapshot after its timeout.
- A lagging view gets its resync before the `Exit` frame.
- A session no longer stalls when the shell asks a question before a view attaches.
- A spawn with no size starts at 80x24.
- A kill releases a reader parked by flow control.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.3.2] - 2026-11-20 (unpublished)

#### Fixed

- Withdrawing a grant closes its terminal at once.

### [0.3.1] - 2026-11-19 (unpublished)

#### Changed

- The terminal follows the web-access guard and public host.

### [0.3.0] - 2026-11-10 (unpublished)

#### Changed

- Breaking: the token is a well-formed `web_access::Token`.

### [0.2.2] - 2026-11-08 (unpublished)

#### Fixed

- The screen model, OSC parsing and exit flow stay correct across split input, snapshots and session
  end.

### [0.2.1] - 2026-11-07 (unpublished)

#### Added

- Support for an opt-in remote shell for a hosted owner (policy hooks, `default_cwd`).

### [0.2.0] - 2026-10-31 (unpublished)

#### Changed

- Breaking: an attachment is told the session ended exactly once; `exit` is set only once the
  session has finished.

### [0.1.4] - 2026-10-28 (unpublished)

#### Fixed

- Queries no view received are answered; a spawn with no size starts at 80x24.

### [0.1.3] - 2026-10-28 (unpublished)

#### Added

- Guarded mode for routes behind the web-access guard.

### [0.1.2] - 2026-10-27 (unpublished)

#### Fixed

- Flow-control window sized for 64 KiB frames, with an ack per frame; first output after idle is
  flushed at once.

### [0.1.1] - 2026-10-27 (unpublished)

#### Added

- Snapshots restore the pen, scroll region, tab stops, charsets and saved cursor.

### [0.1.0] - 2026-10-27 (unpublished)

#### Added

- The session host, frame codec, flow control, multi-attach, screen model, and the Tauri and HTTP
  adapters.
