---
"@osdlc/agent-seat": minor
---

New optional host part `list()`: every session a host shows, in any folder, as `SessionListing { sessions, complete }`. `complete` is false when the host could not be read in full, so "no sessions" is told apart from "no answer"; a server known to be stopped is a complete, empty listing. `tmux`, `wezterm`, `herdr`, `orca`, `vscode` and the new `herdr-app` host have the part (`tmuxListAllArgv`, `orcaListArgv`).

`FoundSession.sessionId` is the caller's session id a pane was opened for, or null. `list` sets it on every session and `find` where the host knows it. A launch with a session id also sets `AGENT_SEAT_SESSION_ID` (`SESSION_ID_ENV`) for the process in the pane on macOS and Linux; the caller's own `env` value for that name wins. New `commandLine(req)` builds the command as one shell line with the id in a plain `K=V` prefix, for hosts that type the command into the person's shell, so a harness that is a shell alias or function still runs.

New host `herdr-app` (`makeHerdrAppHost`) for the Herdr desktop app, beside `herdr` (the terminal multiplexer). It runs each session as a herdr-core terminal through `hc` and names and shows its tab through `herdr-app`. It has `session`, `terminal`, `send` (with acknowledgement), `find`, `list`, `focus`, `capture`, `interrupt` and `close`, and binds a session id as a label on the terminal, with no state file. Opening a session may start a herdr-core; no other part does. `available()` is true when `hc` is installed.

Breaking:

- `HostName` and `HOST_NAMES` gain `'herdr-app'`. A `Record<HostName, …>` of your own needs the key, and `hostRegistry()` returns it.
- A launch with a `sessionId` on macOS or Linux now carries the id: `commandArgv`, `tmuxCreateArgv` and `weztermSpawnArgv` return `env AGENT_SEAT_SESSION_ID=<id> <command>`, and `orcaCreateArgv`, `cmuxCreateArgv`, `ottyCreateArgv` and `windowShellCommand` return the line `AGENT_SEAT_SESSION_ID=<id> <command>`. `tmuxCreateArgv` also sets the tmux user option `@agent-seat-session` on the new session.
- `herdrPaneRunArgv` also takes a ready command line in place of an argv.
- The `window` host now applies `CommandRequest.env`, which it dropped before.
