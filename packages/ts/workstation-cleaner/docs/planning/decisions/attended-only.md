---
type: decision
state: accepted
created: 2026-11-22
---

# It runs only when a person runs it

## Question

Should the first versions clean on their own: on a timer, or with no
person there to answer?

## Options

- **Ship unattended cleaning:** a `clean --auto` that deletes a safe subset
  without asking, a `schedule` command that runs it on a timer (a launchd
  agent on macOS), profiles of settings for it, and a plugin that closes
  idle coding-agent sessions.
- **Run only when a person runs it, and keep the rest for later.** Chosen.

## Decision

workstation-cleaner runs only when a person runs it: `status`, `plan`,
`clean`, `setup`, `report`, `serve`, `config` and `plugins`. `clean` shows the steps
and asks before it deletes, unless the person passes `--yes`. There is no
scheduled run, no `--auto`, no profiles and no plugin that closes agent
sessions. All four were built, then taken out before the first release.
Their code is kept in the repository's history, so they can come back.

## Why

- The safety rules (objections, the re-check, protests a person allows by
  name) should prove themselves in runs a person watches before any run
  deletes with no one there.
- A first version with fewer moving parts is easier to trust and to
  review.
- The plugin model stays whole. Every hook still exists, so a plugin
  written today works when unattended runs come back.

## Reopen if

- Manual `clean` has run long enough to trust its rules unattended. Then
  `clean --auto` can come back, and a `schedule` on top of it.
- One config file is not enough, and people need named sets of settings.
- Someone wants workstation-cleaner to close agent sessions again.
