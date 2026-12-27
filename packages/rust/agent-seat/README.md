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
it, change its title, show its progress, close it, open a workspace. A caller asks for the part it needs with
`require_part` and gets a `HostPartMissing` error naming the host and the
part when it is missing, never a silent fallback to another host.

This is the Rust twin of the npm package
[`@osdlc/agent-seat`](https://github.com/osdlc/osdlc/tree/main/packages/ts/agent-seat),
numbered with it (0.16). Its README and guide describe each host, the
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

### Why focus did nothing

`focus` returns a bool. `try_focus` brings the session forward and says why
when it could not, and `check_focus` asks the same without moving anything
on screen:

```rust,no_run
use agent_seat::{
    FindQuery, FocusFailureKind, HostName, HostRegistryOptions, check_focus, host_registry,
    try_focus,
};

let hosts = host_registry(HostRegistryOptions::new("/tmp/my-tool/run"));
let tmux = hosts.get(HostName::Tmux);
let query = FindQuery::session("/work/repo", "todo-review");
let _can = check_focus(tmux, &query); // nothing moves
if let Err(why) = try_focus(tmux, &query) {
    // NotFound, HostUnavailable, Unsupported or Failed
    if why.kind == FocusFailureKind::NotFound {
        println!("not open: {}", why.message);
    }
}
```

A `FocusFailure` has the `@osdlc/result` shape: a `kind` to branch on, a
`message` for the person and, where the host printed something, a `detail`.
Both functions work on every host: one with no `focus` part answers
`Unsupported`. The built-in hosts back them with the optional parts
`FocusResultPart` and `CanFocusPart`; a host of your own gets all three
focus parts from one `FocusAttempt` impl.

On `orca`, `herdr-app`, `tmux` and `wezterm`, each session from `find` and
`list` also has a `title`: what the host shows for it now, after any rename,
not the title it was opened with. `RetitlePart` changes it, on `orca` and
`tmux`. A request's `name` is fixed instead: `tmux` names the session after
it, and later parts still find the session by its `session_id`.

### Harness processes nobody opened here

`list` shows a host's panes. A harness a person started in a plain terminal
is in no host's listing, and a pane can hold a harness the host did not
start. `list_harness_processes` reads the machine's process table and
returns every harness process: Claude Code, Codex, Cursor's agent, OpenCode
and Pi.

```rust,no_run
use agent_seat::{
    HostName, HostRegistryOptions, ListHarnessProcessesOptions, host_registry,
    list_harness_processes,
};

let hosts = host_registry(HostRegistryOptions::new("/tmp/my-tool/run"));
let listing = list_harness_processes(
    &[hosts.get(HostName::Tmux), hosts.get(HostName::Orca)],
    &ListHarnessProcessesOptions::default(),
);
for p in &listing.processes {
    println!("{} {} {:?} {:?} {:?}", p.harness, p.pid, p.cwd, p.conversation_id, p.host);
}
```

Each process has its `harness`, `pid`, working folder, terminal, the
harness's own `conversation_id` where it can be read, and the `session_id`
it was opened for when this crate opened it. A process that runs in a pane
one of the hosts lists also has that `host` and the pane's `handle`, and each
listed session has the `processes` in its pane. A process with no `host` is
one no host shows. It only reads (`ps`, and `lsof` on macOS): nothing here
sends to or closes a process. macOS and Linux; experimental. The TypeScript
guide's "Harness processes" page describes how a process is placed in a pane.

To find your own sessions again after a restart, set variables of your own in
`SessionRequest::env` and ask for them back with `env_keys`. They come from
the same read as `session_id`:

```rust,no_run
use agent_seat::{ListHarnessProcessesOptions, list_harness_processes};

let listing = list_harness_processes(
    &[],
    &ListHarnessProcessesOptions {
        env_keys: Some(vec!["TOOL_WORK_ID".into(), "TOOL_ROLE".into()]),
        ..Default::default()
    },
);
for p in &listing.processes {
    let work = p.env.as_ref().and_then(|env| env.get("TOOL_WORK_ID"));
    println!("{} {work:?}", p.pid);
}
```

A variable the process does not have is absent from `env`, and `env` is empty
when the environment could not be read. A harness started from inside another
one inherits its variables, so two processes can carry the same values. On
macOS, text shaped like `NAME=` after a space inside another value is read as
a variable of its own, so a tag is a hint there, not proof. Only names made of
letters, digits and `_`, not starting with a digit, are found: a variable with
any other name is read as part of the value before it, so a returned value can
hold another variable's, a secret included.

The table and the details are two reads. A process that exits between them,
or whose pid goes to another program, is still listed, with `tty` and
`session_id` `None`. `ListHarnessProcessesOptions::timeout_ms` is how long
one `ps` or `lsof` call may take (15 seconds by default).

### Testing

A host's options take the `runner` it calls its app through (a
`command_seam::CommandRunner`), so a test replaces the app with a recording
fake. `terminal` takes a `stream_runner` and `vscode` a `transport`, and
`herdr-app` takes an `app_runner` too. Hosts that sleep or read the
time take a `sleep` and a `now`. `HostRegistry::new` builds a registry from
your own hosts. The argv builders and parsers of each host (`tmux_create_argv`,
`parse_wezterm_list`, ...) are public and pure.

