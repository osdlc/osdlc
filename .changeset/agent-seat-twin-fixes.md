---
"@osdlc/agent-seat": patch
---

- `send` answers `uncertain: true`, not `accepted: false`, when the app's command was stopped before it exited, as at the time limit: the text may be in the session, and a caller that tried its next route could deliver it twice. This holds for every host with a `send` part and for `harnessNativeSend`. On `jetbrains` and `vscode` it holds too when the app may have taken the request and gave no reply; a VS Code window that closes the connection no longer costs the whole time limit. On `herdr-app` a command that could not start is refused, where it was `uncertain`. On `tmux` it holds too when the text was pasted and the Enter after it failed, as on `wezterm` and `cmux` before.
- `cmux`: `close` with a session id closes only the workspace marked with that id. Before, with no marked workspace or with the workspace list refused, it closed the one agent workspace at the cwd, which could be another agent's.
- `otty`: `send` types only when exactly one tagged tab shows an agent. Before, it typed into the first of several.
- `tmux`: a command of one word whose path holds a space runs. tmux gives a lone word to its shell, which split it, and the session ended at once while `terminal` returned 0. A shell command line given as one word no longer runs there, as on every other host: `argv` is a program and its arguments.
- `tmux`: `find` reports `alive: false` for a dead pane (`remain-on-exit`), as `list` does.
- `listHarnessProcesses` places a harness in an `orca` or `herdr-app` terminal in which the app shows no agent. Before, it had no `host`, and the session's empty `processes` read as "no harness here".
- `terminal`: an empty `argv` is refused when `env` is set too. It ran `env` alone, which prints the environment.
- When the temporary folder is missing or cannot be entered, the commands that are about no folder run in `/`. Before, none of them started, so every listing was empty.
