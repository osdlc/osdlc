---
"@osdlc/app-frame": minor
---

The "Web access" settings section can pair devices: it shows a one-time code with its address, QR code and time left, and lists the paired devices, each with a Revoke button. It needs a host on the `web-access` crate 0.8 with the pairing commands, and `pairing: true` in `createWebAccessClient`, or a client with a `pairing` object. New types: `WebAccessPairing`, `WebAccessPairingCode` and `WebAccessDevice`.

On a host whose status has `adminLink`, the admin link has a switch of its own, off by default. Turning it on shows a warning first and takes a second click.
