# @osdlc/agent-seat

## [Unreleased]

## [0.18.0] - 2026-12-28

### Changed

- a844c1a: `listHarnessProcessesAsync` gives the listing of `listHarnessProcesses` without blocking the event loop while `ps` or `lsof` runs, for a program that lists on a timer. It takes a `signal` that stops the reads. The call then resolves to no processes with `complete: false`, and never rejects. Asking the `hosts` still blocks, since a host's `list` is synchronous.
- 0e2ed1e: New sub-paths `@osdlc/agent-seat/cmux`, `/herdr`, `/otty`, `/tmux`, `/wezterm` and `/window` hold each host's argv builders and reply parsers, as `/orca` and `/herdr-app` already do. They import neither zod nor the root of `@osdlc/detect-harness`, so a command-line tool that only borrows them loads faster. The package root exports what it did.
- 622c52d: A new `progress` part, `progress(query, { fraction, label })`, shows how far a session has come. On `cmux` it is the bar on the workspace's row in the sidebar (`cmux set-progress`, built by `cmuxSetProgressArgv`). It returns `false` instead of throwing when cmux refuses. No other host has the part.

  **Breaking:** `HostParts` has a new required member, `progress`. Code that builds a whole `HostParts` value itself must add it. A host of your own needs no change, since its parts are optional.
- 25602da: A launch takes a `name`: a readable name for the session, fixed for its life. The `tmux` host names the tmux session after it, with characters tmux does not allow turned into `-`, and adds `-2`, `-3` and so on when the name is taken. Later calls find the session by its `sessionId`, which the host stores on the tmux session. The other hosts ignore `name`. A launch without one gets the same tmux name as before. On `tmux`, a launch now throws when its `sessionId` already has an open session under any name, except a waiting launch that has a `runId` and no `name`.

  A new `retitle` part, `retitle(query, title)`, changes the title a host shows after the launch: the window's name on `tmux`, the tab's on `orca`. The argv builders behind it are `tmuxRenameWindowArgv` and `orcaRenameArgv`.

  **Breaking:** `HostParts` has a new required member, `retitle`. Code that builds a whole `HostParts` value itself must add it. A host of your own needs no change, since its parts are optional.
- 6b99be4: The `window` host can wait: with `wait` on the request, the launch holds until the command in the new window ends and returns its exit code, also when the person closes the window. At `timeoutMs` the command and what it started are stopped, `onDeadline` is called, and the launch returns `WAIT_TIMEOUT_EXIT`. When it cannot stop them, the launch throws: with a process table that cannot be read the command runs on, and with a process of another user (`sudo`) that process does. It works with any opener whose window runs a POSIX shell on this machine. `hostCanWait('window')` is now true. Before this the host ignored `wait` and returned at once, so a caller that passes one now blocks.
- b9b41db: Grok Build is a known harness, with the id `grok`. `detect()` returns a report for it, so a catalogue has seven, `harnessId` takes `grok-build`, and `listHarnessProcesses` lists its sessions. An exhaustive `switch` over `BuiltinHarnessId` needs a case for it.

  Cursor's CLI and Grok Build can both be installed as `agent`. `harnessOfProgram` and `harnessOfProgramAsync` say which one the program at a path is, and `isSharedCommand` says that a name is shared like that. They run the program, as `<path> --help`. The process listings do that only with the new `allowExec` option, and otherwise leave out a process called `agent` that does not name Cursor's folder.
- 6410bff: Fixed:

  - With the process's own folder removed, `find`, `capture`, `send` and `close` no longer throw on the `herdr`, `cmux`, `jetbrains` and `vscode` hosts when the query's `cwd` is relative or empty. Such a `cwd` names no folder, so it matches none of the absolute ones the apps report.
  - When the runner throws while `tmux` or `orca` is asked for the session, `focusResult` and `canFocus` answer `host-unavailable`, as on the other hosts. They answered `failed`.
