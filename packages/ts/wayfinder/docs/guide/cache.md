---
title: The cache
sidebar:
  order: 6
description: Where stored probe results live, when they are used, and when they go stale.
---

Some runners are slow to read. moon starts its toolchain and sbt starts a
JVM. wayfinder keeps the last answer per repository and runner, so the
interactive surfaces can show something at once.

## Who reads the store

- **The terminal UI and `way serve`** always start from what was last shown,
  then probe in the background and update in place. Each `list`, `query` and
  refresh saves the catalog it showed in one file
  (`<cache>/views/v1/`), and a start draws it before reading anything else.
  It is drawn only under the same trust and settings that produced it.
  Without it, a start probes and shows each runner as it answers. The store
  is not read first: that detects the project and hashes each runner's
  files, which takes as long as the probe's own detection.
- **`way list` and `way query`** re-probe on every run, so a script
  gets what the repository has now. These runs also write the store.
- **Every probe** answers first and writes the store after: the files each
  runner read are hashed and each entry is written in one step, in the
  background. `way` waits for those writes before it exits. A runner whose tool
  was killed, by Ctrl-C or a time limit, can answer with less, so its answer is
  not stored. A listing stopped by Ctrl-C is not saved either. A listing in
  which a tool only hit its time limit is saved as it was shown.
- **`--cached`** makes `list`, `query` or `run` answer at once from the
  saved listing, without checking whether files changed since its
  `storedAt`, and says so on stderr:

```text
way: --cached: the last listing, 35s old; files changed since storedAt are not checked
```

  With no saved listing it reads the store, checks each runner's files, and
  names the stale runners:

```text
way: --cached: just (stale: its files changed, 35s old; refresh usually about 149ms); not cached, probed now: github-actions
```

`--cached` against an empty store probes, stores the result, and says so.
The `list` and `query` documents say which happened: `source` is `fresh` or
`cached`, and `storedAt` is when the oldest stored rows were probed (null when
fresh). Both carry a `cache` array beside the rows. See
[The task model and JSON](task-model.md#the-cache-array).

`Ctrl+R` in the terminal UI and **Refresh** in the web view always run a
real probe. In the web view the polls join a probe that is already running;
a Refresh starts its own. A task from a saved or stored listing is probed
again before it runs (`run --cached`, Enter before the first probe ends, Run
in the web view), and a task that changed is refused.

## States

Each runner's stored answer is in one of three states:

- **fresh**: the stored answer still holds.
- **stale**: the answer was used and is out of date.
- **miss**: nothing was stored, so the runner is probed now. A document shows
  it as the `fresh` answer that probe gave, with its `probeMs`.

A stale answer has a reason:

- `changed`: a file the probe depended on changed.
- `max-age`: an exec runner's entry is older than four hours.
- `excludes`: `excludePaths` changed since the probe.
- `exec`: the probe ran with execution allowed and this run does not allow
  it, or the reverse. An entry probed with execution is not served to a run
  without it.
- `version`: another `@osdlc/system-model` version made the probe.
- `tool`: the tool's binary moved, changed size or mtime (an upgrade, say),
  or was installed or removed.

## Measured cost

Each runner's probe time is measured in this repository. The estimate is the
median of the last five probes. A runner whose estimate is 1.5 seconds or
more is marked slow here, and the surfaces call that out more loudly. A
runner never measured here has no estimate, and the surfaces say
`never timed here`.

## Invalidation

A stored entry carries a content hash over the files the probe depended on,
not an mtime. Touching a file, or rewriting it with the same bytes, does not
invalidate it. The exception is a file over 4 MiB, which no runner reads: its
size and mtime stand in for its bytes.

For a parse runner the coverage is close to exact. Every file it reads is
recorded, and every file pattern it lists is re-expanded on each read, so a
new matching file also invalidates the entry.

For an exec runner it is incomplete. The tool reads files the runner never
opens, such as each project's `moon.yml`. A runner's `watch` patterns cover
some of that, and exec entries also expire after four hours.

A task list can still change with no watched file changing, for example
through a global tool config or an environment variable. Treat a cached
answer as a good guess, not a proof.

A fingerprint covers at most 256 paths. A run that hits the cap adds an
`info` diagnostic to the runner's report.

## Where it lives

`$XDG_CACHE_HOME/wayfinder/`, or `~/.cache/wayfinder/` when that variable is
unset, or `$WAYFINDER_ROOT/cache/wayfinder/` when `WAYFINDER_ROOT` is set. See
[Paths](configuration.md#paths). Losing it costs one slow probe. `way clean
--cache` removes it.

The cache is separate from the trust store and plays no part in deciding
execution. A cached answer is never a trust grant, and clearing the cache does
not change what is trusted. A runner withheld for lack of trust, or one that
errored, is never stored. See [Trust and execution](trust.md).
