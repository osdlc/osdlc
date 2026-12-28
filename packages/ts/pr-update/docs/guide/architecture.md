---
title: How pr-update runs
description: One run of pr-update update --apply followed through the code, where each thing lives, and the known problems.
---

pr-update brings open pull requests up to date with their base branch. For
each PR it rebases or merges, runs the verify command, optionally lets a repair
agent fix what broke, and pushes. This page follows `pr-update update --apply`
through the calls the code makes. It was mapped from the source at
`f5456df2`, not from the other docs; where the two disagreed, the code won and
the disagreement is listed under [Known problems](#known-problems). Its line
references were brought up to date in S16, at `252ee8725`, after the fixes
from the readiness reviews. Those above Known problems, and the open items'
lines, were moved again for the trust gate's move before the clone
([#1170](https://github.com/osdlc/osdlc/pull/1170)) and for the kept and run
tree owner checks ([#1181](https://github.com/osdlc/osdlc/pull/1181)).

File and line references are relative to `src/`.

## One run, start to finish

```mermaid
flowchart TD
  start(["pr-update update --apply"]) --> chk["Command-line checks<br/>umask · GIT_DIR refusal · --branch · flags"]
  chk -->|bad usage| x2(["exit 2"])
  chk --> cfg["Load pr-update.yaml + .local"]
  cfg -->|invalid| x14(["exit 14"])
  cfg --> rt{"Project config names commands:<br/>is this checkout trusted?"}
  rt -->|no| x21(["exit 21"])
  rt -->|yes| pre["Preflight<br/>git · gh or curl · the remote"]
  pre -->|tool missing| x22(["exit 22–25"])
  pre --> tg["Resolve targets<br/>this checkout + each --repo"]
  tg -->|each --repo| loc{"--repo: checkout on this machine,<br/>or a clone that exists?"}
  loc -->|yes| tty{"Trusted to run commands there?<br/>--apply in a terminal asks"}
  loc -->|"no: GitHub, checkout: local not set"| ttn{"Trusted to run commands there?<br/>--apply in a terminal asks"}
  tty -->|no| unt["Its PRs skipped: untrusted<br/>nothing cloned or fetched"]
  ttn -->|no| unt
  tty -->|yes| yours["Use that checkout"]
  ttn -->|yes| ok{"Clones allowed?<br/>flag, variable, machine file or first-run question"}
  ok -->|no| none["Skipped: no checkout"]
  ok -->|yes| clone["Lock and make a bare clone<br/>gh repo clone · fetch"]
  yours --> sv
  tg -->|this checkout| sv
  clone --> sv["Survey<br/>list open PRs · fetch · measure drift · pick rebase, merge or skip"]
  sv --> sel["Select PRs<br/>--pr · drafts · blocked stacks · failed-attempt limit"]
  sel --> kept["Settle kept trees<br/>--discard-kept · stale ones go · current ones skip the PR"]
  kept --> wt["Per repository: remove killed runs' scratch worktrees<br/>(git keeps a locked one) · in a clone, empty rr-cache · one run worktree at the base"]
  wt --> loop[["Per PR: next chart"]]
  loop --> rm["Remove the run worktree<br/>and scratch branch"]
  rm --> br["--branch: move the checkout<br/>to the pushed head, if nothing is lost"]
  br --> ap["Automatic prune<br/>when the run used the cache · what git will not remove is a failure"]
  ap --> done(["Report · exit 0, or 1 if any PR failed or conflicted"])
```

Without `--apply` the run goes through the same steps but pushes nothing,
keeps nothing and records nothing. It still fetches, takes clone locks, makes
worktrees, scratch branches and commits, and runs resolvers and verify. It
calls no repair and turns git's rerere off, even where the repository's config
turns it on, so it neither replays nor records a resolution. An `--apply` run
turns it off too, except in a managed clone (below).

Everything a run makes lives in pr-update's own directories, the project
root's included (see [Where each thing lives](#where-each-thing-lives)). In a
checkout's git directory a run writes git's worktree records, `pr-update/*`
branches, the objects it builds, `origin/*` refs and, with a `git-ref` store,
`refs/pr-update/*`. Two writes are not git records: a kept tree with a verify
log adds `/.pr-update-verify.log` to `info/exclude` once
(`update/kept.ts:491-501`), and with submodules the PR's `submodule.*.url`,
`.active` and `.update` are set in its config for the update and put back after it
(`update/execute.ts:467-478`), so a killed run can leave them. The README's
[A checkout found on this machine](../../README.md#a-checkout-found-on-this-machine)
lists it all. An old
`<projectRoot>/.pr-update/` is not read; the run notes it once
(`noteOldPlace`, `commands.ts:415-422`).

| Step | Where |
| --- | --- |
| Command-line checks | `cli.ts:166-184`, `preflight.ts:110-122`, `commands.ts:197-211`, `709-720` |
| Project config | `commands.ts:214-226`, `config-file.ts:46-72` |
| Project-root trust gate | `commands.ts:722-744`, `trust.ts:63-143` |
| Preflight | `commands.ts:428-443`, `preflight.ts:61-85` |
| Resolve targets, find checkouts | `survey.ts:695-766`, `1021-1062`, `locate.ts:115-212`; the folder rule and the port for a located checkout `locate.ts:242-316` |
| Per-target trust gate | `trustedTargets` in `update.ts`, before `provide`; `targetTrustGate` in `trust.ts` |
| Managed clones | `mirror.ts:935-1379` (`provide` `1229-1308`, `makeClone` `666-742`; the port a clone serves, `cloneHostProblem` `347-363`) |
| Survey | `survey.ts:1083-1300`, `strategy.ts:107-164` |
| Select PRs | `update.ts:165-285` |
| Settle kept trees | `update.ts:1190-1357`, `update/kept.ts` |
| Run worktree per repository | `update/execute.ts:1518-1589`; killed runs' scratch worktrees `releaseStaleScratch` `1763-1772`; in a clone, the rerere lock taken and `rr-cache/` emptied `1587` (`update/rerere.ts`) |
| Cleanup of the run worktree | `update/execute.ts:1684-1711`, `update/registrations.ts` (`removeWorktree` `123-138`: one `git worktree remove --force`; a refusal is reported, but for git's own `initializing` lock on a dead run's worktree, `addLeftLock` `105-115`) |
| `--branch` sync | `update.ts:529-551`, `890-902` |
| Automatic prune | `commands.ts:374-408`, `prune.ts:661-1186` |
| Report and exit code | `commands.ts:460-470`, `560-585`, `825-857` |

## Each pull request

```mermaid
flowchart TD
  lease["Take the branch lease<br/>git-ref attempt store only"] -->|another run has it| s1(["skipped"])
  lease --> co["Check out the PR head<br/>on a scratch branch"]
  co -->|head moved since the survey| f(["failed"])
  co --> bh{"Behind its base?"}
  bh -->|no| up(["up to date"])
  bh -->|yes| st{"Strategy"}
  st -->|rebase| rb["Rebase, one stop at a time<br/>rerere (--apply, in a clone) · lockfile · resolvers · generators · repair agent<br/>an abandoned rebase empties rr-cache"]
  rb -->|stuck, fallback set| mg
  rb -->|stuck| cf(["conflict"])
  st -->|merge| mg["Merge the base in<br/>same resolvers · commit"]
  mg -->|unresolved| cf
  rb -->|done| v
  mg --> v["Run verify"]
  v -->|passes| push["Push<br/>rebase: --force-with-lease · merge: plain"]
  v -->|fails| rp{"Repair on<br/>verify-failed?"}
  rp -->|no or rejected| f
  rp -->|repaired| v2["Commit the repair,<br/>verify again"]
  v2 -->|fails| f
  v2 -->|passes| push
  push -->|branch moved on the remote| f
  push --> upd(["updated"])
  f --> drop["--apply in a clone: empty rr-cache"]
  cf --> drop
  drop --> keep["keep_failed: leave the tree where it ran,<br/>on pr-update/failed-*, with a record · go on in a new one"]
  upd --> rec["Record the attempt<br/>release the lease"]
  up --> rec
  keep --> rec
```

A repair is accepted only if it did not move HEAD, create refs, give up, change
the commit a submodule is at, leave conflict markers, or leave whitespace errors
(`tryRepair`, `update/execute.ts`). When a conflict is in a submodule, no
resolver and no repair runs: that PR is a `conflict` for a person.

At a rebase stop a repair can also be asked to keep one agent session for the
PR (`repair.session: resume`: the executor makes one id per rebase, and
`agentRepair` maps it to the id the agent names), or to finish the rebase
itself (`on_rebase_conflict: handoff`). A handed-over rebase is judged by its
history alone, in `update/handoff.ts`: `planHandoff` reads what git was about to
replay before the agent starts, and `checkHandoff` replays each commit with
`git merge-tree` afterwards. A session that is not resumed is kept off disk
where the agent allows it (`session: { persist: false }`).

git's rerere is used only in a managed clone, where pr-update owns
`rr-cache/`, and only within one run. In `--apply` there, unless
`pr_update.rerere` is false, the rebase, the merge and their `--continue`,
abort and commit run with rerere on and `autoUpdate` off (`integrationEnv`,
`update/execute.ts:1124-1134`; whether it is on, `rerereOn` `1099-1101`, set
per group in `update.ts:833` from the target's source). One run at a time
holds a clone's cache: the run takes the clone's rerere lock,
`pr-update-rerere.lock` in its git directory, without waiting, and a run that
cannot get it uses no rerere (`takeRerere`, `update/rerere.ts:74-104`, called
in `updateAll` at `update/execute.ts:1587`, after the run worktree is added). A lock whose holder was killed is
taken over through file-lock's dead-holder rule (`process-lock.ts`). Everywhere else, the project root, a located checkout and every
rehearsal, they run with `rerere.enabled=false`, so the person's own
resolutions and rerere config are never used and no `rr-cache/` is made.

The clone's `rr-cache/` lives for one run (`clearRerere`,
`update/rerere.ts:45-54`): the holder empties it when it takes the lock,
whenever a PR ends without a push (`update/execute.ts:570`, `575`), when a
rebase is abandoned (`648`), and when it lets go at the end of the run
(`1710`). An emptying that fails turns rerere off for the rest of the run, and
one that fails when the lock is taken leaves the run without it. So a replayed resolution was made in this run, by a PR that was
pushed or by the PR in flight. A replayed conflict is left conflicted in the
index. A path counts as replayed only where git printed
`Resolved '<path>' using previous resolution.` for it (typed-git's
`rerereReplayed`), both sides are regular files, git left something other
than our side's blob in the file, and the file has no conflict markers
(`replayedPaths`, `rerereCouldTrack`). A binary or `-merge` conflict rerere
never tracks is a plain conflict. git prints paths unquoted, so a file whose
name holds a newline could forge that line for another path. When any path
conflicted at the stop, or at an earlier stop of the same rebase, holds a
newline or a carriage return, no line is believed. A replayed path a resolver claims is planned and rebuilt as usual;
any other is reported in the outcome's `replayed`, the text report and the
merge commit's message, and only verify checks it (`planStop`, `1144-1163`).

A failed attempt is recorded against the PR's head and base, so a PR that keeps
failing on the same commits is skipped next time unless `--retry-failed` is
given.

| Step | Where |
| --- | --- |
| Lease | `update/execute.ts:1590-1630`, `update/lease.ts` |
| Checkout and quick exits | `update/execute.ts:429-585` |
| Rebase through the resolvers | `update/execute.ts:622-737`, `update/resolvers.ts:105-134` |
| Merge | `update/execute.ts:755-861` |
| Rerere on, and its one-run cache | `update/execute.ts:1099-1134`, `570-575`, `648`, `1587`, `1710`; `update/rerere.ts` (the lock and emptying) |
| Verify and repair | `update/execute.ts:863-892`, `1039-1060`, `1365-1443`, `repair/` |
| Push | `update/execute.ts:894-990` |
| Keep a failed tree, record the attempt | `update/execute.ts:1632-1677`, `update/kept.ts:453-529`, `update.ts:843-866` |

## `survey` and `mirror`

`survey` runs the same target resolution and survey as `update`, with no trust
gate (it runs no project command) and no clone made. A clone it reads is locked
only for that read, without waiting; a busy clone is read without a fetch
(`mirror.ts:1310-1354`).

`mirror list` walks the clone folder and the run worktrees and changes
nothing. `mirror prune` removes dead run worktrees, leftover folders, and clones
past their age, with `--discard-kept` their kept trees too. Everything in
pr-update's folders is its own, so what is in a tree or a clone never keeps it.
Every removal first passes one check (`mayRemove`, `prune.ts:723-744`): the
owning clone lists it, its folder is safe, and the clone's lock is held. A run
worktree a valid kept record names is a kept tree, not a dead run's, unless git
lists it on a scratch branch (`keptTrees` and `listedOnScratch`,
`prune.ts:836-866`; in a clone, `1036-1050`, where a live run's worktree is in use first, whatever a record says). A dead run's worktree goes with
its scratch branch and any other `pr-update/` branch it is on (`runBranches`,
`prune.ts:427-430`), so a keep that stopped before its record leaves nothing.
pr-update reads no worktree locks but one: a worktree is removed with one
`git worktree remove --force` (`removeWorktree` in
`update/registrations.ts`), and when git refuses (a locked one, say),
that is a failure, reported, and the clone stays (`pruneClone` in `prune.ts`). The
one exception is git's own: a killed `git worktree add` leaves its worktree
locked with the reason `initializing`, and a run worktree whose run is over,
whose `locked` file says exactly that, is unlocked and removed (`addLeftLock` in
`update/registrations.ts`). A dry run reads the lock from git's list and
reports the same failure (`lockedProblem`). A machine file that cannot be read or is not valid removes no clone for
its age. Anything that cannot be read stays and is reported. `--dry-run`
decides the same way and reads the clone's lock as a claim would, without
taking it. The automatic prune at the end of `update --apply` is
`mirror prune` with the run's `--mirror-dir`, if any, and no other flag.

`kept push` (`kept-cli.ts`) finds a kept tree through its record with
`findKept` (`update/kept.ts:271-279`), reads its commit from the worktree list
of the git directory the record names (it refuses a tree on a scratch branch,
as `keptTreeCheck` does, `update/kept.ts:345-370`), and pushes it with
`--force-with-lease` pinned to what `ls-remote` showed. No git runs in the
tree, and hooks are off in the repository pushed from. Before any git runs in
the owning git directory, it is checked by `treeOwnerProblem` (`mirror.ts`):
a path `resolve` would spell otherwise is refused; one that holds the clone
marker must be a sound clone of the clone directory (`--mirror-dir`, else the
one a run would use); any other must pass `gitDirProblem` (`locate.ts`).
`update`'s `settleKept` asks the same before git runs in a kept tree's owner,
except for the run's own clones, and does not hold the checkout serving the
run, or the project root, to `gitDirProblem`: the run runs git in both anyway. Prune asks it before it lists a kept tree's owner's
worktrees (`listedOnScratch`), and, without the `gitDirProblem` part, before
it removes a dead run's worktree through its owner (`checkRunWorktree`): a run
worktree is made only in a checkout a run served, the project root among
them. Its default branch is
`kept/<owner>-<name>-<number>` (`keptPushBranch`), and a `--branch` under
`pr-update/` is refused, since pr-update makes and deletes those.

## Where each thing lives

Paths are the macOS and Linux defaults with no variable set.

| Thing | Where | Lasts |
| --- | --- | --- |
| Project config | `<checkout>/pr-update.yaml`, `pr-update.local.yaml` | the person's |
| Machine file (clone consent, clone folder, maximum age) | `~/.config/osdlc/pr-update/config.yaml` | the person's |
| Checkout search roots | `~/.config/osdlc/repositories.yaml` | the person's |
| Trust grants | `~/.local/state/osdlc/pr-update/trusted/` | until revoked |
| Managed clones | `~/.cache/osdlc/pr-update/repos/<host>/<owner>/<name>.git` | until pruned |
| Run worktrees, every target | `~/.cache/osdlc/pr-update/worktrees/<host>/<owner>/<name>/<pid>.<ms>` | the run |
| Kept trees | run worktrees left where they ran, in `worktrees/` above, on `pr-update/failed-<owner>-<name>-<number>` | until discarded, retried, the PR moves, the clone is pruned with `--discard-kept`, or a cache cleaner |
| Kept-tree records | `~/.local/state/osdlc/pr-update/kept/<host>/<owner>/<name>/<number>.json` | as long as the tree |
| Attempt records | `~/.local/state/osdlc/pr-update/attempts/<host>/<owner>/<name>/`, or refs on the remote | until the PR succeeds, or 30 days |
| Branch lease | `refs/pr-update/lock/<head>` on the remote (git-ref store only) | one PR |
| Recorded resolutions (rerere) | `rr-cache/` in a managed clone's git directory only | one run |

A project root whose remote names no host is filed under `github.com`.

## Modules

Lines at `252ee8725` (S16), against `main` at `88112cb4`, which
does not have the clone-cache work. In total `src/` went from 6,583 lines to
13,542. Files not listed (`detect.ts`, `devlink.ts`, `real-path.ts`,
`repair/names.ts`, `signal-exit.ts`, `update/confirm.ts`, `version.generated.ts`) are small
helpers.

| Area | File | Lines (on `main`) | Job |
| --- | --- | --- | --- |
| Entry | `bin.ts`, `cli.ts` | 21, 182 (127) | process entry, signal forwarding, command tree, umask |
| Commands | `commands.ts`, `kept-cli.ts` | 833 (598), 319 (new) | `survey`, `update` and `kept push` commands, flags, the run environment, report, automatic prune, exit code |
| Config | `config.ts`, `config-file.ts`, `config-cli.ts` | 336 (330), 72, 361 | the `pr_update` schema, layered loading, `config` commands |
| Preflight | `preflight.ts` | 122 (83) | tool and remote checks, the `GIT_DIR` refusal |
| Survey | `survey.ts`, `strategy.ts`, `code-host.ts` | 1,370 (896), 164, 87 (44) | targets, PR listing, fetch, drift, stack order, strategy |
| Update | `update.ts` | 1,363 (843) | the run: selection, grouping, trust, verify lists, kept trees, attempt routing, output |
| Executor | `update/execute.ts`, `update/resolvers.ts`, `update/rerere.ts` | 1,750 (1,213), 154 (151), 104 (new) | per-repository worktree loop, per-PR rebase, merge, verify, repair, push; also the target git environment, and rerere in a clone for one run under the clone's rerere lock |
| Records | `update/attempts.ts`, `update/ref-attempts.ts`, `update/lease.ts` | 113 (117), 153 (150), 118 (115) | attempt stores and the branch lease |
| Kept trees | `update/kept.ts`, `update/registrations.ts` | 529 (204), 144 (new) | kept-tree records, checks, keep and discard; how a worktree is removed and forgotten |
| Repair | `repair/agents.ts`, `repair/seat.ts`, `repair/prompt.ts` | 155 (152), 97 (89), 58 | headless agent, interactive and tmux repair, the prompt |
| Ports | `ports.ts`, `defaults.ts`, `index.ts` | 286 (179), 287 (158), 162 (153) | the `Ports` contract, the standalone ports, library exports |
| Targets | `locate.ts`, `trust.ts`, `machine.ts` | 327 (new), 202 (127), 170 (new) | finding a checkout and checking its folders and port, trust gates, the machine file and directories |
| Clones | `mirror.ts`, `mirror-cli.ts`, `clone-maintenance.ts` | 1,280, 309, 45 (all new) | consent, locks, making and checking clones, `mirror` commands; the clone marker |
| Cleanup | `prune.ts`, `folders.ts`, `run-trees.ts`, `process-lock.ts` | 1,190, 226, 210, 44 (all new) | `mirror list` and `mirror prune`, the folder rule; whether a run is alive, who owns a worktree, and what a record may lead a removal to; the process lock the clone and rerere locks use |

`updateRun` runs `updateAll` for up to `jobs` repositories at once, in one process. The steps on a
PR are awaited: git through `UpdateEnv.gitAsync` (`targetAsyncGit`), verbs through a `runVerb`
that may return a promise. The survey, `settleKept`, the attempt store, the lease and everything
done under a clone's lock through a callback (`CloneLock`) are synchronous, so none of them is
interleaved with another repository's.

The largest functions are `pruneMirror` (473 lines), `managedClones` (423),
`updateRun` (297), `updateCommand` (253) and `surveyWithTargets` (214). There
are no import cycles.

## Known problems

Items 1–19 were found while mapping the flow at `f5456df2`; 20–25 in the
final check of S12; 26–32 in S13, after the CI review of the omnibus at
`dbdb5d6e`; 33–34 with the ownership contract. The open items give lines as
of [#1181](https://github.com/osdlc/osdlc/pull/1181); the fixed and moot ones
keep the lines where the problem was.
Those marked fixed were fixed in the commit named. Those
marked moot describe code the ownership contract removed; their numbers are
kept.

### Behaviour

1. Fixed (`6f3caae02`). One repository could stop the whole run.
   `releaseStaleScratch` and `git worktree add` sat outside `updateAll`'s `try`
   (`update/execute.ts:1568-1589`), and `updateRun` does not catch around
   `updateAll`, so a missing base ref in one repository skipped every later
   one. Now each of that repository's PRs fails with the reason, unrecorded,
   and the run goes on.
2. Fixed (`b4041bbd6`). A `--repo` target was cloned and fetched before its
   trust gate ran (`update.ts:639-641` against `736-747`), so an untrusted
   target cost a full clone that the run then skipped. Now the gate is asked
   before anything is cloned or fetched, and an untrusted target is skipped
   with no download.
3. Fixed. Signal forwarding was installed only when `update` was the first
   argument (`bin.ts:19`). With a leading flag, such as `--output json update`,
   an agent started by the run got no forwarded Ctrl-C. Now `bin.ts` looks for
   the command word past the global flags (`commandWord`, `cli.ts`).
4. Fixed. What the automatic prune removed appeared only as notes, in neither
   the JSON output nor `--report`. Now both hold it under `pruned`
   (`pruneAfterRun`, `commands.ts`).
5. Fixed (`67b86c6ab`). There were two answers to "is this run alive?": the
   executor checked the pid alone (`isAlive`, `update/execute.ts:1755-1763`
   before the fix) for a killed run's scratch worktree; prune, kept trees and
   worktree removal checked the pid and its start time (`runAliveWith`,
   `run-trees.ts:82-89`, through file-lock's `sameProcess`). A reused pid made
   them disagree: the next run left a killed run's scratch worktree until that
   process ended (prune removed it). Now the executor judges by prune's own
   rule (`isRunning` over `runAlive`), so it reads the start time and removes
   that worktree; a folder not named `<pid>.<time>` stays, as prune leaves it.
   rerere no longer asks (review round 2): it
   goes by the clone's rerere lock. A run worktree named for the process doing
   the check counts as live under prune's check, so a library host that runs
   `update` and `mirror prune` in one long-lived process keeps its dead run
   worktrees until it exits (the executor judges the same way, so it keeps
   them too); `keptTreeCheck` and a record-led removal ask
   which trees this process's runs hold now instead (`runTreeLive`,
   `run-trees.ts:120-125`). The rerere ledger this item first named is gone with
   the one-run cache.
6. Fixed. `--keep-failed` and `--discard-kept` were checked for a missing
   `--apply` only after the survey's listings and fetches
   (`update.ts:705-708`). Now they are checked first, with `--confirm-push`.
7. Moot under the ownership contract (D-0005, Build note "The ownership contract"). A probe folder left by a hard kill in the project root's `.pr-update/`
   was outside every prune walk (`crossesDevice` in `update/kept.ts` and the probe walk of
   `pruneMirror` in `prune.ts`, at `5561c33d3`, before kept trees stopped moving).
   Kept trees no longer move, so there is no probe, and nothing is written to
   `.pr-update/`.

### Structure

8. `pruneMirror` and `managedClones` are each one function of over 400 lines,
   built from nested closures.
9. One clone lock's life spans four files: declared in `survey.ts:189-253`,
   built in `mirror.ts`, adapted in `update.ts:935-943`, used in
   `update/execute.ts`.
10. The rules for running git outside the project root (hooks off, repository
    variables cleared, absolute `PATH`) live in the executor
    (`update/execute.ts:1087-1097`, `1251-1281`), so survey, locate, mirror and
    prune import the executor for them. The rerere helpers now sit between
    them.
11. Moot under the ownership contract (D-0005, Build note "The ownership contract"). The rule that a kept tree a person touched is theirs was applied in
    three places: `settleKept`, the keep step of `updateAll` with
    `keepWorktree`, and prune. A kept tree is pr-update's now, whatever is in
    it, so there is no such rule.
12. Flag checks are split between `commands.ts` and the start of the run, and
    the repair choice is worked out twice
    (`commands.ts:732-739`, `312-318`).
13. Most code reads the environment the CLI passes in, but five places read
    `process.env` directly (`preflight.ts:113`, `machine.ts:166`,
    `update/execute.ts:1088`, `1126`, `mirror.ts:756`). The terminal seam
    covers only the clone question.
14. `survey` builds the whole update environment, repair and attempt stores
    included, and uses none of it (`commands.ts:508`).

### Docs that disagree with the code

15. Fixed (`2d1482d8`). The `--apply` help said "Without it, nothing is
    written" (`commands.ts:579`). A rehearsal makes worktrees, scratch branches
    and commits, runs resolvers and verify, fetches, and takes clone locks.
16. Fixed (`92d63727`). Rerere was described as the first resolver, but
    nothing turned it on. `update --apply` now runs its merges and rebases with
    rerere on, in a managed clone only (`integrationEnv` in
    `update/execute.ts`).
17. Fixed (`2d1482d8`). D-0005's trust bullet named fewer guarded settings
    than `trust.ts:151-159` checks, and its directory table showed a flat
    `attempts/` where the code nests by repository.
18. Fixed (`2d1482d8`). The README said `survey` always exits 0. A failed PR
    listing gives a non-zero exit.
19. Fixed (`2d1482d8`). `Ports.resolveVerifyVerbs` said every surveyed
    repository is asked; the code skips those the trust gate refused and
    those whose listing failed (`update.ts:749-754`).

### Found in the final check

20. Fixed (`b57ecb481`). A replayed resolution is not named in the report. rerere stages it with
    `autoUpdate`, so no resolver or repair sees the path, and the outcome lists
    no resolved path for it; only verify checks it
    (`update/execute.ts:1089-1100`). A merge commit says rerere resolved it
    only when every conflicted path was replayed.
21. Fixed (`b57ecb481`). Removing a PR's resolutions removes only the `postimage` file of its
    variant (in `update/execute.ts` before `b57ecb481`). The `preimage` git writes at
    the conflict stays in `rr-cache/` until git's `gc` expires it (15 days by
    default for an unresolved entry). It is not replayed, but it takes space.
22. Fixed (`3722c693`). Two runs on one repository share its `rr-cache/`,
    and so does the person's own checkout. A removal took every new
    resolution of the conflict, so one recorded meanwhile by another run or by
    the person was lost. Each conflict was then tracked by its variant, which
    git keeps apart for each preimage, and only that variant's resolution went.
    Since the end of S13 rerere is off outside a clone, and in a clone one run
    at a time holds the cache, under the clone's rerere lock, for that run
    only, so there is nothing to track.
23. A repair agent can write into a clone's `rr-cache/` itself, and that
    resolution can be replayed into later PRs of the same run, if the PR it
    repaired is pushed (a PR that is not pushed empties the cache). SECURITY.md
    says so. The cache is emptied when the run lets go of the clone's rerere
    lock, and by the next holder when it takes the lock, so it reaches no later
    run, even when the run was killed. rerere is off outside a clone, so an agent in the project root or a
    located checkout writes there to no effect on pr-update.
24. Fixed. A dead run worktree git will not remove (a locked one) whose folder
    is missing showed up only in its clone's failure. Now it has an entry of its
    own under `failed`, and its clone is left with it (`pruneClone`, `prune.ts`). The kept-tree and person's-work cases this item
    also named (a kept tree whose folder is missing, a clone's branch, stash
    or notes) are moot under the ownership contract: they no longer keep a
    clone.
25. Fixed (`5bc57e2dc`). The changesets listed "Fixed:" entries for behaviour that is new in this
    release (the clone cache and `mirror prune`), so they read as fixes to
    released code. They are now plain statements; "Fixed:" is kept for
    changes to released behaviour.

### Found in S13

26. Moot: rerere's cache now lives for one run, so there is no ledger (D-0005, Build note "The ownership contract"). A run that was still going when a killed run's ledger was swept is not
    stopped from replaying that run's unaccepted resolution first: the sweep
    was in the next `updateAll` served from the clone, and a concurrent run
    already past that step integrated without it (`dropDeadRunResolutions`, called
    from `openLedger`, in `update/execute.ts` at `c00f1cfbb`, the last commit with
    the ledger).
27. Moot under the ownership contract (D-0005, Build note "The ownership contract"). Prune and the kept-tree discard paths decided by themselves whether a
    worktree or branch is safe to delete (`pruneClone` in `prune.ts`,
    `settleKept`, `discardKept`, `keptIsTouched`, `personRefsIn`). Nothing in
    pr-update's places is a person's work now, so there is nothing to decide;
    the follow-up below is dropped.
    `@osdlc/repo-cleaner` already does that, in `inspectWorktree` and its
    verdicts and risks: stashes and commits no remote has (abandon-unmerged),
    uncommitted files (discard-changes), locks and running processes
    (blocked), a missing folder, and a check again against what it saw before
    it deletes. The planned follow-up is for pr-update to keep only the
    clone-level decisions (the clone lock, the folder rule, removing the bare
    directory) and to ask repo-cleaner about each worktree and branch,
    extending repo-cleaner where it needs to (bare clones, never unlocking a
    person's lock). It is planned with the pure-cache clone change. S13's
    small prune and kept fixes are the safety net until then.
28. Two ports of one host share a clone path and a trust key, since both drop
    the port. A target on a second port is refused rather than given a clone
    of its own (`cloneHostProblem`, `mirror.ts:347-363`), so a person cannot
    serve both ports from clones. A located checkout with an ssh `origin` is
    not used for a target that names a port (`portProblem`,
    `locate.ts:297-316`).
29. A located checkout's folder rule covers its work tree, git directory and
    `config` file (`checkoutProblem`, `locate.ts:242-258`, and `gitDirProblem`,
    `282-288`, which `kept push` also asks of a kept tree's owner). A file that config
    pulls in with `include.path` or `includeIf`, and the global and system
    config, are not checked.
30. A located checkout's origin is read twice: by the locator's scan, and
    again for its port (`portProblem`), since the locator's `RemoteRepo` has
    no port.
31. Moot under the ownership contract (D-0005, Build note "The ownership contract"). A keep whose undo failed part-way, when the keep did not make its
    branch, left the run worktree at the kept path with no record; the next
    keep of that PR said the folder was in the way (`moveBack` in
    `update/kept.ts` at `5561c33d3`). Nothing moves now: a keep that stops before its
    record leaves a run worktree on its failed branch, which prune removes as
    a dead run's, with the branch.
32. The project root is matched without a port. A `--repo` naming the root's
    `owner/name` on another port of its host (`ghe.example:9443/o/r` for a
    root at `ghe.example:8443`) is taken for the project root and updated
    through the root's `origin` (`isRoot`, `survey.ts:718`), and a target on
    another port of the root's host is listed through the root's code host
    (`onRootHost`, `survey.ts:1141`). Found from reading the code at the end of
    S13 and not changed: `rootHost` also feeds `GH_HOST` and the root target's
    host. The fix would compare `withWebPort(rootHost, <root's origin>)`
    there.

### Found with the ownership contract

33. Fixed (`fe5aa382c`). A `git worktree add` that is killed leaves git's own `initializing` lock.
    pr-update read no locks, so git refused to remove that worktree, the
    prune reported a failure each time, and its clone stayed, until a person ran
    `git worktree unlock` (or `git worktree remove -f -f`) in the clone.
    Before the contract, prune treated `initializing` as no lock. Now a run
    worktree whose run is over and whose `locked` file says exactly
    `initializing` (one newline at most) is unlocked and removed
    (`addLeftLock` and `removeWorktree`, `update/registrations.ts:105-138`);
    any other lock is still refused and reported.
34. Fixed. A dry run could not tell that git will refuse a removal (a locked
    worktree), so `mirror prune --dry-run` listed such a tree, and its clone, as
    ones it would remove, and the real prune then reported a failure. Now it
    reads the lock from git's list and reports the same failure
    (`lockedProblem`, `update/registrations.ts`).
