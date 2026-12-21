# The client acknowledges output as the screen consumes it

## Decision

`TerminalClient` sends one `Ack` per `Output` frame, from inside the sink's write callback for that
frame: after xterm's parser has consumed the bytes, never on receipt.

## Why

The host pauses the PTY above a limit of unacknowledged bytes and resumes below a lower one. If the
client acked on receipt, a slow renderer would fall behind with the whole backlog buffered in the
page, and a `cat` of a large file would freeze it. Acking after the parse lets the renderer push
back on the program that writes. One ack per frame stays cheap because the host coalesces output
into frames. The host also sends the first echo of a quiet session at once, so a keystroke does not
wait for a timer.

## Consequences

- The window between the pause and resume limits is large enough that a fast parser never makes the
  host pause.
- A sink must call `done` for every write, or the host will pause the session for good.
