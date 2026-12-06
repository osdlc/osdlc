---
'@osdlc/agent-call': minor
---

`sessionIdFromArgv(tool, argv)` reads the session id back from a CLI's command line.

It is the inverse of the session flags the adapters and `interactiveArgv` write: `--session-id <id>` and `--resume=<id>` for claude, `resume <id>` for codex, `--resume` and `--new-session-id` for cursor, `--session` for opencode, `--session-id` and `--session` for pi. It returns `null` when the line names no session, when what follows the flag is not an id (a picker, a session name, a file path), and for a command line that forks a session, since the id on it is the parent's. `pi --session` also takes the start of an id, which is returned as written. Use it on the command line of a process found running. Experimental.
