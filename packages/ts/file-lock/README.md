# @osdlc/file-lock

Cross-process exclusive file locks for Node.js. No dependencies beyond Node's
own `fs`, `crypto` and, to read a process's start time where `/proc` cannot,
`child_process`.

There are two shapes, built on one mechanism:

- **A held lock**, `claimLock`, for something a process owns for as long as
  it runs: a port lease, one loop per repository, one digest per session. The
  lock names its holder, and you choose when a holder counts as gone: its
  process exited, or it stopped touching the lock.
- **A short critical section**, `withLock`, for a re-read, check and rewrite
  of one file that two processes may do at once.

## Why

Two processes that read a file, change it and write it back can lose each
other's change. A lock file next to the data stops that, but the simple
versions break in ways that only show up under load or after a crash:

- An `O_EXCL` create followed by a write can leave an empty lock if the
  process dies between the two. Nobody can tell whose it is.
- "Delete the lock if it looks stale" lets a slow waiter delete the fresh lock
  that a faster waiter just took, so two holders run at once.
- "Delete the lock on exit" lets an owner whose lock was taken over delete the
  new holder's lock.

This package closes each of those. A claim writes the whole content to a temp
file and hard-links it into place, so the lock never exists empty. A stale lock
is taken over through a marker that only one reaper can create, and it is
removed only if it still reads exactly as it did when it was judged stale.
Every claim carries a random token, and release, touch and rewrite act only
while the lock still holds that token.

When not to use it:

- The lock must hold across machines, or the directory is on a network file
  system. `link()` and `rename()` are relied on to be atomic. For workers on
  several machines that share a git remote, use
  [`@osdlc/ref-lease`](../ref-lease/README.md).
- You need a shared (reader) lock, or a lock the kernel drops when the process
  dies. Those are OS advisory locks (`flock`, `fcntl`), which Node has no
  built-in binding for.
- The section is async and long. `withLock` blocks the thread while it waits.
  Use `claimLock` and `releaseLock` around async work instead.

## Guide

