---
id: D-13
type: decision
state: accepted
created: 2026-12-06
---

# D-13: The harness's own id is `conversationId`

## Decision

- The id a harness gives its own resumable thread is named `conversationId` everywhere: on a
  `HarnessProcess`, in the result of a `session` part, and in the launch flags
  (`ClaudeLaunchFlags.conversationId`, Claude's `--session-id`).
- `harnessSessionId` is gone, with no alias. The packages are below 1.0.
- `sessionId` keeps its meaning from [D-03](D-03-one-session-id.md): the caller's id.

## Why

Four things have an id here, and each answers a different question:

| Thing | Id | Lifetime |
|---|---|---|
| The work the caller opened a seat for | `sessionId` | As long as the caller uses the name |
| The pane | `host` and `handle` | Until the pane closes |
| The running program | `pid` | Until the process exits |
| The thread the harness can resume | `conversationId` | Outlives the process |

The harness's id is not tied to a process in either direction. `/clear` in Claude Code starts
another conversation under the same `pid`, and resuming brings the same id back under a new
one. "Session" already names the caller's seat here, so `harnessSessionId` beside `sessionId`
invited the two to be mixed up. D-12 used `conversationId` for the process listing and left
`session`'s result under the old name; this aligns them.

`@osdlc/observe` makes the same rename in its events and its record (its D-12), and
`@osdlc/agent-call` in `ClaudeLaunchFlags`.

## Options considered

- **Keep `harnessSessionId`** and rename the field on `HarnessProcess` back. It matches the
  word the vendors use, and keeps the collision with `sessionId`.
- **`conversationId` with `harnessSessionId` as a deprecated alias** for a release. Two names
  for one value is what this decision removes, and no consumer outside this repository has
  0.14 yet.
- **`conversationId` alone (chosen).**

## Consequences

- A caller that reads `session(...).harnessSessionId` or sets
  `ClaudeLaunchFlags.harnessSessionId` must use the new name. The type checker reports each
  place.
- For a headless run that is never resumed, "conversation" is a loose word. The id behaves
  the same there.