- Updated dependencies:
  - @osdlc/agent-call@0.20.0
  - @osdlc/detect-harness@0.10.0

## [0.17.0] - 2026-12-26

### Changed

- d27c16d: `listHarnessProcesses` takes `envKeys`, the names of environment variables to return for each process. Each `HarnessProcess` then has `env`, holding the ones it has, so a program that tags its sessions with variables of its own can find them again without a second `ps -E` scan. A variable the process does not have is absent, and `env` is empty when its environment could not be read. Without `envKeys` nothing changes.

## [0.16.3] - 2026-12-25

### Changed

- ac2033b: - `send` answers `uncertain: true`, not `accepted: false`, when the app's command was stopped before it exited, as at the time limit: the text may be in the session, and a caller that tried its next route could deliver it twice. This holds for every host with a `send` part and for `harnessNativeSend`. On `jetbrains` and `vscode` it holds too when the app may have taken the request and gave no reply; a VS Code window that closes the connection no longer costs the whole time limit. On `herdr-app` a command that could not start is refused, where it was `uncertain`. On `tmux` it holds too when the text was pasted and the Enter after it failed, as on `wezterm` and `cmux` before.
  - `cmux`: `close` with a session id closes only the workspace marked with that id. Before, with no marked workspace or with the workspace list refused, it closed the one agent workspace at the cwd, which could be another agent's.
  - `otty`: `send` types only when exactly one tagged tab shows an agent. Before, it typed into the first of several.
  - `tmux`: a command of one word whose path holds a space runs. tmux gives a lone word to its shell, which split it, and the session ended at once while `terminal` returned 0. A shell command line given as one word no longer runs there, as on every other host: `argv` is a program and its arguments.
  - `tmux`: `find` reports `alive: false` for a dead pane (`remain-on-exit`), as `list` does.
  - `listHarnessProcesses` places a harness in an `orca` or `herdr-app` terminal in which the app shows no agent. Before, it had no `host`, and the session's empty `processes` read as "no harness here".
  - `terminal`: an empty `argv` is refused when `env` is set too. It ran `env` alone, which prints the environment.
  - When the temporary folder is missing or cannot be entered, the commands that are about no folder run in `/`. Before, none of them started, so every listing was empty.
- Updated dependencies:
  - @osdlc/agent-call@0.19.2
  - @osdlc/command-seam@0.16.3
  - @osdlc/detect-harness@0.9.3
  - @osdlc/path-guard@0.3.3
  - @osdlc/process-table@0.2.0
  - @osdlc/typed-git@0.25.3

### Security

- fa0027e: a path no longer passes for another one through a link whose target holds a `..`, or through folders deeper than the operating system's path limit.

  - `nodeGuard` and `nodeResolver` in `@osdlc/path-guard` read a `..` in a link's target as the OS does, on Linux and macOS. They folded it as text, so a file outside the root could count as inside. On macOS a real path now has the case each name has on disk.
  - On Linux and macOS, a path that is, or whose links lead to one that is, too long for the operating system is `unresolvable`: `PathGuard.resolve` and `PathGuard.realPath` throw a `PathError` of that kind, `tryResolve` returns null and `contains` answers false. The part beyond the limit was read as missing. A `Resolver` of your own reports such a path with an error whose `code` is `ENAMETOOLONG`.
  - `@osdlc/trust-repo` refuses a root that is or leads to such a path: every store method and the gate reject it with that `PathError`, and so does a policy with `paths` rules. A `paths` pattern like that matches nothing. In both cases above a folder could count as trusted because another one was. On macOS a grant made for a root typed in another case than the disk's no longer counts; run the tool's `trust` again.
  - `@osdlc/agent-seat`, `@osdlc/markdown-vault-bases` and `@osdlc/rule-review` handle the new error: such a path is no other path's equal, lies outside the vault, and is not read.