The [guide](https://github.com/osdlc/osdlc/blob/main/packages/ts/file-lock/docs/guide/getting-started.md) walks through the problem with
timelines and examples: [getting started](https://github.com/osdlc/osdlc/blob/main/packages/ts/file-lock/docs/guide/getting-started.md),
[choosing a staleness rule](https://github.com/osdlc/osdlc/blob/main/packages/ts/file-lock/docs/guide/staleness.md) and
[how it works](https://github.com/osdlc/osdlc/blob/main/packages/ts/file-lock/docs/guide/how-it-works.md) on disk.

## Install

```sh
npm install @osdlc/file-lock
```

`pnpm add @osdlc/file-lock` and `yarn add @osdlc/file-lock` work too.

ESM only. Node.js 22 or later. Bun also works.

## Quick start

```ts
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { claimLock, holderGone, releaseLock, withLock } from '@osdlc/file-lock'

const dir = mkdtempSync(join(tmpdir(), 'file-lock-'))

// A short section: no other process runs it on this file at the same time.
const counter = join(dir, 'counter')
writeFileSync(counter, '0')
withLock(`${counter}.lock`, () => {
  writeFileSync(counter, String(Number(readFileSync(counter, 'utf8')) + 1))
})

// A held lock: ours until this process exits, or until we release it.
const lease = join(dir, '4000.lease')
const claim = claimLock(
  lease,
  { pid: process.pid },
  { isStale: holderGone<{ pid?: number }>((c) => [c.pid]) },
)
if (claim.ok) {
  // ... use the port ...
  releaseLock(lease, claim.token)
} else {
  console.log('held by', claim.holder?.content?.pid)
}
```

## The held lock

`claimLock(path, content, { isStale, mode? })` writes `content` as
JSON, with a fresh `token` field added, and returns `{ ok: true, token }` when
it took the lock. When the lock is held, it reads it and asks `isStale`:

- `false`: the holder is live. The result is `{ ok: false, holder }`, where
  `holder` is a `HeldLock`: the parsed `content` (null when the file is not
  a JSON object, or its `token` is not a string), the `mtimeMs`, and the
  `raw` text.
- `true`: the lock is taken over and the claim is tried again. When several
  claimants take over one stale lock at once, one of them wins and the others
  see it as the live holder.

`{ ok: false, holder: null }` means the lock could not be settled: it kept
changing under every attempt, or it is stale and another claimant's takeover
is still in progress. Try again shortly. The directory must exist; any error
other than "already held" is thrown. That includes `EPERM` for a stale lock
that this process may not delete, such as another user's in a sticky directory
like `/tmp`. (On Windows, `EPERM` or `EBUSY` in a takeover means a file in use,
so there the result is `holder: null`.)

The held lock is read only if it is a regular file: `lstat` checks that before
it is opened, and `fstat` again after. Anything else at the path, a symlink, a
directory (such as one left by an older mkdir-based lock), a FIFO or a socket,
throws a `NotALockError` at once, with the `path` and its `kind`: `symlink`,
`directory` or `other`. `isStale` never sees it, a symlink is never followed,
and a FIFO or device is never opened. So does a non-file at a stale lock's
takeover marker name, since it would block every takeover of that lock.

`mode` sets the lock file's permission bits, such as `0o600` for a lock only
its owner can read. It is applied exactly, so the umask does not narrow it, and
the lock keeps it through updates and the release. (The system may still drop
the setgid bit, for a file whose group this process is not in.) A takeover makes a new lock,
with the taker's `mode`. It must include `0o400`: a lock its owner cannot read
could never be checked or released, so such a mode throws a `RangeError` before
anything is written. Without `mode` the file gets `0o666` less the umask, as any
new file does.

The content is read back unchecked, cast to the type you name, so a rule should
check the type of each field it reads. A lock written by another program
without a `token` still reaches the rule with its fields, but no token
releases it.

With the token in hand:

- `touchLock(path, token)` refreshes the lock's mtime: a sign of life for an
  `untouchedFor` rule. Run it on a timer for long work.
- `updateLock(path, token, update)` replaces the content, keeping the token.
  `update` gets the current content and returns the new fields. The new file
  is renamed into place, so a reader never sees it half written. An error
  thrown by `update` is thrown to you, and the lock is left as it was.
- `releaseLock(path, token)` removes the lock. It renames the lock aside
  first and checks the token there, so the file it removes is exactly the
  file it checked.

Each acts only while the lock still holds `token`, and returns whether it did
anything. An owner whose lock was taken over, or whose lock is gone, gets
`false` and leaves the new holder's lock alone. Something that is not a lock
file at the path holds no token, so it gets `false` too and is left as it is.
Any other error, such as `EACCES` or `ENOSPC`, is thrown rather than reported
as a lost lock.

`readHeldLock(path)` reads the lock as a claim reads a held one, and changes
nothing: the `HeldLock` a claim would hand `isStale`, from one open of the
file, with the content parsed by the same rules (null when it is not a JSON
object, or its `token` is not a string). Pass it to your rule to learn what a
claim would decide, for a report or a dry run. It throws `NotALockError` for
anything but a regular file, and the open error otherwise (`ENOENT` when there
is no lock).

The types are `LockContent`, `HeldLock`, `LockClaim`, `ClaimOptions` and
`StaleRule`. `NotALockError` is the error class, and `NotALockKind` the type of
its `kind`.

## Staleness rules

`isStale` is any function of a `HeldLock`. Two are ready-made:

- `holderGone(pids, { alive?, startedAt?, toleranceMs? })`: stale once no
  holder that `pids` reads from the content is alive. A lock whose content
  cannot be parsed is never judged gone by this rule. `alive` defaults to `pidAlive(pid)`, which
  sends signal 0 and counts `EPERM` (another user's process) as alive.
  `HolderGoneOptions` is its options type. A pid can be recycled by a later
  process, which would keep the lock held: record the holder's start time and
  have `pids` return `{ pid, startedAt }` entries (the `Holder` type). Such a
  holder counts as alive only while `sameProcess` says so, and `startedAt`
  and `toleranceMs` are passed to it; see
  [Process start times](#process-start-times).
- `untouchedFor(ms, now?)`: stale once the lock was not written or touched for
  more than `ms`. A live holder that outlasts `ms` without touching loses the
  lock, so keep `ms` far above the longest hold.

## Process start times

A pid only names a process until it exits; then the OS can give it to an
unrelated one. Record when the holder started, and compare:

```ts
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  claimLock,
  holderGone,
  processIdentity,
  processStartedAt,
  releaseLock,
  sameProcess,
} from '@osdlc/file-lock'

type Owner = { pid: number; startedAt: string | null }

const dir = mkdtempSync(join(tmpdir(), 'owner-'))
const lock = join(dir, 'job.lock')
const me: Owner = { pid: process.pid, startedAt: processIdentity(process.pid) }
// A later process that reuses this pid started later, so it does not hold the lock.
const isStale = holderGone<Owner>((o) => [{ pid: o.pid, startedAt: o.startedAt ?? undefined }])

const claim = claimLock(lock, me, { isStale })
if (claim.ok) releaseLock(lock, claim.token)
rmSync(dir, { recursive: true, force: true })

// Start times other tools record work too: ISO time, epoch seconds, or `ps -o lstart` text.
sameProcess(process.pid, 'Sun Nov  1 01:30:00 2026')
new Date(processStartedAt(process.pid) ?? 0).toISOString() // when this process started
```

- `processIdentity(pid, options?)`: what to record. On Linux it is the boot
  id and the start time in kernel ticks (`linux:<boot id>:<ticks>`), which
  neither a change to the wall clock nor the time zone moves; elsewhere
  `start:<ms>` (which can move with the wall clock where `ps` derives it from
  the boot time, as on the BSDs). Null when it cannot be read, including in a
  pid namespace whose `/proc` is not its own.
- `processStartedAt(pid, options?)`: when the process started, in ms since
  the epoch, rounded down to a whole second; null when there is no such
  process or its start time cannot be read. On Linux it reads `/proc`; on
  macOS it runs `ps` in UTC and the C locale. It never reads clock text in the
  local zone or language. Null is not proof the process is gone (another pid
  namespace cannot see it); ask `pidAlive`. On Linux the result moves if the
  wall clock is set, so record `processIdentity` instead. `ProcessStartOptions`
  is the options type of both: replace the `ps` call (a `PsRunner`), the
  platform or the `/proc` root.
- `sameProcess(pid, startedAt, options?)`: false only when the pid is gone, or
  belongs to a process that started more than 2 s after `startedAt` (or, for
  a Linux identity, after it at all, or in another boot). A pid is reused
  only after its holder exits, so a reuser always starts later; a process
  that started earlier is taken for the holder, so a writer that recorded an
  instant later than its start, such as when it took the lock, keeps it.
  Zoneless `ps` text is the exception: it must be the process's own start, so
  record it only as `ps -o lstart` printed it. When either start time cannot
  be read, true: the owner cannot be ruled out, and a reused pid keeps the
  lock held, as with `pidAlive`. Record `processIdentity(process.pid)` to get
  the protection. `startedAt` may be ms or seconds since the epoch, an
  ISO-8601 time with a zone, or what `ps -o lstart` printed in the C locale
  in any time zone, which matches when it is the real start time in some
  zone. So the writer's zone need not be known, and the repeated hour of a
  daylight-saving change cannot make a live owner look gone.
  `SameProcessOptions` adds the `alive` and `startedAt` probes, and
  `toleranceMs`, which widens the 2 s after an instant for one read from a
  wall clock that may have been stepped. It does not widen the match of
  zoneless `ps` text, whose time-zone offsets are only 15 minutes apart, nor
  the check of a Linux identity, which counts ticks since boot. A
  `toleranceMs` that is not a finite number of 0 or more throws a
  `RangeError`, from `sameProcess` and when `holderGone` builds its rule.

The approach follows `@rushstack/node-core-library`'s `LockFile`, whose
start-time helpers are internal there.

## The short section

`withLock(path, fn, { staleMs?, timeoutMs?, retryMs?, isStale?, mode? })` runs
`fn` holding the lock at `path` and releases it when `fn` returns or throws.
The lock records this process's `pid` (`SectionHolder`), and its rule is
`untouchedFor(staleMs)` unless you pass `isStale`.

| option | default | meaning |
|---|---|---|
| `staleMs` | 10 s | a lock untouched for longer is a killed holder's |
| `timeoutMs` | 30 s | give up after waiting this long; 0 tries once |
| `retryMs` | 5 ms | pause between attempts |
| `isStale` | `untouchedFor(staleMs)` | replaces the age rule, for example `holderGone((h) => [h.pid])` for a section that may run long |
| `mode` | `0o666` less the umask | the lock file's permission bits, as for `claimLock` |

When the lock stays held, it throws `LockTimeoutError`, whose message is
`timed out waiting for lock <path>`, with the `path` and the `holder` its last
attempt found, or null when that attempt could not settle the lock. Something other than a lock file at the path throws `NotALockError` at
once instead of waiting out `timeoutMs`, and so does any other error
`claimLock` would throw. `LockOptions` is the options type.

Waiting blocks the thread with `Atomics.wait`, so the section is for short,
synchronous work. `fn` must not be async: the lock would be released when it
returns its promise, so a `fn` that returns one is refused with a `TypeError`.
If a section outlasts `staleMs` and another waiter takes the lock over, the
section still returns normally; pass a `holderGone` rule as `isStale` when a
section may run long.

## Read-modify-write with `@osdlc/etag-write`

[`@osdlc/etag-write`](../etag-write/README.md) is not a lock. `writeCas` checks
the etag and then renames, so two processes writing at once can still both
pass the check, and one of them loses its update. `atomicWrite` alone never
checks. For a file that more than one process rewrites, take the lock first,
then read, change and write inside it. The atomic write still matters inside
the lock: a reader that takes no lock, or a crash mid-write, must never see a
torn file.

```ts
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { atomicWrite, etagOfFile, writeCas } from '@osdlc/etag-write'
import { withLock } from '@osdlc/file-lock'

const path = join(mkdtempSync(join(tmpdir(), 'file-lock-rmw-')), 'state.json')
atomicWrite(path, JSON.stringify({ runs: 0 }))

withLock(`${path}.lock`, () => {
  const seen = etagOfFile(path)
  const state = JSON.parse(readFileSync(path, 'utf8')) as { runs: number }
  // Other lock-takers wait here. writeCas still refuses the write if a
  // writer that does not take the lock (a person in an editor) changed it.
  writeCas(path, JSON.stringify({ runs: state.runs + 1 }), seen)
})
```

## Behaviour to know

- **Files beside the lock.** A claim creates `<path>.new-<uuid>` exclusively and removes it
  before returning (`withLock` writes it once and keeps it while it waits). A
  release renames the lock to `<path>.release-<uuid>` for microseconds. A
  takeover creates `<path>.stale-<24 hex digits>` for microseconds. A process
  killed in between can leave any of them behind. A marker is an empty file of
  its own. One whose lock is still there blocks the takeover of that lock until
  its mtime is `MARKER_STALE_MS` (10 s) old; then the next claimant removes it.
  A marker left after its lock was removed blocks nothing and is safe to delete.
- **The content is pretty-printed JSON** with a trailing newline. A claim puts
  the `token` field last, unless the content has a `token` of its own, whose
  place it takes. A field that an update adds to the current content comes
  after it.
- **`updateLock` checks the token, then renames.** A takeover that lands
  between the two is overwritten. A rule that never judges a live holder stale,
  such as `holderGone`, closes that window.
- **A release that meets another user's lock can replace a newer one.** When a
  lock is taken over in the instant between `releaseLock`'s token check and its
  rename, it is hard-linked back, which never replaces a newer claim. Linux
  refuses to link another user's file that this process may not write
  (`fs.protected_hardlinks`), so that lock is renamed back, and a claim landing
  in the same microseconds is replaced.
- **A takeover removes only the lock it judged:** the same bytes and the same
  mtime, so a holder that touches its lock just in time keeps it.
- **A reaper paused mid-takeover for longer than `MARKER_STALE_MS`** (a
  suspended laptop, a stopped process) has its marker cleared as a dead
  reaper's. If another claimant then replaces the lock, the paused reaper can
  remove the new lock when it resumes. A pause of 10 s inside a few
  microseconds of work is the only way in.
- **Symlinks at the lock path are not followed.** The path is checked with
  `lstat`, then opened with `O_NOFOLLOW`, and `touchLock` sets the time through
  the descriptor it read the token from, so nothing reads or touches a file the
  lock path points elsewhere to. On Windows, which has no `O_NOFOLLOW`, only
  the `lstat` check guards this, so a symlink swapped in just after it is
  followed.
- **Keep locks in directories only their users can write.** The marker's name
  comes from the lock's content, so anyone who can write the directory can
  create it and hold off a takeover for 10 s at a time. Anyone who can write
  the directory can also put a symlink or directory at the lock path; a claim
  then throws `NotALockError` rather than being misled, but it cannot take the
  lock until that is removed. The package does not check the directories above
  the lock for symlinks.
- **`withLock` decides staleness by age.** A live holder whose section
  outlasts `staleMs` loses the lock to the next waiter, and both then run.
- **Hard links are required.** A file system without them (some FUSE and
  network mounts) fails the claim with the error `link()` throws.

## How it compares

| | `@osdlc/file-lock` | `proper-lockfile` | OS advisory lock (`flock`) |
|---|---|---|---|
| Lock never exists empty or half written | yes | yes (a directory) | yes |
| Holder recorded in the lock | yes | no | no |
| Stale when the holder process is gone | yes (`holderGone`) | no | yes (the kernel drops it) |
| Tells a reused pid from its holder | yes (`sameProcess`) | no | yes |
| Stale when untouched for a while | yes (`untouchedFor`) | yes | no |
| Release refuses to delete another holder's lock | yes (token) | no | yes |
| Shared (reader) locks | no | no | yes |
| Works without a native addon in Node | yes | yes | no |
| Async API | no (`claimLock` is sync and fast) | yes | depends on the binding |

This comparison is from each package's documentation. Pick `proper-lockfile`
for an async, mtime-refreshed lock with no holder check. Pick an OS lock when a
native addon is acceptable and the kernel should release the lock on exit.

## Rust

The crate [`osdlc-file-lock`](https://github.com/osdlc/osdlc/tree/main/packages/rust/osdlc-file-lock)
implements the same protocol, so a Rust process and a Node.js process can hold
one lock file in turn: a lock written by either is claimed, taken over and
released by the other. The two form the `file-lock` family, held to one
[conformance suite](https://github.com/osdlc/osdlc/tree/main/packages/conformance/file-lock),
whose `SPEC.md` states the protocol. The crate's README lists what each has that
the other does not. Two failures are handled only here so far: the crate reports
a stale lock it may not delete as held by nobody it can name, and its release
does not rename back a lock that the system will not hard-link.

## Stability

The package is 0.x, so any minor release may break the API. Within that, each
export is stable or experimental. A breaking change to a stable export is
listed in the CHANGELOG under "Breaking". Any release may change or remove an
experimental export.

The experimental exports:

`processIdentity`, `processStartedAt`, `sameProcess`, `ProcessStartOptions`,
`SameProcessOptions`, `PsRunner` and `Holder`.

## Runtimes and platforms

Node.js 22 or later, ESM only. Bun works too, through the compiled `dist/`.
The tests run on Linux, macOS and Windows. A failure on Windows is reported but
does not block a release, and the tests of symlinks, FIFOs, sockets, file modes
and files that may not be deleted are skipped there. Node has no `O_NOFOLLOW` on Windows, so a symlink
swapped in at the lock path between the `lstat` check and the open is followed.
`processStartedAt` returns null on Windows, so `sameProcess` falls back to
`pidAlive` there.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
