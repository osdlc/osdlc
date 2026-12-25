---
id: T-08
type: task
state: done
created: 2026-11-07
---

# T-08: Limit failed token attempts

## Goal

The guard limits how often it reports denials, not how often a peer may try a
token. A 256-bit token cannot be guessed, so this is defence in depth, and it
keeps a flood of bad attempts from costing the app anything.

## Proposed

- Limit 401s per peer address, with a backoff after repeated failures (for
  comparison, code-server allows 2 a minute and 12 an hour).
- Loopback is not exempt.

## Done when

- A test shows the limit and its recovery.
- A valid token is never slowed by another peer's failures.

## Outcome

- Ten wrong tokens in a minute from one address limit it for 30 seconds, then
  twice as long each time, up to 15 minutes. During that time a wrong token
  gets 429 with `Retry-After` and is not reported.
- A valid token passes from a limited address too. Devices behind one proxy or
  NAT share an address, so refusing everything from it would let one device
  lock out the rest.
- So the limit does not stop a flood from trying tokens. It rests on a token
  being at least 128 random bits. A short code, such as one for pairing, needs
  a limit that refuses right answers too.
- The numbers are fixed. code-server's 2 a minute plus 12 an hour would limit a
  browser tab that polls with an old cookie almost at once.
