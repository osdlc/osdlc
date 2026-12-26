---
id: D-11
type: decision
state: accepted
created: 2026-12-25
---

# D-11: A locked read-only posture

## Decision

- `permissions.locked` holds a `read-only` call to a posture that is safe over
  text and repositories the caller does not trust. It is one switch, not one
  option per CLI flag.
- It is never approximated. An agent that cannot express it is an error at
  plan time, not a note. So is a field of the spec that would loosen it,
  `extraArgs` included.
- Only claude can express it today.
- `planCall` and `callAgent` also check that the plan has a `native` note for
  `permissions.locked`. An adapter written elsewhere that does not know the
  field is refused.
- A `context.files` entry outside the working directory and `context.dirs` is
  an error too: the agent is refused the read, and would answer without it.
- The environment is the host's, with one exception: a locked plan sets
  `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD` to `0` over any other value.
  Set to 1, it makes claude load `CLAUDE.md` and rules from `context.dirs`.
- It needs `mode: 'read-only'`. Any other mode is refused.
- `inheritEnv` and `unsetEnv` take a prefix, written with a trailing `*`.

## Why

- Every other field is best effort, and the caller reads the notes. A security
  boundary that a caller must check the notes for is one that gets missed.
- Separate options for `--restricted`, `--setting-sources`, `--settings` and
  the rest would let a caller set some and forget one. The posture is only as
  good as its weakest flag.
- `mode: 'read-only'` alone is `--permission-mode plan` on claude. Tried on
  Claude Code 2.1.358, it read a file outside the repository and ran the
  repository's own hooks and MCP server.
- codex's `--sandbox read-only` stops writes, but its shell can read the whole
  disk, so it does not meet the posture.
- A trailing `_` as the mark of a prefix was tried first in a host. `_` is
  itself a variable name, and a name may end in one.

## Consequences

- Refusals can be relaxed later without a break. A locked posture that may edit
  files would be a second mode that `locked` accepts.
- A claude too old to know `--restricted` exits with an unknown-option error, so
  the call fails and nothing runs unlocked.
- `tests/live-locked.test.ts` runs the installed claude over a hostile
  repository, with a local server in place of the model. It runs with the live
  tests, so run it when claude changes its flags.
