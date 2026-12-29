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
- A device asks to be paired with a one-time code. The app's settings page opens
  the code, and the person types it on the device, on a page the guard serves at
  `/web-access/pair` and in place of the 401 a browser gets.
- A code has eight characters from an alphabet of 31, works once and for five
  minutes, and is kept in memory only. Five wrong codes from all addresses
  together cancel it. One code is open at a time.
- A paired browser holds its token in `web_access_device_<port>`, for 400 days,
  renewed when it opens a page.
- Pairing is the preferred way in, for the admin grant above all. The admin link
  stays as an option, `WebAccessConfig::admin_link`, off by default. The app
  warns the person who turns it on.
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
- A code can be read aloud or off a screen, and is worth nothing afterwards. Five
  tries at 31^8 codes make guessing hopeless, whatever address they come from. A
  limit per address alone would not, because an attacker can use many.
- The guard serves the page, not the app, because it comes before any token and
  every app would need the same one. It is plain HTML with no script.
- The person wants a device they trust to stay signed in. A long-lived cookie is
  acceptable here because each device can be revoked alone.
- One permanent admin link is convenient, and some people want it. It is a
  shared shell credential in a URL, so it is a choice someone makes knowing
  that, not a default.
- The API is on the runtime, not on `Tokens`, because pairing needs the file,
  the running server and the admin switch to change together.

## Consequences

- An app that calls `serve` itself has no paired devices.
- `last_seen` is written to the file only with another change, so the guard
  never writes to disk. It can be old after a restart.
- An app that stored `admin: true` before 0.8 loses its admin link until
  `admin_link` is turned on. Its admin devices stay.
- The guard answers one path of the app's own URL space.
