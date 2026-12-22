---
"@osdlc/file-lock": patch
---

Three fixes, and corrections to the README, the guide and the TSDoc.

- `claimLock` and `withLock` throw the error when a takeover cannot create its marker, or cannot delete the stale lock or a dead reaper's marker, as the README says of any error but "already held". An example is `EPERM` for another user's lock in a sticky directory like `/tmp`. They used to answer `{ ok: false, holder: null }` for ever, or wait out `timeoutMs`. On Windows, `EPERM` and `EBUSY` there mean a file in use and still answer `holder: null`.
- `releaseLock` no longer deletes a lock that was taken over in the instant between its token check and its rename, when that lock cannot be read or hard-linked. It is put back, by a rename where the system refuses the link. A directory that lands there in that instant is put back too, and the answer is `false`.
- `mode` with the setuid bit takes effect. Writing the content used to clear it unless it ran as root.
