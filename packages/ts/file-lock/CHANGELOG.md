# @osdlc/file-lock

## [Unreleased]

## [0.5.1] - 2026-12-23

### Changed

- d7aaeea: Three fixes, and corrections to the README, the guide and the TSDoc.

  - `claimLock` and `withLock` throw the error when a takeover cannot create its marker, or cannot delete the stale lock or a dead reaper's marker, as the README says of any error but "already held". An example is `EPERM` for another user's lock in a sticky directory like `/tmp`. They used to answer `{ ok: false, holder: null }` for ever, or wait out `timeoutMs`. On Windows, `EPERM` and `EBUSY` there mean a file in use and still answer `holder: null`.
  - `releaseLock` no longer deletes a lock that was taken over in the instant between its token check and its rename, when that lock cannot be read or hard-linked. It is put back, by a rename where the system refuses the link. A directory that lands there in that instant is put back too, and the answer is `false`.
  - `mode` with the setuid bit takes effect. Writing the content used to clear it unless it ran as root.

## 0.5.0

### Minor Changes

- 8614b27: `sameProcess` takes `toleranceMs`: how long after a recorded instant the process may have started and still match. The default stays 2000. Widen it for an instant read from a wall clock that may have been stepped. It does not widen the match of zoneless `ps` text, whose time-zone offsets are 15 minutes apart, so a wide tolerance would match any text within the range of real offsets, and it does not change the check of a Linux `processIdentity`, which counts ticks since boot. `holderGone` takes `toleranceMs` too and passes it to `sameProcess`. A `toleranceMs` that is not a finite number of 0 or more throws a `RangeError`, from `sameProcess` and when `holderGone` builds its rule.

## 0.4.1

### Patch Changes

- cb29609: New `readHeldLock(path)`: the lock as a claim reads a held one, read without
  claiming it or changing anything. It is the `HeldLock` a claim would hand
  `isStale`, from one open of the file, with the content parsed by the same
  rules: null when the file is not a JSON object, or its `token` is not a
  string. Pass it to your staleness rule to learn what a claim would decide, for
  a report or a dry run, without keeping a second parser that can drift from the
  claim's. It throws `NotALockError` for anything but a regular file, and the
  open error otherwise (`ENOENT` when there is no lock).

## 0.4.0

### Minor Changes

- 6cf3d3e: A takeover marker's age is its own mtime, so a reaper that dies mid-takeover is cleared on every OS (a change to the on-disk protocol; upgrade `osdlc-file-lock` with it, since both must judge a marker the same way).
  
  - The marker is an empty file created exclusively, no longer a hard link of the lock. Its mtime is when its reaper began, where the old marker's mtime and ctime came from the lock it linked. A marker older than `MARKER_STALE_MS` (10 s) is a dead reaper's and the next claimant removes it.
  - It no longer reads the inode's ctime, so the takeover is the same on Windows, where a hard link shares the lock's times.

## 0.3.0

### Minor Changes

- 7aa3589: Tell a lock's holder from a later process that reuses its pid, by start time (experimental):
  
  - `processIdentity(pid)` returns what to record for a holder: on Linux the boot id and the start in kernel ticks, which no change to the wall clock or time zone moves; elsewhere the start time.
  - `processStartedAt(pid)` returns when a process started, in ms since the epoch. It reads `/proc` on Linux and runs `ps` in UTC and the C locale elsewhere, so the result depends on neither the time zone nor the language.
  - `sameProcess(pid, startedAt)` says whether a pid still names the process a lock recorded. It accepts a `processIdentity`, ms or seconds since the epoch, ISO-8601 with a zone, or `ps -o lstart` text in any time zone, and answers true when it cannot tell. Only a process that started after the recorded time counts as a different one, since a pid is reused only after its holder exits.
  - `holderGone` takes `{ pid, startedAt }` entries (the `Holder` type) and counts such a holder alive only while `sameProcess` says so. A plain pid works as before. An entry that is an object with a numeric `pid` used to name no holder; it is now a holder.

## 0.2.0

### Minor Changes

- 0bf331d: A lock path holding something other than a regular file is now an error, not a lock to read or retry ([#755](https://github.com/osdlc/osdlc/issues/755)).
  
  - The held lock is read only if it is a regular file: `lstat` checks before it is opened, then it is opened with `O_NOFOLLOW` and `O_NONBLOCK` and checked again with `fstat`. A symlink's target is no longer read or shown to the staleness rule, and a FIFO no longer blocks the claim.
  - **Breaking:** `claimLock` and `withLock` throw the new `NotALockError` (with `path` and a `kind` of `symlink`, `directory` or `other`) where they used to follow a symlink, return `{ ok: false, holder: null }` on every call for a directory, or hang on a FIFO. `touchLock`, `updateLock` and `releaseLock` return `false` for such a path.
  - **Breaking:** a claim retries only when the lock vanished (`ENOENT`). Other read errors, such as `EACCES`, are thrown instead of ending in `holder: null`.
  - New `mode` option on `claimLock` and `withLock`: the lock file's permission bits, such as `0o600`, set exactly whatever the umask. It must include `0o400`, or it throws a `RangeError`. `updateLock` keeps the lock's mode.
  - A non-file at a stale lock's takeover marker name throws `NotALockError` naming the marker, instead of blocking every takeover.
  - `touchLock` sets the time through the descriptor it checked the token on, and claim files are created exclusively.

## 0.1.0

### Minor Changes

- 9f5a029: First release. Cross-process exclusive file locks for Node.js, in two shapes on one mechanism:
  
  - A held lock: `claimLock(path, content, { isStale })` writes the content and a random token to a temp file and hard-links it into place, so the lock never exists empty. A lock the rule judges stale is taken over through a marker named from a hash of its content, so one reaper wins and a fresh lock is never deleted. `touchLock`, `updateLock` and `releaseLock` act only while the lock still holds the claim's token.
  - Ready-made rules: `holderGone(pids)`, stale once no recorded pid is alive (`pidAlive`), and `untouchedFor(ms)`.
  - A short critical section: `withLock(path, fn, { staleMs, timeoutMs, retryMs, isStale })` runs a synchronous `fn` holding the lock and throws `LockTimeoutError` when it stays held. Its rule is the lock's age unless `isStale` names another.
