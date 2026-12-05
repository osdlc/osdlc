---
"@osdlc/agent-seat": minor
---

New optional host part `interrupt(query)`: stops what a session is doing and leaves it open. tmux presses Escape in the session's pane (`tmuxInterruptArgv`), and Orca sends its interrupt-style input to the session's terminal (`orcaInterruptArgv`). Like `close`, given a `sessionId` it acts only on the pane bound to that id. It never throws, and returns `false` when there is no such session or the host call fails. Other hosts lack the part, so `requirePart(host, 'interrupt')` throws `HostPartMissing`. `ClaudeSessionFlagsSchema` also parses agent-call's new `allowedTools` session flag.