## [0.16.2] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/agent-call@0.19.1
  - @osdlc/command-seam@0.16.1
  - @osdlc/detect-harness@0.9.1
  - @osdlc/etag-write@0.3.2
  - @osdlc/path-guard@0.3.2
  - @osdlc/process-table@0.1.1
  - @osdlc/result@0.1.1
  - @osdlc/typed-git@0.25.1

### Fixed

- 9a44024: parts that are documented never to throw did, when the command runner threw. A real runner throws on a NUL byte in `cwd`, which reached `tmux` and `orca`. `send`, `capture`, `close` and `interrupt` on `tmux`, `send` and `find` on `orca` and `jetbrains`, and `send`, `find` and `close` on `vscode` now report the failure in their own return value. So does `harnessNativeSend`, for a NUL byte in the text or the id. When the VS Code transport throws, `available()` is false and the reason for a failed focus is `host-unavailable`, not `failed`.

  Fixed: in a process whose own folder was removed, `harnessNativeSend` and the `jetbrains` host's calls to the IDE run in the temporary folder. They ran in the removed one, or threw before they ran. `available()`, `onPath` and `harnessAvailable` threw there too, when Node had not read the folder's path before.

  Fixed: an IDE registry file whose `pid` is 0 or negative is not taken for a running IDE.

  Docs: `cmux` binds a session id through the workspace's description, and its `close` can fall back to the folder's one agent workspace. Corrected as well: which hosts use `focus: false`, what `find` on tmux returns without an id, which commands the package runs, and several comments.

## 0.16.1

### Patch Changes

- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/detect-harness@0.9.0
  - @osdlc/typed-git@0.25.0

## 0.16.0

### Minor Changes

- 82666f5: The Orca and Herdr app builders and parsers load on their own, and take the inputs a caller driving those apps needs.
  
  - `@osdlc/agent-seat/orca` and `@osdlc/agent-seat/herdr-app` hold each host's argv builders and reply parsers. They load neither zod nor the root of `@osdlc/detect-harness`, so a caller that only borrows them does not pay for importing the rest of the package. The parsers that were not exported before are exported from these paths: `parseOrcaCreatedHandle`, `parseOrcaSendResponse`, `parseOrcaFindResponse`, `isOrcaHandleStale`, `parseHcRunAddress`, `parseHcTerminals`, `hcSendReceipt` and `parseHerdrAppSpaces`, among others. The root still exports what it did.
  - `orcaCreateArgv` opens a plain shell for an empty `argv` (no `--command`), and leaves out `--title` when the title is missing or empty, so Orca names the tab. Its request type is `OrcaCreateRequest`. The Orca host still refuses an empty `argv`, as every host does.
  - `orcaCloseArgv(handle, { tab: true })` closes the terminal's tab too (`--tab`).
  - `orcaSendArgv(handle, text, { waitSubmitSecs })` sets how long the send waits for the turn to start; it is still 10 seconds by default (`ORCA_SEND_WAIT_SUBMIT_SECS`), and a wait that is not a whole number of seconds, or is negative, throws a `RangeError`.
  - `parseOrcaTerminalList` reads every field of an `orca terminal list --json` entry, `tabId`, `title`, `connected`, `writable` and `preview` included, and `parseOrcaTruncatedTotal` reads a truncated listing's `totalCount`.
  - `herdrAppDoArgv` takes any JSON value as an argument (`JsonValue`), such as `focus: false` and an `argv` array for `space.new`.
  - The Orca host keeps a truncated listing's first page, marked incomplete, when the re-list with `--limit` is not a listing. It used to return no terminals, marked complete.

### Patch Changes

- Updated dependencies [82666f5]
  - @osdlc/detect-harness@0.8.1

## 0.15.2

### Patch Changes

- Updated dependencies [c2736a4]
  - @osdlc/agent-call@0.19.0

## 0.15.1

### Patch Changes

- 50f0d78: The Orca host no longer throws when `orca terminal list` reports a
  `lastOutputAt` number past the range a JavaScript `Date` holds; the terminal's
  `lastOutputAt` is then `null`, as for a value that is not a number.
