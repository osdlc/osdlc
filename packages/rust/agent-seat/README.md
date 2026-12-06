# agent-seat

Open an interactive coding-agent session where a person already works, for
Rust.

A tool that starts coding agents for a person (a task runner, a review bot,
an orchestrator) has to put each session somewhere the person can see and
answer it: a new terminal tab, a tmux session, a WezTerm pane, a VS Code
terminal. Each of those places has its own CLI or protocol. This crate gives
them one contract.

- A **host** is one place a session can open. Eleven are built in:
  `terminal`, `tmux`, `wezterm`, `cmux`, `herdr`, `herdr-app`, `orca`,
  `otty`, `vscode`, `jetbrains` and `window`.
- A **harness** is the agent CLI that runs in it: `claude`, `codex`,
  `cursor`, `pi` and `opencode` have an interactive launch.
- Every host runs any harness, so where a session opens and which agent runs
  in it are separate choices.

A host fulfils the contract in parts: open a session, run a command, send
text into an open session, find, list, focus, capture its screen, interrupt
it, close it, open a workspace. A caller asks for the part it needs with
`require_part` and gets a `HostPartMissing` error naming the host and the
part when it is missing, never a silent fallback to another host.

This is the Rust twin of the npm package
[`@osdlc/agent-seat`](https://github.com/osdlc/osdlc/tree/main/packages/ts/agent-seat),
numbered with it (0.12.0). Its README and guide describe each host, the
session ids and the send receipts; they hold here too. A shared conformance
suite checks that both give the same answers; see
[Parity with the TypeScript package](#parity-with-the-typescript-package).

**Not for:** headless agent runs whose output a program reads; use
[`osdlc-agent-call`](https://github.com/osdlc/osdlc/tree/main/packages/rust/osdlc-agent-call)
for those.

## Install

```sh
cargo add agent-seat
```

The crate is not on crates.io yet; until it is, depend on it by path or git.

## Quick start

```rust,no_run
use agent_seat::{
    FindQuery, HostName, HostRegistryOptions, SendRequest, SessionRequest, host_registry, part,
    require_part,
};

// Hosts that remember panes keep their files under <runtime_dir>/hosts/<name>.
let hosts = host_registry(HostRegistryOptions::new("/tmp/my-tool/run"));
let tmux = hosts.get(HostName::Tmux);

if tmux.available() {
    let mut req = SessionRequest::new(
        ".",
        "claude",
        "claude",
        "Summarise the open TODOs in this repository.",
        "todo review",
    );
    // Your id; later calls reach this pane by it.
    req.session_id = Some("todo-review".into());
    require_part::<part::Session>(tmux)?.session(&req)?;

    let receipt = require_part::<part::Send>(tmux)?.send(&SendRequest {
        cwd: ".".into(),
        session_id: Some("todo-review".into()),
        text: "Also check FIXME comments.".into(),
        harness: None,
    });
    // accepted, not acked: typed and submitted; tmux cannot confirm the agent read it.
    assert!(receipt.accepted);

    let query = FindQuery::session(".", "todo-review");
    let screen = require_part::<part::Capture>(tmux)?.capture(&query);
    println!("{}", screen.unwrap_or_default());
}
# Ok::<(), Box<dyn std::error::Error>>(())
```

`cargo run -p agent-seat --example hosts` lists every host with its parts
and whether it is available here, and prints the tmux argv of one request.

### Testing

Every host's options take a `runner` (a `command_seam::CommandRunner`), so a
test replaces the app with a recording fake. Hosts that sleep or read the
time take a `sleep` and a `now`. `HostRegistry::new` builds a registry from
your own hosts. The argv builders and parsers of each host (`tmux_create_argv`,
`parse_wezterm_list`, ...) are public and pure.

## Module map

The TypeScript modules map to these items. Names are snake_case; types keep
their names.

| TypeScript | Rust |
| --- | --- |
| `contract.ts` | `agent_seat::contract`, re-exported at the root: `Host` and one trait per part (`SessionPart` … `OpenWorkspacePart`), `require_part` with the `part::*` markers, `has_part`, `HostPartMissing`, `HostError` and `HostErrorKind`, `supports_platform`, `HostName`, `HOST_NAMES`, `HostPart`, `HOST_PARTS`, the request and reply types, `SESSION_ID_ENV`, `WAIT_TIMEOUT_EXIT`, `host_can_wait` |
| `harness.ts` | `agent_seat::harness`: `harness_argv`, `validate_harness`, `harness_or_null`, `harness_available`, `harness_native_send`, `with_env`, `env_prefix_line`, `command_argv`, `command_line`, `wrapper_session`, `session_via_terminal`; the claude helpers re-exported from `osdlc-agent-call` |
| `harness.ts` (codex) | `agent_seat::codex`: `find_codex_session_id`, `codex_sessions_dir`, `walk_rollout_files`, `parse_rollout_meta` and the rollout time readers |
| `hosts/*.ts` | `agent_seat::hosts::<name>`: `make_<name>_host` with its `<Name>Options`, and the host's argv builders and parsers |
| `hosts/registry.ts` | `agent_seat::hosts::registry`: `host_registry_dir`, `HostStateOptions`, `read_host_registry`, `deepest_containing` |
| `hosts/session-panes.ts` | `agent_seat::hosts::session_panes` |
| `hosts/vscode-client.ts` | `agent_seat::hosts::vscode_client`: `VscodeTransport`, `socket_transport`, `live_windows`, `window_for_cwd`, `parse_reply` |
| `open-workspace.ts` | `ensure_workspace` |
| `util.ts` | `on_path`, `pid_alive`, `session_id_slug` |
| `index.ts` (`hostRegistry`) | `host_registry`, `HostRegistry`, `HostRegistryOptions` |

`HostNameSchema` and `ClaudeSessionFlagsSchema` (zod) are serde and
`FromStr` here. The TypeScript `HostParts` interface is the set of part
traits, and a part that throws there returns `Err(HostError)` here.

## Parity with the TypeScript package

Both packages run one conformance suite, `packages/conformance/agent-seat/`
in the [osdlc/osdlc](https://github.com/osdlc/osdlc) repository: 25
sections, 775 cases. The TypeScript package writes the expected answers;
this crate's `tests/conformance.rs` runs every case and compares. It covers
the contract and the host parts of every built-in host, each host's argv
builders and parsers, the harness argv and environment rules, the derived
names, the IDE companion registries, the remembered session panes, codex's
session id, and all eleven hosts driven over a scripted app, call by call.
The suite's README lists what it leaves out.

### Not ported

- The VS Code window client that runs as a one-shot Node.js child
  (`CLIENT_SOURCE`, `clientRuntime`, `subprocessTransport`). Node.js cannot
  connect to a socket synchronously, which is why the TypeScript package
  needs it; Rust can, so `socket_transport` writes the request line to the
  window's socket (a named pipe on Windows) and reads the reply itself. The
  request and reply are the same.

### What only this crate has

- `rollout_name_time_ms_in`, `rollout_created_ms_in`, `rollout_day_dirs_in`
  and `find_codex_session_id_in` take the time zone codex's file names are
  read in. The TypeScript package reads the host's. They are hidden from the
  docs and exist for tests.
- `HostRegistry::new` and `HostRegistry::iter`, where the TypeScript
  registry is a plain object keyed by name.

### Known differences

- `pid_alive` on Windows trusts the pid (any positive pid is alive), since
  there is no signal-0 probe without `unsafe`. The IDE registry files are
  not checked for owner and mode there either, as in TypeScript.
- On Windows the VS Code request has no timeout: a window that never
  answers blocks the call.
- Text from the operating system differs: a spawn failure's detail and an
  unreadable file's message.
- JSON numbers go through `serde_json`, so a pane id the app prints as `7`
  may read back as `7.0`; the suite compares numbers by value.

## Stability

The crate stays on 0.x and is numbered with its TypeScript twin. A breaking
change ships only in a new 0.x minor release, with a CHANGELOG entry. The
items the TypeScript README calls experimental are experimental here too and
may change in any minor release: `make_vscode_host`, `make_jetbrains_host`,
`JetbrainsSettings`, `JETBRAINS_PROTOCOL`, `live_windows`,
`socket_transport` and the VS Code window types; the tmux attach helpers
(`tmux_session_name`, `tmux_id_session_name`, `tmux_attach_argv`,
`tmux_switch_client_argv`, `inside_tmux`); `host_can_wait`; and the claude
helpers re-exported from `osdlc-agent-call`.

## Platforms

Linux and macOS are supported; the crate's tests and the suite run on unix.
The crate builds on Windows, where it is untested: env overrides and hosts
that hand a terminal one command line go through Windows PowerShell, as in
TypeScript, and a session there gets no `AGENT_SEAT_SESSION_ID`. Which hosts
run where is each host's `platforms()`. The minimum supported Rust version
is 1.89.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