## Module map

The TypeScript modules map to these items. Names are snake_case; types keep
their names.

| TypeScript | Rust |
| --- | --- |
| `contract.ts` | `agent_seat::contract`, re-exported at the root: `Host` and one trait per part (`SessionPart` … `OpenWorkspacePart`), `require_part` with the `part::*` markers, `has_part`, `HostPartMissing`, `HostError` and `HostErrorKind`, `supports_platform`, `HostName`, `HOST_NAMES`, `HostPart`, `HOST_PARTS`, the request and reply types, `SESSION_ID_ENV`, `WAIT_TIMEOUT_EXIT`, `host_can_wait`; `try_focus`, `check_focus`, `FocusFailure`, `FocusFailureKind`, `FocusResult` and `FocusAttempt` (for `focusParts` and `notFocused`); `HarnessProcess` |
| `processes.ts` | `list_harness_processes`, `HarnessProcessListing`, `ListHarnessProcessesOptions` |
| `harness.ts`, `command-line.ts`, `harness-id.ts` | `agent_seat::harness`: `harness_argv`, `validate_harness`, `harness_or_null`, `harness_available`, `harness_native_send`, `with_env`, `env_prefix_line`, `command_argv`, `command_line`, `wrapper_session`, `session_via_terminal`; the claude helpers re-exported from `osdlc-agent-call` |
| `harness.ts` (codex) | `agent_seat::codex`: `find_codex_session_id`, `codex_sessions_dir`, `walk_rollout_files`, `parse_rollout_meta` and the rollout time readers |
| `hosts/*.ts` | `agent_seat::hosts::<name>`: `make_<name>_host` with its `<Name>Options`, and the host's argv builders and parsers |
| `hosts/orca-argv.ts`, `hosts/herdr-app-argv.ts` | `agent_seat::hosts::orca` and `agent_seat::hosts::herdr_app`: the builders and parsers stay in the host's module |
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
in the [osdlc/osdlc](https://github.com/osdlc/osdlc) repository: 26
sections, 970 cases. The TypeScript package writes the expected answers;
this crate's `tests/conformance.rs` runs every case and compares. It covers
the contract and the host parts of every built-in host, each host's argv
builders and parsers, the harness argv and environment rules, the derived
names, the IDE companion registries, the remembered session panes, codex's
session id, all eleven hosts driven over a scripted app, call by call, with
the reasons focus gives, and the process listing over a scripted `ps` and
`lsof`.
The suite's README lists what it leaves out.

### Not ported

- The VS Code window client that runs as a one-shot Node.js child
  (`CLIENT_SOURCE`, `clientRuntime`, `subprocessTransport`). Node.js cannot
  connect to a socket synchronously, which is why the TypeScript package
  needs it; Rust can, so `socket_transport` writes the request line to the
  window's socket (a named pipe on Windows) and reads the reply itself. The
  request and reply are the same.
- `listHarnessProcessesAsync`: call `list_harness_processes` on a thread.
- The listing's `allowExec`, which runs a program called `agent` to tell
  Cursor's CLI from Grok Build. Here such a process is listed only when its
  command line names Cursor's install folder.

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
  not checked for owner and mode there either, as in TypeScript. A VS Code
  request returns at its time limit there too, but the thread that reads the
  pipe stays until the window answers or closes it.
- Text from the operating system differs: a spawn failure's detail and an
  unreadable file's message.
- `list_harness_processes` takes the hosts as its first argument, where the
  TypeScript options carry them. A host's `list` that throws is caught there;
  a Rust part returns its listing and is not caught.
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
helpers re-exported from `osdlc-agent-call`; and the process listing
(`list_harness_processes`, `HarnessProcess`, `HarnessProcessListing`,
`ListHarnessProcessesOptions`), which has placed a process in a host's pane
on macOS only and reads a file Claude Code does not document.

## Platforms

Linux and macOS are supported; the crate's tests and the suite run on unix.
The crate builds on Windows, where it is untested: env overrides and hosts
that hand a terminal one command line go through Windows PowerShell, as in
TypeScript, and only the `terminal` and `window` hosts set
`AGENT_SEAT_SESSION_ID` there. Which hosts run where is each host's
`platforms()`. The minimum supported Rust version
is 1.89.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
