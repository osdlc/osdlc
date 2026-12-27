---
id: D-07
type: decision
state: proposed
created: 2026-12-25
---

# D-07: Paired devices

## Decision

- A paired device has a token of its own, with a name, a grant, and the times
  it was paired and last seen. `SharingRuntime` pairs, lists and revokes.
- Only the token's SHA-256 is kept, in one file, `web-access-devices.json`. The
  token is returned once, when the device is paired.
- A device's token is refused in a `?token=` link.
- Turning admin off forgets the devices paired with the admin grant. Rotating a
  shared token leaves paired devices alone.
- `Tokens::with_label` is deprecated, and still works. Nothing read the label, and the name now
  lives with the device.

## Why

- One shared token cannot be withdrawn from one device.
- A token is 32 random bytes, so its hash cannot be guessed back. A salt or a
  slow password hash would add cost on every request and no safety.
- A link can leak through chat, history or a photo. A device's token never
  needs to be in one.
- Turning admin off already deletes the admin token, so that turning it on
  again does not revive old links. Paired admin devices follow the same rule.
- The API is on the runtime, not on `Tokens`, because pairing needs the file,
  the running server and the admin switch to change together.

## Consequences

- An app that calls `serve` itself has no paired devices.
- `last_seen` is written to the file only with another change, so the guard
  never writes to disk. It can be old after a restart.
- How a device asks to be paired is not decided here.