- 2bcadb4: `listHarnessProcesses` reads the process table through `@osdlc/process-table`.
  
  The reader that was inside this package is now that package, a new dependency, and `ListHarnessProcessesOptions` extends its `ProcessTableOptions`, which adds `timeoutMs`. What `listHarnessProcesses` returns is the same, with two changes on Linux, both matching macOS:
  
  - A harness process that exits between the read of the table and the read of its details has `tty: null`. It used to keep the terminal the table showed.
  - A pid that went to another program between the two reads is not read as the harness: its arguments, environment and start time are left out.
  
  A test that fakes `/proc` through `readText` must serve `/proc/<pid>/stat` for each process that is still there; without it the process reads as gone.

## 0.15.0

### Minor Changes

- 10486cd: **Breaking:** a `session` part returns `conversationId`, not `harnessSessionId`.
  
  `session(req)` now returns `{ exitCode, conversationId }`, the same name a `HarnessProcess` from `listHarnessProcesses` has for the same value: the harness's own id for the conversation, the one its resume flag takes. The re-exported `ClaudeLaunchFlags` renames its field the same way. There is no alias; the type checker reports each place.

### Patch Changes

- Updated dependencies [1bc5229]
  - @osdlc/agent-call@0.18.0

## 0.14.0

### Minor Changes

