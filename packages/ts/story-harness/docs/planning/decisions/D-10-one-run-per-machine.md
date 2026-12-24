---
id: D-10
type: decision
state: proposed
created: 2026-12-24
---

# D-10: One run per machine

## Decision

- `story-shots` takes a lock file before it starts a container, in every mode,
  and a second run waits for it with no time limit. The file is
  `story-shots.lock` in the system's temp folder.
- `STORY_SHOTS_LOCK` names another file, or `off` for no lock.
- The lock is a held lock from `@osdlc/file-lock`. It records the holder's pid
  and start time, so the lock of a killed run is taken over at once.
- Arguments, the build and Docker are checked before the wait, so a mistake is
  reported at once.
- On SIGINT, SIGTERM or SIGHUP the command stops its container, and releases
  the lock once the container is gone. A second signal gives up on a container
  that does not stop, as with a stuck engine.

## Why

- Each run starts six Chromium workers, on a Mac under emulation. Two runs at
  once crashed pages ("Target crashed").
- `flock` and `lockf` each exist on one of the two supported systems only, and
  a lock in a repository does not cover the machine.
- The container ignores a signal that Docker passes on to it. Before this, an
  interrupted run left its container shooting, which the next run would then
  have run beside.

## Consequences

- Waiting runs start in no set order.
- A run killed with SIGKILL cannot stop its container, and the next run starts
  beside it. `docker ps --filter name=story-shots-` finds it.
- The temp folder is per user on macOS and shared on Linux. Where two users
  share a Linux machine their runs queue too, and one user cannot take over a
  lock that another's killed run left in `/tmp`: the command says which file to
  remove.
- The lock does not reach across machines, or containers with their own temp
  folder.
