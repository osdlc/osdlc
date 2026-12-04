---
id: D-03
type: decision
state: proposed
created: 2026-11-12
---

# D-03: A process is its pid and its start time

## Decision

- The package tells a holder from a later process that reuses its pid by the
  process's start time. `processIdentity(pid)` gives what to record,
  `processStartedAt(pid)` the start as an instant, and
  `sameProcess(pid, startedAt)` compares either with what a lock recorded.
  `holderGone` uses `sameProcess` for a holder returned as
  `{ pid, startedAt }`.
- On Linux the identity is the boot id and the start in kernel ticks
  (`linux:<boot id>:<ticks>`), compared directly: a change to the wall clock
  moves the boot time in `/proc/stat`, and every instant derived from it, but
  not the ticks. Another boot id means the holder ended at a reboot.
  Elsewhere it is `start:<ms>`.
- `/proc` is trusted only when its `self` entry names this process. A `/proc`
  mounted for another pid namespace describes other processes under the same
  numbers, and `ps` reads the same `/proc`, so the start time is then unknown
  rather than read from `ps`.
- A start time is read as a number, never as clock text in the local zone or
  language: on Linux from `/proc/<pid>/stat` and the boot time in
  `/proc/stat`, with no subprocess; elsewhere from `ps -o lstart` run with
  `LC_ALL=C` and `TZ=UTC0`, read as UTC. Windows has no reading.
- A recorded start may be an instant (ms or seconds since the epoch, or
  ISO-8601 with a zone), or zoneless `ps -o lstart` text, which matches when
  it is the real start time in some real time-zone offset. Against an
  instant, only a process that started more than two seconds after it counts
  as a different one: a pid is reused only after its holder exits, so a
  reuser always starts later, and a writer that recorded something later
  than its start (when it took the lock) is not mistaken for a reuser. A
  caller can widen that margin with `toleranceMs`; zoneless text keeps two
  seconds, since a margin near half the 15-minute offset step would match
  any text within the range of real offsets.
- When either start time cannot be read, `sameProcess` answers true. A lock
  held a little too long costs less than a live holder's work taken over.
- The `ps` call is the caller's to replace (`PsRunner`), so a host that runs
  every subprocess through its own seam can keep doing so. The default is
  Node's `spawnSync`, since the package has no dependencies.
- The new exports are experimental until a second consumer, repo-cleaner's
  process probe, has used them.

## Why

- `pidAlive` alone keeps a lock held by a reused pid, and the staleness guide
  told callers to write their own start-time rule. repo-cleaner, sdlc, and
  `@osdlc/agent-seat` each needed one, and the two that existed read
  `ps -o lstart` as local time. That text names two moments in the repeated
  hour of a daylight-saving change, and cannot be read at all in a locale
  whose day and month names are not English
  ([osdlc#679](https://github.com/osdlc/osdlc/issues/679)).
- The design follows `@rushstack/node-core-library`'s `LockFile` (MIT), which
  solves the same problem for Rush. Its helpers are exported "for unit tests
  only", so depending on them is not an option, and the package brings eight
  dependencies.
- Matching zoneless text in any time zone lets a lock written by another
  program, in a zone this process does not know, still be checked. The
  repeated hour of a daylight-saving change is two offsets of one moment, so
  it matches too.
- No npm package does this: `pidusage` reads a process's age the same way but
  is asynchronous and built for CPU and memory sampling, and `ps-list` and
  `process-exists` give no start time.

## Consequences

- A live process that reuses a holder's pid at a start time a whole number of
  quarter hours from the recorded zoneless text (within twelve to fourteen
  hours) is taken for the holder. An instant has no such gap, so writers
  should record `processIdentity(process.pid)` rather than `ps` text.
- On Linux, a wall clock set forward by more than two seconds while a holder
  runs (time sync after a VM resumes, say) moves an instant-recorded holder's
  start later, so it looks replaced. A holder recorded with
  `processIdentity` is not affected; hence the advice to record it. Where
  `ps` derives the start from the boot time, as on the BSDs, the `start:<ms>`
  identity has the same weakness. A caller that records an instant can pass
  a wider `toleranceMs` to `sameProcess` or `holderGone`, at the cost of
  taking a reuser that starts within it for the holder.
- Zoneless `ps` text is matched both ways, since its zone is unknown: it must
  be the process's own start as `ps -o lstart` printed it, in a whole
  quarter-hour zone. Text written later, or in a custom zone such as
  `XYZ-5:07`, makes a live holder look replaced.
- A start time in a form `sameProcess` cannot read gives no protection: the
  holder is judged on its pid alone.
