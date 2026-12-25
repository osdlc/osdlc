---
"@osdlc/app-frame": patch
---

Security: the web access settings no longer turn sharing or admin access back on from a window that shows old settings. The section reads the settings again before each change and when its window gets focus. If another window changed them, it sends only a change that turns something off.

- The form and its off switch stay when the network interfaces cannot be listed. A failed load can be tried again, and a stored address that is gone can be unticked.
- When the current settings cannot be read, turning sharing or admin access off turns both off and sets the server to listen on this device only. When a change fails and cannot be checked, the section shows the error and a button to try again, not switches that may be wrong.
- `WebAccessClient` has an optional `readOnly`, which the HTTP client sets, so a viewer in a browser gets no form that always fails.
- An access answer with no permission list denies everything instead of throwing.
- Only a viewer who can change the settings sees the text of a start error.
- The README's security checklist says who may hold `manageSharing` and `terminal`. `SECURITY.md` says what the frame checks and what it leaves to the host.
