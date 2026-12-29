---
title: Pairing devices
---

The "Web access" settings can pair a device instead of giving it a link. The person picks what the
device may do and presses Pair. The section shows a one-time code, how long it still works, and the
address to open on the device, with a QR code. After the code is typed there, the device stays signed
in until it is revoked. Each paired device has its own Revoke button, so one lost phone can be cut
off without a new link for the others.

Leaving the settings cancels an open code. Two windows share the host's one code: a new one replaces
the old.

![The "Web access" settings with an open pairing code](./screenshots/web-access-pairing-light.png)

## Turning it on

The host needs the `web-access` crate 0.8 or later, and five Tauri commands over its
`SharingRuntime`:

| Command                      | Argument | Returns                                               |
| ---------------------------- | -------- | ----------------------------------------------------- |
| `web_access_open_pairing`    | `grant`  | `PairingCode`, from `open_pairing`                    |
| `web_access_pairing`         |          | `PairingCode` or `null`, from `pairing`               |
| `web_access_close_pairing`   |          | nothing, from `close_pairing`                         |
| `web_access_devices`         |          | a list of `Device`, from `devices`                    |
| `web_access_revoke_device`   | `id`     | whether there was such a device, from `revoke_device` |

Then tell the client that they exist:

```ts
const client = createWebAccessClient({ invoke, fetch, pairing: true })
```

Without `pairing: true` the section shows nothing about devices, as with an older host. An app with
its own client gives it a `pairing` object, a `WebAccessPairing`.

Give these commands no HTTP route: whoever can open a code can sign in with it. Restrict them to the
windows that show Settings, like the other `web_access_*` commands.

## The admin link

From 0.8 on the host has no admin link until someone turns it on. While "Admin access from other
devices" is on, an "Admin link" switch shows below it. Turning it on first shows what the link can
do, and needs a second click. Turning it off needs none. Turning admin access off turns the link off
too. A device paired as Admin needs no link.
