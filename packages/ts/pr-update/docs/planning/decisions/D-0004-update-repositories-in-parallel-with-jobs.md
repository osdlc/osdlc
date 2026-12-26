---
type: decision
schema_version: '2'
id: D-0004
title: Update repositories in parallel with --jobs, in one process
state: open/proposed
created: '2026-11-19'
last_reviewed: '2026-12-25'
tags:
  - pr-update
  - concurrency
  - cli
---
# Update repositories in parallel with --jobs, in one process

## Summary

`update --jobs <n>` (and `pr_update.jobs`, default `1`) updates up to `n`
repositories at once, in one process. The 2026-11-19 proposal was one child
process per repository, because the engine was synchronous. Its update steps
have since become asynchronous
([#1340](https://github.com/osdlc/osdlc/issues/1340)), without the break to
host ports that ruled that way out, so the plain loop with a limit now works
and is chosen instead.

^summary

## Context

Raised in osdlc/osdlc#848. A run over a dozen repositories is dominated by
fetches, verify runs and repair calls. Repositories share no state: the
attempts store is per-repository files or compare-and-swap refs, and the
lease is a compare-and-swap ref, so parallel repositories need no new locking.

What the code did when this was first written, before #1340:

- `runUpdate` loops `for (const [repo, ...] of groups)` and awaits
  `updateAll` for each. Within a repository the PRs stay sequential, parent
  first, in one worktree.
- `updateAll` runs on typed-git's synchronous `Git`. `RunVerb` returns a
  `CommandResult`, not a promise. `Ports.lease` and `AttemptStore` are
  synchronous too. About 38 `git.*` calls in `update/execute.ts` and both
  `runVerb` call sites are blocking.
- The only awaited work in the loop is `resolveVerifyVerbs` and the repair
  port, which is the agent run. Those can overlap; the git and verify work,
  which is most of the minutes, cannot.
- typed-git has an `AsyncGit` with the same methods, and command-seam has
  `spawnRunnerAsync`, so an async executor is possible.
- `--confirm-push` reads the terminal synchronously and must force `jobs` to
  `1`. Output must stay readable, and JSON stays keyed by `repo` and `number`.
- A forwarded signal (`forwardedSignal()`) must stop new PRs in every
  repository.

## Options considered

Criteria, written before the options: (1) the work really overlaps, not only
the awaits; (2) the diff to a 1100-line executor stays reviewable; (3) every
`Ports` seam a library host supplies keeps working; (4) a signal and
`--confirm-push` behave as they do now.

### A. `Promise.all` over the repository loop

Smallest diff, about 30 lines. Fails criterion 1: the synchronous calls block
the event loop, so only the repair agent and verb resolution overlap. It would
look like parallelism and give almost none.

### B. Make the executor asynchronous (chosen 2026-12-25)

Move `updateAll`, `execute.ts`, the verify runner, `Lease`, `AttemptStore` and
`Generator`/`Resolver` seams to promises, on `AsyncGit` and
`spawnRunnerAsync`. Meets criterion 1 inside one process and shares the signal
state naturally. Fails 2 and 3: it changes the type of every host-supplied
port, a breaking change to the public API, and touches most of
`update/*.ts` plus its tests (well over 600 lines of non-test code). It could
be worth doing for its own sake, but not as the way to get `--jobs`.

What changed: a host port that may return a promise still accepts one that does
not, so widening `RunVerb`, `Generator.run` and `locate` breaks no host that
supplies them. `Lease` and `AttemptStore` stay synchronous, since each call is
short. The diff is large but mechanical: the git calls of `execute.ts` are
awaited, in the same order.

### C. One child process per repository (the 2026-11-19 proposal)

The CLI, when `jobs > 1`, runs the survey as today, then spawns at most `jobs`
children of its own binary, each `update --repo <r> --pr <selectors> --jobs 1
--output json` with the parent's other flags. It waits for them with the
async runner, and merges the JSON reports into one `UpdateOutput`. Text output
is rendered from the merged report, so it is not interleaved. Meets 1 (real
processes) and 2 (the new code is a fan-out module and a merge, and the
executor is untouched). Criterion 3 holds because nothing in a host's `Ports`
changes: the host calls `runUpdate` per repository itself if it wants the same.
Criterion 4: `--confirm-push` is refused with `--jobs > 1` as a usage error,
and a signal is forwarded to the children by command-seam's runner.

Costs: each child re-fetches and re-surveys its repository, so a repository
is surveyed twice, and child processes need the same seams (`gh`, git
runners) the parent had, so it works only for the standalone defaults. A test
double supplied through `CliSeams` does not cross the process boundary.

### D. Worker threads

Same isolation as C, but `Ports` are functions and cannot be posted to a
worker, so a host's ports would need rebuilding in each worker. Worse than C
without being simpler.

### E. Do nothing

`jobs` stays `1`. A host that wants parallelism calls `runUpdate` once per
repository from its own processes.

## Decision (proposed 2026-12-25)

Option B, then a loop over the repositories with a limit of `jobs`.

- `--jobs` beats `pr_update.jobs`; the default is `1`.
- `--confirm-push` and `repair.mode: interactive` read the terminal, so a run
  with either uses `1` and says so in a note, as the issue asks. The first
  proposal made `--confirm-push` with `--jobs` a usage error. With the note
  the prompt is not lost, and a configured `pr_update.jobs` does not make
  `--confirm-push` fail.
- Text and JSON are written when the run ends, in the order of the
  repositories, so output does not interleave. Notes go to stderr as they
  happen.
- An error that ends the run (the project root's lease, say) starts no further
  repository or PR. The repositories under way finish the PR they are on and
  remove their worktrees first.
- A forwarded signal starts no further PR in any repository, as before. The PRs
  under way get up to 5 seconds to finish and clean up, then the process exits.
  A run cut off there can leave a run worktree, which the next run clears, a
  lease, which expires, and a verify or push still running, unless the signal
  reached it too, as Ctrl-C in a terminal does.
- Repositories served from one git directory are updated one after another, since
  they share its refs and the run's scratch branch. With any `jobs`, they take
  their turn together, at the place of the first. The report keeps `--repo` order.

## Consequences

- One survey, and every host seam and test double works as it does with one
  repository.
- The survey, its fetches and the making of clones still read one repository
  at a time, and block the event loop. So do the attempt record, the lease, and
  the keeping and removing of worktrees, which are short.
- A repair in `terminal` mode waits for its session in one blocking call, so
  the other repositories pause until it ends.
- A host that supplies no `UpdateEnv.gitAsync`, or a `runVerb` that returns no
  promise, gets correct runs and little overlap.
- Options C and D would run the survey in parallel too. They stay open if the
  survey turns out to be what a large run waits for.
