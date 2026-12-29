# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository: open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose
"Report a vulnerability".

Include the version, a short description, and steps to reproduce. A minimal
code sample helps.

## Supported versions

Only the latest `0.x` release gets security fixes. The library is pre-1.0, so
older `0.x` releases are not patched. Upgrade to the latest release.

## What to expect

This is a small project. We aim to reply within a week. We will tell you
whether we accept the report and keep you updated until a fix is released.
We will credit you in the release notes if you want that.

## Web access

`WebAccessSettings`, `PairedDevices`, `ShareLinkList` and `app/utils/web-access.ts` let a person share the app over the network. They show share links and QR codes, pair devices by a one-time code, and can turn on admin access, which lets a device run commands on the host. They are experimental. They were reviewed for security in December 2026, and what the review found is fixed. Report a problem in them as you would any other vulnerability. Do not enable web access on an untrusted network.

The frame does these:

- It shows the sharing form only to a viewer with `manageSharing`, and only when the client can change something. Without the permission it never shows a full or admin link, even when the host sends one.
- It keeps full and admin links out of the page until the person reveals them. It writes no link to storage, the console or another window.
- It reads the settings again before each change to them, and when its window gets focus. If another window changed them, it sends only a change that turns something off. If they cannot be read, turning one of sharing and admin access off turns both off and sets the server to listen on this device only. No other change is sent then. Two windows that change something at the same moment are for the host to put in order.
- In a browser it denies every permission until the host's access answer arrives, and when that answer fails or has no permission list. A gated page can still load then, with only the controls that check `can()` off.
- It asks before it turns the admin link on, and says what the link can do. The link goes off with admin access.
- It shows pairing codes and paired devices only to a viewer with `manageSharing`. It cancels an open code when the settings close, and shows a code that was left open when they open again. If neither happens, the host ends the code after its time. A device chooses its own name, which is shown as text only.
- Its HTTP client drops share links from the status and refuses every change.

It leaves these to the host:

- Every check on a request. What the frame hides or disables is not access control.
- Which permissions a link gets, the tokens and when they expire, and which windows may call the `web_access_*` commands.
- Encryption. The links carry a token over plain HTTP unless the host adds TLS.

The host's own checklist is in the [README Security section](./README.md#security).