- 4a5a1c7: `listHarnessProcesses` lists every harness process on the machine, whatever started it, and says which pane each one runs in.
  
  `listHarnessProcesses(opts)` reads the process table and returns each Claude Code, Codex, Cursor, OpenCode and Pi process with its `harness`, `pid`, `ppid`, working folder, terminal, the harness's own `conversationId` where it can be read, and the `sessionId` it was opened for when this package opened it. A harness a person started in a plain terminal is listed too, so a supervisor can see that work is already in hand. `complete` is false when the process table could not be read, and on Windows. It only reads: nothing sends to, focuses or closes a process.
  
  With `hosts`, each host is listed once and joined: a process in a listed pane has `host` and `handle`, and each listed session has `processes`, every harness process in its pane (an empty list when the pane holds none, absent when the host gives nothing to match by). `FoundSession` gains `pid` and `tty`, the join keys: `tmux` reports both, `wezterm` the `tty`, `herdr-app` the foreground `pid`. `Host.paneEnv` names a variable a host sets in each pane to its handle; `orca` declares `ORCA_TERMINAL_HANDLE`.
  
  The conversation id comes from the file Claude Code keeps per process (it follows `/clear`), else from an id on the command line.
  
  `tmuxListAllArgv` prints two more fields (the pane's process and terminal) and `parseTmuxSessions` reads that format. `tmuxPaneArgv` and `tmuxLivePaneArgv` replace `tmuxWindowNameArgv` and `tmuxSessionTitleArgv`: they print the pane's process and terminal as well as the window name.
  
  The process listing is experimental: placing a process in a host's pane has been run on macOS only, and Claude Code's per-process file is not documented.

### Patch Changes

- Updated dependencies [e798e91]
- Updated dependencies [188fdfe]
  - @osdlc/agent-call@0.17.0
  - @osdlc/detect-harness@0.8.0

## 0.13.0

### Minor Changes

- b1bc2bc: `find` and `list` report the title a session shows now, and focus can say why it failed.
  
  `FoundSession.title` is what the host shows for the pane now, after any rename, not the title the session was opened with: Orca's terminal title, the Herdr app's tab name, the name of a tmux session's current window, and WezTerm's tab title (else the pane's). It is null when the host reports none and absent on the other hosts.
  
  `tryFocus(host, query)` brings a session forward and returns `{ ok: true }` or `{ ok: false, error }`. The error is a `Failure` from `@osdlc/result`: `kind` is `not-found`, `host-unavailable`, `unsupported` or `failed`, `message` is one sentence for a person (the host's own first line when its command printed an error) and `detail` is everything the command printed. `checkFocus(host, query)` answers the same question without moving anything on screen. Both work on any host: one with no `focus` part answers `unsupported`, and one with only the boolean `focus` is asked through its `find`. The built-in hosts back them with two new optional parts, `focusResult` and `canFocus`. `focus` itself still returns a boolean.
  
  The kind does not depend on which host command met the problem: a command that is not installed or does not answer in time is `host-unavailable`, whether it was the lookup or the call that moves. A query folder that no longer exists is `not-found` on the hosts that run their command in it (`tmux`, `wezterm`, `otty`, `herdr`, `cmux`, `orca`).
  
  For a host of your own, `focusParts(fn)` makes the three focus parts from one function and `notFocused(kind, message)` builds a failure.
  
  Changes a caller may notice:
  
  - `HostPart` gains `focusResult` and `canFocus`, so a `Record<HostPart, …>` outside this package needs the two keys.
  - The package depends on `@osdlc/result`.
  - `tmuxListAllArgv` asks for one more field, the window name. New `tmuxWindowNameArgv(name)` reads it for one session, and `tmuxSessionTitleArgv(name)` checks the session exists and reads it in one tmux call, which is what `find` now runs in place of `has-session`.
  - `parseOrcaFindResponse` results carry `title`.
  - `find` and `list` run one more host command on `herdr-app` (`herdr-app ls`, when there is a terminal to name).

## 0.12.0

### Minor Changes

- 90d217b: New optional host part `list()`: every session a host shows, in any folder, as `SessionListing { sessions, complete }`. `complete` is false when the host could not be read in full, so "no sessions" is told apart from "no answer"; a server known to be stopped is a complete, empty listing. `tmux`, `wezterm`, `herdr`, `orca`, `vscode` and the new `herdr-app` host have the part (`tmuxListAllArgv`, `orcaListArgv`).
  
  `FoundSession.sessionId` is the caller's session id a pane was opened for, or null. `list` sets it on every session and `find` where the host knows it. A launch with a session id also sets `AGENT_SEAT_SESSION_ID` (`SESSION_ID_ENV`) for the process in the pane on macOS and Linux; the caller's own `env` value for that name wins. New `commandLine(req)` builds the command as one shell line with the id in a plain `K=V` prefix, for hosts that type the command into the person's shell, so a harness that is a shell alias or function still runs.
  
  New host `herdr-app` (`makeHerdrAppHost`) for the Herdr desktop app, beside `herdr` (the terminal multiplexer). It runs each session as a herdr-core terminal through `hc` and names and shows its tab through `herdr-app`. It has `session`, `terminal`, `send` (with acknowledgement), `find`, `list`, `focus`, `capture`, `interrupt` and `close`, and binds a session id as a label on the terminal, with no state file. Opening a session may start a herdr-core; no other part does. `available()` is true when `hc` is installed.
  
  Breaking:
  
  - `HostName` and `HOST_NAMES` gain `'herdr-app'`. A `Record<HostName, …>` of your own needs the key, and `hostRegistry()` returns it.
  - A launch with a `sessionId` on macOS or Linux now carries the id: `commandArgv`, `tmuxCreateArgv` and `weztermSpawnArgv` return `env AGENT_SEAT_SESSION_ID=<id> <command>`, and `orcaCreateArgv`, `cmuxCreateArgv`, `ottyCreateArgv` and `windowShellCommand` return the line `AGENT_SEAT_SESSION_ID=<id> <command>`. `tmuxCreateArgv` also sets the tmux user option `@agent-seat-session` on the new session.
  - `herdrPaneRunArgv` also takes a ready command line in place of an argv.
  - The `window` host now applies `CommandRequest.env`, which it dropped before.

## 0.11.0

### Minor Changes

- cd3c10f: New optional host part `interrupt(query)`: stops what a session is doing and leaves it open. tmux presses Escape in the session's pane (`tmuxInterruptArgv`), and Orca sends its interrupt-style input to the session's terminal (`orcaInterruptArgv`). Like `close`, given a `sessionId` it acts only on the pane bound to that id. It never throws, and returns `false` when there is no such session or the host call fails. Other hosts lack the part, so `requirePart(host, 'interrupt')` throws `HostPartMissing`. `ClaudeSessionFlagsSchema` also parses agent-call's new `allowedTools` session flag.

### Patch Changes

- Updated dependencies [cd3c10f]
- Updated dependencies [fba8690]
  - @osdlc/agent-call@0.16.0
  - @osdlc/typed-git@0.24.0

## 0.10.4

### Patch Changes

- Updated dependencies [9c11a22]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/command-seam@0.16.0
  - @osdlc/typed-git@0.23.0
  - @osdlc/agent-call@0.15.1
  - @osdlc/detect-harness@0.7.5

## 0.10.3

### Patch Changes

- Updated dependencies [ebdb5ad]
  - @osdlc/typed-git@0.22.0

## 0.10.2

### Patch Changes

- 8d79790: Export `tmuxRunSessionName`, the name of the tmux session a waiting run opens, so a caller can tell a person which session to attach to.
- Updated dependencies [3f84b08]
  - @osdlc/typed-git@0.21.0

## 0.10.1

### Patch Changes

- Updated dependencies [1ba6088]
  - @osdlc/typed-git@0.20.0

## 0.10.0

### Minor Changes

- 7165bf2: `harnessArgv`, `harnessAvailable` and `SessionRequest.binary` accept a launcher prefix such as `['npx', '-y', 'claude']` as well as one binary word; the prefix leads the argv and the session flags follow it. The pure per-host argv builders (`orcaCreateArgv`, `cmuxCreateArgv`, `ottyCreateArgv`, `herdrWorkspaceCreateArgv`, `weztermSpawnArgv`, `tmuxCreateArgv` and their send, focus, close, list and read companions) are now exported from the package entry.

## 0.9.0

### Minor Changes

- d1f8887: cmux host: `makeCmuxHost({ binary })` names the `cmux` binary (or `null` for none) instead of finding it only on PATH, and a launch with a `sessionId` records `agent-seat:<slug>` in the workspace's `--description`. `find`, `send`, `focus`, `capture` and `close` with that `sessionId` pick the workspace carrying the marker, so two sessions in one worktree can be told apart; without a marker match they fall back to the working directory as before.
- 07a9f42: `CommandRequest` gains `env`, applied by every host with `withEnv`, so a workspace shell can carry variables without hiding exports inside `argv`. New `envPrefixLine(argv, env)` builds the plain POSIX `K=V cmd` prefix as a string, so a shell function or alias still runs where `env K=V cmd` would not. New `commandArgv(req)` returns a request's argv under its env.
  
  `withEnv` now refuses, on POSIX too, a variable name that is not a plain identifier (it used to pass any name to `env`), and `commandArgv` refuses an empty argv.
- 9579dac: Add the `window` host: it opens a new GUI terminal window running the harness (Terminal.app through `osascript` by default, or a caller-supplied `WindowOpener`) and returns as soon as the window is open. `makeWindowHost`, `windowHost`, `terminalAppArgv`, `windowShellCommand` and `WindowOpener` are exported, and `'window'` joins `HOST_NAMES`. It cannot wait for the window's process to exit.

### Patch Changes

- fa8118b: `harnessArgv`, `hasInteractiveArgv`, `claudeSessionArgv`, `claudeResumeArgv`, `claudeHookSettings` and `CLAUDE_HOOK_EVENTS` now delegate to `@osdlc/agent-call`, which owns each CLI's command line. Same exports and the same argv.
- Updated dependencies [fa8118b]
- Updated dependencies [63b5800]
- Updated dependencies [6d37030]
- Updated dependencies [c8470d6]
- Updated dependencies [0ce8abc]
- Updated dependencies [9c0f5ae]
  - @osdlc/agent-call@0.15.0
  - @osdlc/command-seam@0.15.1
  - @osdlc/typed-git@0.19.0
  - @osdlc/detect-harness@0.7.4

## 0.8.1

### Patch Changes

- 0f4ff65: README: say why `engines.node` is `^22.22.2 || ^24.15.0 || >=26.0.0`. It is the range of the dependency `@osdlc/typed-git` (from its dependency `hosted-git-info`), and a package never declares a wider range than a dependency's. The range is unchanged.
- Updated dependencies [b0ff1b3]
- Updated dependencies [cb56f16]
  - @osdlc/typed-git@0.18.0

## 0.8.0

### Minor Changes

- 9862f4b: Orca host: `SessionRequest` and `CommandRequest` take `focus` (default true); `focus: false` opens the terminal in the background. The create no longer passes `--focus`, which can time out while Orca adopts a worktree with the terminal already open; the host switches to the new terminal afterwards, once the create returned its handle. `parseOrcaCreatedHandle` also reads `result.handle` and `result.terminalId`, and `find`, `send`, `focus` and `close` list again with `--limit` of `totalCount` when Orca truncated the first page of 100. `orcaFindArgv` takes an optional `limit`.

## 0.7.9

### Patch Changes

- Updated dependencies [6236a97]
  - @osdlc/typed-git@0.17.0

## 0.7.8

### Patch Changes

- Updated dependencies [cde222c]
  - @osdlc/typed-git@0.16.0

## 0.7.7

### Patch Changes

- Updated dependencies [6c329b7]
  - @osdlc/agent-call@0.14.0

## 0.7.6

### Patch Changes

- Updated dependencies [9a1d13c]
  - @osdlc/agent-call@0.13.0

## 0.7.5

### Patch Changes

- Updated dependencies [912296d]
  - @osdlc/typed-git@0.15.0

## 0.7.4

### Patch Changes

- Updated dependencies [20dfeb4]
- Updated dependencies [20dfeb4]
  - @osdlc/agent-call@0.12.0
  - @osdlc/detect-harness@0.7.2

## 0.7.3

### Patch Changes

- Updated dependencies [e1a5941]
- Updated dependencies [e1a5941]
- Updated dependencies [cb8eafc]
  - @osdlc/agent-call@0.11.0
  - @osdlc/command-seam@0.15.0
  - @osdlc/typed-git@0.14.0
  - @osdlc/detect-harness@0.7.1

## 0.7.2

### Patch Changes

- Updated dependencies [3a8af1e]
- Updated dependencies [3d4a6d7]
- Updated dependencies [6422022]
  - @osdlc/agent-call@0.10.0

## 0.7.1

### Patch Changes

- 29e2fb1: First public release. Opens an interactive coding-agent session (`claude`, `codex`, `cursor`, `pi`, `opencode`, `antigravity`) in the terminal app, multiplexer or editor a person already uses: the caller's own terminal, tmux, WezTerm, cmux, herdr, Orca, otty, VS Code or a JetBrains IDE. One host contract in optional parts (`session`, `terminal`, `send`, `find`, `focus`, `capture`, `close`, `openWorkspace`); `requirePart` returns the part or throws `HostPartMissing`. `hostRegistry({ runtimeDir })` builds every host, and hosts that keep state keep it under that directory. Every shell-out goes through an injected `@osdlc/command-seam` runner. The `vscode` and `jetbrains` hosts, their companion plumbing, the tmux attach helpers and `hostCanWait` are experimental. Compared with the unpublished 0.7.0, the tmux session name, the otty title tag and the session-pane file name now end in a hash of the session id, and WezTerm keeps one `spawned/<paneId>.json` per pane instead of `panes.json`; a session opened by an earlier build is not found by `send`, `find` or `close`. The versions before 0.7.1 were never published; the history in this file rebuilds them from the git history.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.7.0] - 2026-10-22 (unpublished)

#### Added

- The `openWorkspace` part, `OpenWorkspaceQuery`, `OpenedWorkspace` and `ensureWorkspace`;
  `JetbrainsSettings`.

#### Changed

- Breaking: the JetBrains host requires companion plugin protocol 2 and skips older plugins.

### [0.6.5] - 2026-10-19 (unpublished)

#### Fixed

- `harnessAvailable` finds the harness binary with the same PATH lookup on every platform.

### [0.6.4] - 2026-10-18 (unpublished)

#### Added

- `SessionRequest.wait`, `WaitRequest`, `WAIT_TIMEOUT_EXIT` and `hostCanWait`: tmux can hold a
  launch until the session exits.

### [0.6.3] - 2026-10-16 (unpublished)

#### Added

- `FindQuery.harness`: Orca delivers to the one terminal running that harness.

### [0.6.2] - 2026-10-11 (unpublished)

#### Added

- The `close` part; `SendRequest` and `FindQuery` take `sessionId`, and hosts bind a pane to the
  session id it was opened for.

### [0.6.1] - 2026-10-11 (unpublished)

#### Added

- `SessionRequest.wrap`: run the harness under a wrapper command.

### [0.6.0] - 2026-10-11 (unpublished)

#### Changed

- Breaking: `harnessArgv(harness, binary, prompt, ...)` and `harnessAvailable(harness, binary)`
  take the binary; `SessionRequest.binary` is required; `Harness` is any tool id, validated by
  `HarnessSchema`. Model, effort and launch-mode fields on `SessionRequest`.

### [0.5.0] - 2026-10-11 (unpublished)

#### Added

- Hosts `herdr`, `otty`, `wezterm`, `vscode` and `jetbrains`; the `capture` part;
  `supportsPlatform`; Claude hook settings (`claudeHookSettings`, `CLAUDE_HOOK_EVENTS`).

#### Changed

- Breaking: `Host.platforms` is required; `SendReceipt.deliveryKnown` is now `ack`, with
  `uncertain`.

### [0.4.1] - 2026-10-10 (unpublished)

#### Fixed

- Hosts read command results through the command seam's helpers; no behaviour change.

### [0.4.0] - 2026-10-07 (unpublished)

#### Changed

- Breaking: the `session` part returns `harnessSessionId` instead of `hostSessionId`.

### [0.3.4] - 2026-10-06 (unpublished)

#### Added

- Claude session flags: `ClaudeSessionFlagsSchema`, `claudeSessionArgv`, `claudeResumeArgv`, and
  plugins and a system prompt on `SessionRequest`. An `env` entry can unset a variable.

### [0.3.3] - 2026-10-06 (unpublished)

#### Added

- The `focus` part, `SessionRequest.env`, `withEnv` and `insideTmux`. Orca sends by terminal
  handle.

### [0.3.2] - 2026-09-28 (unpublished)

#### Added

- `makeTerminalHost`, taking a streaming runner.

### [0.3.1] - 2026-09-28 (unpublished)

#### Added

- `walkRolloutFiles`.

### [0.3.0] - 2026-09-28 (unpublished)

#### Changed

- Breaking: `SessionRequest.engine` is `harness`, and hosts are wrappers that run any harness; the
  per-harness host names are gone. The tmux host, the `pi` harness, the `send` and `find` parts,
  and `HostRegistry`, `SendReceipt` and `FoundSession`.

### [0.2.0] - 2026-09-27 (unpublished)

#### Changed

- Breaking: the `session` part returns `{ exitCode, hostSessionId }`; `HostNameSchema`.

### [0.1.0] - 2026-09-10 (unpublished)

#### Added

- The host contract (`Host`, `HostParts`, `requirePart`, `HostPartMissing`, `HOST_NAMES`,
  `onPath`) with the `terminal`, `orca` and `cmux` hosts.
