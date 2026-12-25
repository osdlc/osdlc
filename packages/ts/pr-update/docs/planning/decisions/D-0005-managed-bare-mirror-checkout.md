---
type: decision
schema_version: '2'
id: D-0005
title: Update every --repo target in a managed bare clone
state: open/accepted
created: '2026-11-19'
last_reviewed: '2026-12-24'
tags:
  - pr-update
  - checkout
  - mirror
---
# Update every `--repo` target in a managed bare clone

## Summary

Accepted, and amended on 2026-12-24 (see [Amendment](#amendment-2026-12-24)).
The project root is updated in its own checkout. Every other `--repo` target
is updated in a managed bare clone, whether or not the machine holds a
checkout of it, whichever host runs the engine: sdlc as well as the standalone
binary. A checkout found on the machine, under the roots in
`~/.config/osdlc/repositories.yaml` (or, with none configured, beside the
project root) or through a host's own `locate`, is only read, apart from
removing what earlier versions left in it: it seeds a new clone, and the
`unpushed_local` guard reads its worktrees. The clone is not a
`git clone --mirror`: it keeps the `origin/<branch>` remote-tracking layout
that `survey` and `update` already read. The first `update --apply` that needs
a clone asks before making one, and the answer is saved in
`~/.config/osdlc/pr-update/config.yaml`. The `locate` parts rest on D-ZVIA,
accepted 2026-11-23.

Built in the omnibus [#1016](https://github.com/osdlc/osdlc/pull/1016), for
[#844](https://github.com/osdlc/osdlc/issues/844) and
[#1010](https://github.com/osdlc/osdlc/issues/1010), before the amendment,
which is not built yet. As built there, `update --apply` updates a `--repo`
target in a checkout found on the machine, or in a managed clone it makes
with consent; `survey` measures either; `pr-update mirror` has `enable`,
`disable`, `list` and `prune`; the trust store lives under `osdlc/pr-update/`.
Under it are config-layers' `app` option
([#1056](https://github.com/osdlc/osdlc/pull/1056)), typed-git's remote
matching ([#1055](https://github.com/osdlc/osdlc/pull/1055)), trust-repo's
store through tiered-dirs ([#1057](https://github.com/osdlc/osdlc/pull/1057))
and its repository keys, and `@osdlc/ecosystem`
([#1058](https://github.com/osdlc/osdlc/pull/1058)). What the build settled
that this record left open, and where it differs, is under Build notes.

^summary

## Context

`Ports.locate(repo)` returns a local checkout or null. A standalone run's
`locate` is `() => null` (`src/defaults.ts`), so every `--repo` other than the
project root is reported `no local checkout — drift not measured`
(`src/survey.ts`) and `update` skips it. The update worktree is made at
`<checkout>/.pr-update/<run>` (`src/update.ts`), and file-store attempts live in
`<projectRoot>/.pr-update/attempts` (`src/update/attempts.ts`). Verified in code
when the record was accepted; the build moved both into pr-update's cache and
state directories (Build note "The ownership contract").

A host that supplies its own `Ports` also supplies its own `locate`. sdlc's
scans the directories its `repos:` lists name and matches each checkout's
`origin`. The amendment changes what the engine does with a host's answer:
it reads the checkout and never updates a PR in it.

## Facts the choice rests on

- Drift reads `origin/<base>` and `origin/<head>` (`measure` in
  `src/survey.ts`, `remote` argument). A `git clone --mirror` has no
  `refs/remotes/origin/*`: it maps `refs/*` onto itself, so branches are
  `refs/heads/*`. Reading it as is would need a second ref layout in `measure`,
  `scopedRefspecs`, the executor's fetch and push, and the lease and attempt
  refs. Verified by reading the code; the mirror layout is standard git.
- `git clone --bare` copies the remote's branches into local `refs/heads/*`
  and writes no `remote.origin.fetch`. Left alone, those heads go stale and
  keep old objects from `gc`. Standard git.
- `gh repo clone` of a fork adds an `upstream` remote unless given
  `--no-upstream`. Verified (`gh repo clone --help`).
- `gh repo clone` authenticates only its own clone. The clone's config gets
  no credential helper, so on a machine that never ran `gh auth setup-git`, a
  later `git fetch` or `git push` over HTTPS fails with `could not read
  Username`. With `credential.https://github.com.helper` set to
  `!gh auth git-credential` in the clone's own config, both work. Verified
  2026-11-22 against a private repository, with global and system git config
  turned off (`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`) and
  `push --dry-run`.
- `git worktree add --detach` works from a bare clone. Verified the same day,
  on a repository without submodules.
- `git worktree move` is a plain `rename()` with no copy fallback, so it fails
  with `Invalid cross-device link` when the source and target are on
  different filesystems. `keepWorktree` (`src/update/kept.ts`) moved the run
  worktree to its kept path. For non-root targets those were in the cache and
  state homes, which can be on different disks. Reproduced in review. (Moot
  since the build: a kept tree now stays where it ran; Build note "The ownership contract".)
- `unpushed_local` asks `git worktree list` for a worktree on the head
  (`unpushedLocalWork` in `src/survey.ts`). A bare clone this tool owns has
  none, so the guard is false by construction there and never fires.
  Verified in code.
- `branch` mode reads the project-root checkout and does not apply to a managed
  clone (the issue says so).
- `attempts.store: git-ref` and the update lease are built once per run, on
  the project root's `--remote` and checkout (`standalonePorts` in
  `src/defaults.ts`). A second target's records and leases would land on the
  project root's remote. Verified in code.
- Trust is checked for the project root only (`src/commands.ts`). A second
  target's `verify: detect` or `lockfile_install` would run commands its own
  files choose, unchecked. Verified in code.
- `@osdlc/config-layers`' `machineConfigFile` places its file at
  `<config-home>/<tool>/<fileName>` through `standalone(tool).config()`, and
  derives its default relocation variable from `tool`. Without a `dirs`
  option it resolves under the native convention, so on macOS it lands in
  `~/Library/Application Support/`. It reaches a per-tool directory under a
  shared root only through a nested `fileName`, which skips segment
  validation. `@osdlc/tiered-dirs` has the validated form: `Dir.app(name)`.
  Verified (`machine.ts`, `tiered-dirs`). pr-update reads no machine file today.
- devlink keeps pr-update's `history.jsonl` and link file in
  `standalone('pr-update').config()`, pinned to the Xdg convention, which is
  `~/.config/pr-update/`. Verified (`cli-tool/src/devlink/state.ts`).
- `@osdlc/cli-tool` has synchronous `askText`, `askChoice`, `askYesNo` and
  `canPrompt` (`prompt.ts`). `--confirm-push` uses `askYesNo`. Verified.
- A command that would ask and cannot exits 2 and names the flag that answers
  instead (`standards/cli-interface.md`, section 7).

## Prior art

| System | What it does | Verdict |
| --- | --- | --- |
| `attempts.store: git-ref` here | Moves attempt records off the project root onto the remote | Adopt, once the store and lease are bound per target |
| `ports.locate` here | Host-owned resolution of a repo to a path | Adopt. Since the amendment it is read only: it finds the checkouts a clone is seeded from and the guard reads |
| `git clone --mirror` (git docs) | Bare clone, refs mapped `refs/*` to `refs/*` | Reject as the layout: breaks the `origin/*` reads. Keep the bare, bounded-cost idea |
| Renovate's repository cache (renovatebot.com docs, inferred from memory, not re-read) | One managed clone per repository in a cache dir, fetched each run | Borrow: cache directory, fetch-or-clone on first use |

## Criteria

1. The engine's ref reads and pushes change in no place (smallest diff).
2. The run never touches a developer's working tree.
3. Standalone: needs no host registry, and works from a fresh machine.
4. The push keeps `--force-with-lease` against the head the run read.
5. Existing file-store users see no change.

## Options

- **A. Bare clone with the remote-tracking layout (recommended).** Clone bare,
  delete the copied `refs/heads/*`, set
  `remote.origin.fetch=+refs/heads/*:refs/remotes/origin/*`, and fetch with
  `--prune`. Cost: one setup step and a custom refspec. Forecloses nothing.
  Scores: 1 yes, 2 yes, 3 yes, 4 yes, 5 yes.
- **B. `git clone --mirror`, as the issue words it.** Cost: a second ref layout
  threaded through survey, executor, leases and tests. Forecloses a single code
  path. Scores: 1 no, 2 yes, 3 yes, 4 yes (needs new push refspecs), 5 yes.
- **C. Normal (non-bare) managed clone.** Cost: a working tree to keep clean and
  disk per repository. Forecloses the cheap worktree. Scores: 1 yes, 2 yes,
  3 yes, 4 yes, 5 yes, but heavier.

## Owner answers (2026-11-21 and 2026-11-22)

- A managed local cache is wanted. Server-side updates with no clone at all
  were considered and not taken.
- The first-run prompt is the opt-in. Nobody has to set a mode first.
- With no terminal to ask on and nothing configured, the run fails. It does not
  clone into the default directory unasked.
- `checkout` and the cache location are machine keys, in one file per tool
  under a shared `osdlc` root.
- Project-level config stays where it is: `pr-update.yaml` and its `.local`
  overlay for a standalone run, the `pr_update:` block of `sdlc.yaml` under sdlc.
- Option A over the issue's literal `--mirror`.
- Clone through `gh repo clone`.
- File attempts for cloned targets get their own store. Requiring `git-ref`
  instead is backlogged as
  [B-0003](../backlog/B-0003-require-git-ref-attempts-for-mirror-targets.md).
- Old clones must not pile up: they are pruned by age automatically, and by
  hand with `mirror prune`.
- An existing checkout is used wherever one can be found, so the standalone
  `locate` is part of this record. Where checkouts live is shared by every
  osdlc tool, so it is read from `~/.config/osdlc/repositories.yaml`
  ([D-ZVIA](../../../../../../docs/decisions/D-ZVIA-osdlc-ecosystem-package.md)).
  Reversed by the amendment: such a checkout is now only read.
- No "mirror only" value now. Moot since the amendment, under which every
  `--repo` target other than the project root uses the clone.
- Only `update --apply` makes clones. `survey` and rehearsals use a clone that
  exists, and otherwise report the repository as not measured.
- The trust gate runs for every target, not only the project root.
- A located checkout's run worktree goes under pr-update's cache, not inside
  the checkout. Moot since the amendment, under which no run is served from
  such a checkout.

## Amendment (2026-12-24)

[#1167](https://github.com/osdlc/osdlc/issues/1167) asked whether a `--repo`
target should keep being updated in a checkout found on the machine, or always
in a managed clone. As built, a found checkout serves the run, so pr-update
writes into a git directory it did not make and was not run from: worktree
records, scratch and kept branches, fetched refs, submodule keys and objects
(Build note "What a run writes in a located checkout"). It must vet that
directory before every git call there, and keep, check and clean up the trees
it owns there. Much of the omnibus's later review work, and
[#1181](https://github.com/osdlc/osdlc/pull/1181) after it, went into that.

Owner answers (2026-12-24):

- Every target other than the project root is updated in a managed clone,
  for every host of the engine, sdlc included. The engine writes only in the
  project root's checkout and in pr-update's own folders.
- The project root stays in its own checkout: running pr-update there is the
  person's choice of it.
- Checkouts are still found, by the standalone locator or a host's `locate`,
  and only read. A found checkout seeds a new clone (`--reference` with
  `--dissociate`, Clone step 3), and the
  `unpushed_local` guard reads its worktrees, so a branch with unpushed
  commits there is still not rewritten. The guard was the objection to a
  "mirror only" value; with it kept, that backlog item is done and deleted.
- `--dissociate` copies every object, so a clone never depends on the
  checkout it was seeded from. The cost is a copy of each repository on disk;
  the first-run question already gives the size.
- A target not on GitHub gets no clone yet, so it is skipped, checkout or not.
  Clones through plain `git clone` wait for someone who needs another host.

What the build changes:

- `Ports.locate` keeps its shape. Its `path` and `others` are read for
  seeding and the guard, and never serve the run. A host gets non-root targets
  only by supplying `SurveyEnv.clones`. pr-update exports the standalone
  run's clone manager (`managedClones`) so a host can pass it, and sdlc does
  in `pr update` and `pr survey`. Without it, a non-root target is skipped as
  having no clone.
- Looking up a clone that exists moves out of `locate`. Today only
  `standaloneLocate` does it, and only when it finds no usable checkout, so a
  host with its own `locate`, or a target with a found checkout, would never
  reach its clone. `ManagedClones` gets the lookup, and the engine asks it for
  every GitHub target other than the project root, whatever `locate` returned,
  in `survey`, a rehearsal and `update --apply`.
- The folder rule and the shallow check move with it. Today both are in the
  standalone locator (`checkoutProblem` and `isShallow` in `src/locate.ts`),
  and a host's answer gets neither. The engine applies them to every found
  checkout, a host's included, before it seeds from one or the guard reads
  one.
- Goes: serving a target from a found checkout (its fetch, run worktrees,
  scratch and kept branches), and the port check on a found checkout (Known
  problem 30).
- Stays: the locator, and the folder rule before pr-update reads a found
  checkout. Those reads (`git worktree list`, `rev-list --count`, and the new
  clone's `--reference`) start no program the checkout's config chooses, and
  run with hooks off. Known problem 29 is then left only where pr-update runs
  git in such a checkout to remove what an earlier version left (below).
- Stays, for what earlier versions left: removing trees that a found checkout
  owns ([below](#what-earlier-versions-left-in-found-checkouts)).
- The report's `checkout.source` loses `located`.
- The Build notes that describe serving the run from a found checkout are
  deleted with that code: "What a run writes in a located checkout", "A
  located checkout's fetch does not prune" and "Several checkouts of one
  repository", and the located-checkout parts of others. "What a killed run
  can leave in a located checkout" and "Cleaning up in a located checkout"
  are cut down to what earlier versions left. Until the build lands they all
  describe what runs.
- Every message and help text that speaks of a target with no checkout is
  reworded, since the clone now serves every target but the project root,
  whether or not it has a checkout. Search `src/` for "no checkout" and
  "no local checkout". On 2026-12-25 that finds the first-run question's
  heading and last answer, the exit 2 message and the `checkout: local` skip note (`src/mirror.ts`), the
  not-found note (`src/locate.ts`), the skip reason in `src/update.ts`, the
  `checkout` key's description (`src/machine.ts`), and the help of
  `--mirror-dir` (`src/commands.ts`), `--repo` (`src/survey.ts`) and
  `mirror`, `mirror enable` and `mirror disable` (`src/mirror-cli.ts`), and
  `survey`'s "no local checkout — drift not measured" line, which
  `README.md` quotes, with its `measurable` field's description
  (`src/survey.ts`).
- The note `update --apply` prints for a target that `checkout: local` skips
  names `pr-update mirror enable`, as the note of `survey` and a rehearsal
  does. Today it does not.

### What earlier versions left in found checkouts

Released versions served runs from found checkouts, so one can still own run
worktrees and kept trees in pr-update's cache, with their `worktrees/<id>/`
records and `pr-update/scratch-*` or `pr-update/failed-*` branches in its git
directory. This rule follows from the owner's answers but is not one of them:
it was added on 2026-12-25, when the review of the amendment asked for it.

- pr-update still removes them where it can reach them, each through the git
  directory that owns it, after today's owner checks (`treeOwnerProblem`):
  - pruning removes a dead run's worktree whose folder is there;
  - `--discard-kept` or the PR moving removes a kept tree whose folder is
    there, in a run that serves its target. Today's code looks for kept trees
    only in the targets a run serves (`servedTargets` in `src/update.ts`), so
    a kept tree waits until its target has a clone.

  This is the one exception to "the engine writes only in the project root's
  checkout and in pr-update's own folders". It deletes only pr-update's own
  worktrees and `pr-update/*` branches, and adds nothing.
- A PR whose kept tree a found checkout owns is skipped as `kept elsewhere`
  until then, as any kept tree with another owner is.
- This needs no code that is not there today, and keeps none that would
  otherwise go. A run in one project root leaves worktrees that a later
  prune, started anywhere, has to remove, and the tree's `.git` file names a
  git directory without saying whether it was a project root or a found
  checkout.
- These stay until the person removes them:
  - the kept tree of a target that no run serves: one not on GitHub, one
    `checkout: local` skips, or one that is untrusted;
  - the branch of a tree whose folder is gone (a cache cleaner emptied
    `~/.cache`, say), a killed run's `pr-update/scratch-*` and a kept tree's
    `pr-update/failed-*` alike. Pruning walks the folders under
    `worktrees/`, and a kept record whose folder is gone is not used. An
    `update` served from the same git directory removes a scratch branch when
    it has a PR to update there (`releaseStaleScratch`), but after the build
    that happens only if the person runs it with that checkout as the project
    root.

  By hand, in the checkout: `git worktree remove --force <folder>` if the
  folder is there, else `git worktree prune`; then `git branch -D <branch>`.
  Git refuses to delete the branch while the worktree's record is there. The
  build puts this in the README.
- `submodule.*` config keys that a killed run did not put back stay in that
  checkout, as today: nothing records what they were.

A Decision block below that the amendment changes ends with "(amended
2026-12-24, not built yet)". The build drops "not built yet".

## Decision

Option A. B lost on criterion 1, C on cost and the guard. Details to build:

- **Scope.** The standalone binary's `standalonePorts` gets the new
  `locate`, and the clone manager prompts and reads the machine file. The
  engine updates a target other than the project root only in a managed
  clone, whichever host runs it: a host supplies `SurveyEnv.clones`, and
  pr-update exports the standalone run's clone manager for that. sdlc
  offers the cache. (amended 2026-12-24, not built yet)
- **Directories.** Every path below comes from `standalone('osdlc')` with
  `envVars('OSDLC')`, pinned to the Xdg convention as devlink pins it, then
  `.app('pr-update')`. `OSDLC_ROOT` moves all of it
  ([machine-files.md](../../../../../../standards/machine-files.md)). The
  table and the paths elsewhere in this record are the Linux and macOS
  defaults. The `XDG_*` and `OSDLC_*` variables move them, and Windows uses
  `%APPDATA%` and `%LOCALAPPDATA%`
  ([Where files go](../../../../../../standards/machine-files.md#where-files-go)).
  devlink's
  `PR_UPDATE_*` variables keep covering only its own files in
  `~/.config/pr-update/`.

  | What | Home | Default path on Linux and macOS |
  | --- | --- | --- |
  | Machine file | config | `~/.config/osdlc/pr-update/config.yaml` |
  | Clones | cache | `~/.cache/osdlc/pr-update/repos/<host>/<owner>/<name>.git` |
  | Run worktrees of every target, the project root included | cache | `~/.cache/osdlc/pr-update/worktrees/<host>/<owner>/<name>/<run>` |
  | Kept worktrees: run worktrees left where they ran | cache | `~/.cache/osdlc/pr-update/worktrees/<host>/<owner>/<name>/<run>` |
  | Kept-tree records | state | `~/.local/state/osdlc/pr-update/kept/<host>/<owner>/<name>/<number>.json` |
  | File attempts of every target | state | `~/.local/state/osdlc/pr-update/attempts/<host>/<owner>/<name>/` |

  Every per-repository path is lower-cased and carries the host. A target's
  `host/owner/name` is lower-cased once, when the target is resolved, and
  every clone, kept and attempt lookup compares that form, so `Acme/API` and
  `acme/api` are one target. `findKept` (`src/update/kept.ts`) uses that
  layout and matches on host as well as repository. A project root whose
  remote names no host is filed under `github.com`. An old
  `<projectRoot>/.pr-update/` is neither read, moved nor deleted; `update`
  notes it once. (changed during the build: Build note "The ownership contract")

  The same repository can be served from different git repositories on
  different runs: as the project root from one checkout or another, or from
  the clone. So a kept record of a non-root target also stores the git
  directory that owns the worktree (`git rev-parse --git-common-dir`).
  Discarding, by hand or because the PR moved, goes through that git
  directory, not the one serving the run. When that directory is gone, it
  removes only the kept directory and record. `--retry-failed` uses a kept
  worktree only when the run is served from its owner. Otherwise the run
  names the kept worktree and its owner, leaves both alone, and skips the PR
  with reason `kept elsewhere`. (amended 2026-12-24, not built yet)

  A kept worktree is not moved: it stays the run worktree it was, on a branch
  named for the PR, and its record names it. The run goes on in a new run
  worktree. So a kept tree is on the filesystem it ran on, a PR with
  submodules can be kept, and a cache cleaner that empties the cache removes
  kept trees too. The record is what tells a kept tree from a dead run's
  worktree. Everything pr-update makes is its own to delete once no live run
  uses it: a kept tree is evidence, not work, and `pr-update kept push` copies
  one out as a branch for a person to work on. Attempt records are history
  nothing re-derives, so they stay in the state home. (changed during the
  build: Build note "The ownership contract")
- **Machine file.** Read and written with `machineConfigFile`, which gets an
  `app` option first (a config-layers change), and is passed the pinned
  `dirs`. Its relocation variable is `PR_UPDATE_MACHINE_CONFIG`, named
  explicitly, because the default, `OSDLC_MACHINE_CONFIG`, would be shared by
  every osdlc tool. `PR_UPDATE_CONFIG` still moves only the project file.
  Keys:
  - `checkout: local | mirror`. Unset until the person answers. `mirror`
    serves every target other than the project root from a clone. `local`
    never clones, so only the project root is updated and every other target
    is skipped. An answer saved before the amendment still counts: `local`
    as the refusal to clone it was, `mirror` as consent for every target,
    those with a found checkout included. See the amendment's costs under
    Consequences. (amended 2026-12-24, not built yet)
  - `mirror_dir: <path>`, optional.
  - `mirror_max_age_days: <n>`, default 30. It applies only to whole clones.
    `0` turns automatic pruning of clones off, and a bare `mirror prune` then
    removes no clone unless given `--older-than` or `--all-clones`. Dead run
    worktrees are removed either way. (changed during the build: Build note 1)

  None of these keys is in the project schema, so neither `pr-update.yaml` nor
  its `.local` overlay can set them. A repository cannot choose where the tool
  writes on a person's disk.
- **Finding existing checkouts.** `locate` is `locateCheckout` from
  `@osdlc/ecosystem` (D-ZVIA). It reads `roots` from `repositories.yaml` and
  matches each checkout's `origin`. With no roots it scans the directory that
  holds the project root's main checkout, or the one above it when that
  directory is named after the project root's own owner (an `<owner>/<name>`
  layout). It never steps above the person's home directory: a project root
  directly in home uses home, and one that is home itself gets no default root.
  A host's `locate` answer is used the same way. Rules:
  - Each match resolves to its main checkout and is counted once. Linked
    worktrees are not separate checkouts.
  - A found checkout is only read. It seeds a new clone (Clone step 3), and
    `unpushed_local` reads `git worktree list` in every matching checkout,
    each against its own `origin/<head>`. Nothing is fetched, branched or
    registered in it, and no new run worktree or kept tree belongs to it.
    The only change ever made in it is removing what an earlier version left
    (Amendment, "What earlier versions left in found checkouts").
    `--remote` applies to the project root only. (amended 2026-12-24, not
    built yet)
  - A shallow checkout seeds no clone, since its history is cut, and neither
    does a partial clone (one made with `--filter`), since objects are
    missing from it. The guard reads both as any other. (amended 2026-12-24,
    not built yet)
  - The run builds one index of the roots and resolves every target once,
    shared by the two target resolutions an `update` makes (`survey` and the
    executor).
  - Every git call in a found checkout and in a run worktree runs with hooks
    off (`core.hooksPath=/dev/null`). A run worktree holds the PR's own
    files, so a relative `core.hooksPath` such as `.husky` would run hooks
    the PR's author wrote. (added during the build: Build note 1; amended
    2026-12-24, not built yet)
- **Who clones.** Only `update --apply`, with `checkout: mirror` or a consent
  below. `survey` and a rehearsal fetch a clone that exists and otherwise
  report the target as not measured, naming `pr-update mirror enable`.
  `survey` takes the clone's lock without waiting and holds it while it
  fetches and reads the clone, so a prune cannot remove it part-way. When
  another run holds the lock, `survey` reads the clone as it is without one;
  if the clone is gone after that read (a prune held the lock), what was read
  is dropped and the target is reported not measured, with a note. A
  rehearsal holds it as `update --apply` does (Pruning clones, below), but
  claimed without waiting, and skips a busy clone as `mirror busy`. Both write
  the clone's last-used stamp, so a clone only surveyed is not pruned as
  unused. A survey's unscoped fetch of a managed clone prunes (`--prune`), since the
  clone is pr-update's own. It removes no clone. In a clone, `survey`
  runs `git maintenance run --auto` in the foreground after its fetch, while
  it holds the lock, as every fetch of a clone does (Build note "The folder
  rule"). So `survey` writes nothing but its fetches into a clone, a clone's
  maintenance, the clone's stamp and the clone's lock file, and nothing in a
  found checkout. (changed during the build: Build note 1; amended
  2026-12-24, not built yet)
- **Consent.** Any one of these is consent to clone for the run: `--mirror-dir
  <dir>`, `PR_UPDATE_MIRROR_DIR`, or `checkout: mirror`. `--mirror-dir` and
  the variable win over `checkout: local` for that run. `OSDLC_ROOT` and the
  home variables are not consent: tests set them.
- **Location of clones**, first match wins:
  1. `--mirror-dir <dir>`;
  2. `PR_UPDATE_MIRROR_DIR`;
  3. `mirror_dir` in the machine file;
  4. `repos/` in the cache home (table above).

  One `<host>/<owner>/<name>.git` each, lower-cased. The host keeps an
  Enterprise `acme/api` apart from github.com's, and separate segments keep
  `a-b/c` apart from `a/b-c`.
- **First use asks.** The prompt runs in `update --apply` when a GitHub
  target has no clone yet and nothing above gives or refuses consent. A
  target the clone cannot serve (below) never prompts. It names the
  repositories, the checkout each clone would be seeded from, if any, the
  clone directory, the expected size (`gh repo view --json diskUsage`), and
  that working trees are never touched. (amended 2026-12-24, not built yet)
  Answers:
  - Enter writes `checkout: mirror`, and no `mirror_dir`, so the default
    location can still change.
  - A typed path writes `checkout: mirror` and `mirror_dir`. It is expanded
    and made absolute, then checked as clone step 1 checks every location.
  - `n` writes `checkout: local`, so the question does not come back.

  The run prints the machine file's path. A write that loses a race to
  another run's prompt re-reads the file: when it holds the answer the person
  gave here, the run goes on with it; when it holds another, the run adopts
  neither and clones nothing, with a note. When
  the file cannot take the answer, because it is not valid YAML or its top
  level is not a map, nothing is asked: the run exits 14, the config-invalid
  code, naming it, and `mirror enable` and `mirror disable` do the same. A bad
  value in it is noted with the file's path and ignored. (changed during the build: Build note 1)
- **No terminal.** When `canPrompt()` is false, a GitHub target has no
  clone yet, and nothing gives or refuses consent, `update --apply` exits 2
  and names `--mirror-dir`, `PR_UPDATE_MIRROR_DIR` and
  `pr-update mirror enable`. So an unattended `--apply --repo X` with no
  saved answer fails until someone gives one, in two cases: X has no checkout
  on the machine, which was skipped before this record, and X has a found
  checkout, which was updated there before the amendment. `checkout: local`
  turns the failure into a skip. It does not bring back updating X in its
  checkout: only consent to clone gets X updated again. The nightly
  `pr-update.yml` never reaches this: it updates only the repository it
  checks out. (amended 2026-12-24, not built yet)
- **`pr-update mirror`.** The prompt's answers are also commands, as
  `cli-interface.md` section 8 asks:
  - `enable [--mirror-dir <dir>]` writes `checkout: mirror` and, with `--mirror-dir`,
    `mirror_dir`, after checking it as clone step 1 does (changed during the build: Build note 1);
  - `disable` writes `checkout: local`;
  - `list` shows each clone's repository, size, last use and kept worktrees;
  - `prune`, below.
- **Clone.** GitHub only. A bare `owner/name` means a repository on the
  project root's host when that is GitHub (github.com or Enterprise, cloned as
  `host/owner/name`), else github.com. A target on another host, such as
  Forgejo, is skipped with a message, checkout or not. (amended 2026-12-24,
  not built yet) Steps:
  1. check the mirror directory, whichever location it came from: it must
     not be inside a git working tree, and must be missing, empty or already
     marked by this tool, and belong to the person running it, as must its
     marker, a plain file. On POSIX no one else may write to it: writable by
     all (`mode & 0o002`) is refused, sticky bit or not, and writable by its
     group (`mode & 0o020`) unless the group is a user private group of the
     person's: the platform is not macOS (where every user's primary group
     is the shared `staff`), and the folder's group, the process's primary
     group (`process.getgid()`) and its uid (`process.getuid()`) are one
     number. That is what every folder a person makes looks like under umask
     `002` with user private groups (the default on Ubuntu, Debian and
     Fedora). The refusal names the
     `chmod go-w` that fixes it, or choosing a clone directory on a
     filesystem with Unix permissions (`--mirror-dir`,
     `PR_UPDATE_MIRROR_DIR`, `mirror enable --mirror-dir`), since exFAT, FAT
     and SMB shares show every folder as writable by all. The tool makes
     every folder it creates itself with mode `0o755` at most, whatever the
     umask: the clone directory and the `<host>`/`<owner>` folders, the
     folders above each run worktree (made before `git worktree add`, which
     would make them under the umask), each kept place, the machine file's
     folder and the attempt records' folders. So it never refuses one it
     made. The clone folder itself (made by `gh`) and each run worktree's
     folder (made by `git`) take the umask; for them only the owner is
     checked. Otherwise the run exits 2 and names the directory,
     having written nothing. Then write the tool's marker at its root if it
     is not there yet, create-if-absent, so two runs marking a new directory
     at once do not fail each other's check (changed during the build: Build note 1);
  2. take the clone's lock (`@osdlc/file-lock`), the file
     `<host>/<owner>/<name>.git.lock` beside the clone, so it exists before
     the clone does and survives the rename and the clone's removal;
  3. `gh repo clone <owner>/<name> <tmp> --no-upstream -- --bare`, with
     `GH_HOST` set to the target's host (port kept) and hooks off, where
     `<tmp>` is `<name>.git` inside a staging folder beside the final
     directory, `.tmp-<name>.git-<pid>-<random>`, which `mkdtemp` makes with
     mode `0700`, so no one else can reach the clone before step 7 (git needs
     an empty or missing target, so nothing is written at `<tmp>` first)
     (changed during the build: Build note 1). When a found checkout passes
     the folder rule and is neither shallow nor a partial clone, the git flags
     also carry `--reference-if-able <git dir> --dissociate`: the clone copies
     that checkout's objects from disk, fetches only what is missing, and
     keeps no link to it. `<git dir>` is the checkout's
     `git rev-parse --git-common-dir`, made absolute, not its folder: git
     refuses a linked worktree there ("as a linked checkout is not supported
     yet"), and a bare store's match is one. When several checkouts qualify,
     the first by path seeds the clone; of a host's answer, its `path` comes
     before its `others`. `--reference-if-able` clones
     without the seed when git refuses it, but not when the seed turns out to
     lack objects, where the clone fails. So a seeded clone that fails is
     made once more without the seed, in a new staging folder, before the
     target is skipped (amended 2026-12-24, not built yet);
  4. in the clone's own config, set `credential.https://<host>.helper` to an
     empty value and then to `!<gh> auth git-credential`, the two lines
     `gh auth setup-git` writes, so the fetch in step 6 and later fetches and
     pushes authenticate whatever the person's global git config holds.
     `<gh>` is `gh`'s absolute path, found on the absolute `PATH` entries
     only, shell-quoted: git runs the helper through the shell in the run
     worktree, which holds the PR's files. When no such `gh` is found, no
     helper is set, with a note (changed during the build: Build note 1);
  5. set `core.longpaths=true` (Windows paths under the cache are deep), and
     `maintenance.auto=false` and `gc.auto=0`, so no git starts a background
     maintenance that writes in the clone while it is hardened, moved or read
     without its lock (changed during the build: Build note 1);
  6. delete every `refs/heads/*`, set the fetch refspec, fetch with `--prune`,
     given the two settings of step 5 with `-c` too, then run
     `git maintenance run --auto` in the foreground, as after every fetch of
     a clone while its lock is held;
  7. write the clone's stamp and marker, take write for group and others off
     everything in `<tmp>` (`chmod -R go-w`), then rename `<tmp>` into place
     and remove the staging folder (changed during the build: Build note 1).

  A step that fails removes the staging folder, and the target is skipped
  with the error. A staging folder a killed run leaves is a `.tmp-*`
  leftover, which pruning removes once it is an hour old.

  A clone that exists is used only when this tool made it: a real directory,
  not a symbolic link, holding the tool's marker as a plain file, with the
  clone, the marker and the mirror directory owned by the person running it
  (by uid, on POSIX). The `<host>` and `<host>/<owner>` folders between, as
  far as they exist, and the mirror directory must be real folders (the
  mirror directory may be a link to one) that person owns and no one else
  can write to (by the rule of step 1); that is checked before a clone is
  made there too. Anything else at the clone path is never used or
  replaced, and the target is skipped saying why. A run looks at a clone
  again once it holds its lock: one a prune removed before the run took the
  lock is made again under that lock by `update --apply` with
  `checkout: mirror` consent, and otherwise its target is skipped with a
  note, never an error. (added during the build: Build note 1)
- **Trust.** The trust gate runs for each target before a command or agent
  starts in its worktree: `lockfile_install`, `resolvers`, a `verify` other
  than `none`, `repair.command` and `repair.agent`, from any config layer or
  flag (`worktreeCommands` in `src/trust.ts`). The project root is keyed by
  its path. A clone is keyed by
  `host/owner/name`, with the host's port left out, as trust-repo's
  repository keys take it (`pr-update trust host/owner/name` records one).
  `--trust` covers every target of the run. An untrusted
  target is skipped with reason `untrusted`, and the run goes on with the
  others. (changed during the build: Build note 1; amended 2026-12-24, not
  built yet)
- **Attempts and the lease, per target.** The run's attempt store and lease
  route by repository:
  - The project root keeps its `--remote` and lease. Its `file` store is
    the state store, like any other target's (changed during the build:
    Build note "The ownership contract").
  - `git-ref` for any other target is bound to that target's clone and its
    `origin`. (amended 2026-12-24, not built yet)
  - `file` for any other target is the state store (table above), one file
    per `host/owner/name`, head and base. `clear` and `prune`
    route the same way.
- **Branch mode.** `branch` mode skips non-root targets.
- **Report.** Each repository in the JSON report carries
  `checkout: { path, source: root | clone }`. A run that makes a clone
  prints the checkout it was seeded from, or that none was found under the
  roots. (amended 2026-12-24, not built yet)
- **Cleanup.** What removes what:

  | Item | Removed by |
  | --- | --- |
  | A run's worktree and scratch branch | The run, in a `finally` (`src/update/execute.ts`). A killed run's are removed by the next `update` served from the same git directory with a PR to update there, or by pruning (below) |
  | A killed run's worktree under `worktrees/` in the cache | Pruning, automatic or by hand, whatever repository it belongs to |
  | A kept worktree (`keep_failed`) | `--discard-kept`, `--retry-failed`, or the PR moving, whatever is in it; `mirror prune --discard-kept` with its clone; a cache cleaner (changed during the build: Build note 1, Build note "The ownership contract") |
  | `origin/<branch>` for a deleted branch | `fetch --prune` on each unscoped fetch of the project root or a managed clone (amended 2026-12-24, not built yet) |
  | Unreachable objects | In a managed clone, `git maintenance run --auto` in the foreground after each fetch, under the clone's lock: a clone has git's automatic `gc` and background maintenance off. Elsewhere, git's automatic `gc` (changed during the build: Build note 1) |
  | A whole clone the person no longer targets | Automatic pruning by age, or `pr-update mirror prune` |

  Neither macOS nor common Linux setups clear `~/.cache` on their own, so
  without pruning the cache keeps one clone for every repository a run ever
  targeted.
- **Pruning clones.** A run never changes a clone without that clone's lock.
  An `update` run takes the locks of every clone it will use before its
  survey, in sorted path order. It holds each from its clone or fetch
  through its `git worktree add`, as one step, and again for `worktree
  remove` and for discarding a kept worktree of the clone; a clone with no PR
  to update is let go as soon as the run has picked its PRs. Taking a lock
  back, it waits only when it holds no other clone's lock, and otherwise
  claims without waiting. So a run waits only for a lock that sorts after
  every lock it holds, or while it holds none, and no two runs wait on each
  other in a cycle. A worktree whose lock it cannot get back is not removed:
  the run leaves it, with a note naming it. A run worktree is then a dead
  run's, which the next run in that clone or `pr-update mirror prune`
  removes; a kept worktree waits for another `--discard-kept`. With several targets, a clone whose turn
  comes later stays held while the targets before it are updated. It writes
  the last-used stamp when it first takes the lock. `update --apply` waits up
  to 60 seconds for each lock, then skips the target with reason `mirror
  busy`; a rehearsal does not wait. Between those steps the clone is in use through the
  run's worktree, which git records in the clone. Pruning takes
  the lock without waiting and holds it through the stamp check and the
  removal, and removes the lock file last. Under the lock, pruning first removes worktrees whose run is dead (by pid
  and start time, below), then skips a clone that still has any. A clone
  or temporary directory whose lock it cannot take is skipped. A clone
  directory without the tool's marker was not made by this tool and is never
  removed. A `.tmp-<name>.git-<pid>[-<random>]` directory is recognised by its name instead,
  inside a mirror directory that carries the tool's marker (clone step 1), so
  one left by a killed clone is removed once it is an hour old. A clone is renamed
  to such a name before it is deleted, so a removal that stops part-way leaves
  a leftover the next prune removes, not a broken clone at the clone path.
  Nothing is removed from a folder that `checkClone` would refuse (another
  user's, or one someone else can write to by the rule of clone step 1), and
  no walk follows a symbolic link. Under `worktrees/` the refusal names
  `chmod -R go-w <worktrees directory>`; under the clone directory, clone step
  1's fix. (changed during the build: Build note 1, Build note "The ownership contract")

  Pruning also walks `worktrees/` in the cache, which holds the run
  worktrees of the project root as well as clones (amended 2026-12-24, not
  built yet). A directory whose run is
  dead is removed. A run directory is named `<pid>.<time>`, the time in ms
  when the run began; the run is dead when no process has that pid or the
  process with it started more than 10 minutes after that time
  (`sameProcess` from `@osdlc/file-lock`, with a `toleranceMs` of 10
  minutes), so a reused pid keeps no dead run's worktree. The margin is wide
  because the start time is read against the wall clock, which a clock step
  (NTP, a suspended laptop) can move by more than `sameProcess`'s default 2
  seconds, and a live run misread as dead would lose its worktree. A start
  time that cannot be read counts as alive. Pids belong to one machine, so
  the cache and state directories must not be shared between machines.
  First its `.git` file is read: it names `<common-dir>/worktrees/<id>`, whose `commondir` file gives the
  owning git directory; that record's `gitdir` must name the directory back.
  When the owner still exists, pruning runs `git worktree remove --force`
  there and deletes the dead run's scratch branch and any other `pr-update/`
  branch the worktree is on, holding the clone's lock when the owner is a
  managed clone. A run worktree a valid kept record names is a kept tree and
  is left, unless git lists it on a scratch branch. An owner whose
  `git worktree list` cannot be read, or does not show the directory, keeps
  it. pr-update reads no worktree locks of its own: git refuses to remove a
  locked one, and that refusal is a failure (exit 1), with the clone kept.
  The one lock it reads is git's own `initializing` on a dead run's
  worktree, which a killed `git worktree add` leaves: that one is unlocked
  and the removal retried.
  (changed during the build: Build note 1, Build note "The ownership contract") Never a bare
  `git worktree prune`, which would drop the person's own worktrees whose
  folders are missing. With the owner gone, or records that do not name the
  directory, only the directory is removed.
  `mirror list` shows these directories too, so a deleted or no-longer-targeted
  checkout leaves nothing behind in the cache. This walk ignores the age
  setting. (changed during the build: Build note 1)
  - *Automatic.* At the end of an `update --apply` that served a target from
    a clone or wrote under `worktrees/`, the run walks `worktrees/` and
    removes clones whose stamp is older than `mirror_max_age_days`. It notes
    each thing removed, each thing left for a folder someone else could
    write to or a clone it may not change, each failure, and the space
    freed; a failure does not change the run's exit. A run that never
    touches the cache, or that a signal stopped, never removes anything.
    (changed during the build: Build note 1)
  - *By hand.* `pr-update mirror prune` walks `worktrees/` and removes clones
    past the age (none with the age at `0`, unless `--older-than` or
    `--all-clones` is given).
    `--older-than <days>` overrides it, `--all-clones` takes every clone
    (`--all` is cli-tool's own, for `--help --all`), `--dry-run` only
    reports and takes no lock. It and `list` take `--mirror-dir`, so a
    directory left behind by a moved `mirror_dir` can be cleaned. It exits 1
    when something could not be removed or read. (changed during the build: Build note 1)
  - *Never removed:* a clone whose lock another process holds, one with a
    kept worktree, or one with a live run's worktree, even with
    `--all-clones`. `mirror prune --discard-kept` removes the kept worktrees
    of a clone it is removing first, whatever is in them. A worktree git will
    not remove (one locked with `git worktree lock`) stays as a failure, and
    its clone with it.
    (changed during the build: Build note 1, Build note "The ownership contract")
  - Removing a clone leaves its repository's attempt records in the state
    home. They are history, not cache, and later runs read them, from a
    clone or as the project root. (amended 2026-12-24, not built yet)

## Consequences

- Touches `src/defaults.ts` (`locate`, per-target store and lease),
  `src/survey.ts` (target resolution, descriptions, the report's `checkout`
  field), `src/update.ts` (worktree and kept roots), `src/commands.ts` (flag,
  variable, prompt, per-target trust), a new machine-file module, a new
  `mirror` command, the exit codes table and `README.md`. About 700 non-test
  lines, estimated. Before it: config-layers' `machineConfigFile` gets its
  `app` option, `typed-git` gains SSH-alias-aware remote matching (moved
  from sdlc), `@osdlc/ecosystem` ships `repositories.yaml` and
  `locateCheckout` on top of it (D-ZVIA), and trust-repo keys a clone by
  repository.
  Does not supersede D-0001..D-0004.
- **The amendment's costs.**
  - A clone on disk for each repository a `--repo` run updates, even when the
    person has a checkout of it.
  - A first `--repo` run asks for consent to clone, sdlc's included. An
    unattended one with no saved answer, which updated a target in its found
    checkout, exits 2 instead (Decision, "No terminal").
  - Someone who saved `checkout: local` chose to skip repositories with no
    checkout. Now every target but the project root is skipped, those with a
    checkout included, until they run `pr-update mirror enable`. The build
    makes the skip's note name that command.
  - Someone who saved `checkout: mirror` gets a clone of every target, those
    with a checkout included, with no new question and no size shown first.
    The run prints each clone it makes.
  - `survey` and a rehearsal no longer measure a target in its found
    checkout. They use a clone that exists, and only `update --apply` makes
    one, so a person who only surveys, or who saved `checkout: local`, sees
    the target as not measured. `pr-update mirror enable` alone does not
    bring the measurement back: an `update --apply` for the target has to run
    first.
  - Trust given to a found checkout does not cover the clone. A checkout is
    trusted by its path and a clone as `host/owner/name` (`targetTrustKey` in
    `src/trust.ts`). For a target whose settings run commands, `update
    --apply` at a terminal asks again. A rehearsal, `--no-trust` and an
    unattended run skip it as `untrusted` until the person runs `pr-update
    trust host/owner/name`.
  - A target on a host other than GitHub that a found checkout used to serve
    is skipped.

  What it buys: a run never works inside a repository pr-update did not make,
  other than the project root it was run in. What is left there is removing
  its own leftovers from earlier versions. The code that fetches, branches and
  adds worktrees in such a repository goes, Known problem 30 with it, and
  Known problem 29 shrinks to those removals.
- **Known limit: unpushed work in a checkout the tool cannot see.** A
  repository checked out outside every root still runs from the clone.
  `unpushed_local` cannot fire there, and `--force-with-lease` guards only
  against changes on the remote. A run can therefore force-push over a branch
  whose local checkout holds commits that were never pushed. The README states
  this next to the mode, and the run's notice names the searched roots so a
  missed one is visible.
- **`file` attempt records are one store per repository.** As accepted, a run
  started inside a repository read and wrote `<projectRoot>/.pr-update/attempts`,
  and one that reached it with `--repo` the state store, so neither saw the
  other's records. Since the build both use the state store, keyed by
  `host/owner/name` (Build note "The ownership contract"). `git-ref` shares records across machines
  too (B-0003).
- pr-update keeps state under two roots for a while: everything above and the
  trust store (`<state>/osdlc/pr-update/trusted/`) under `osdlc/pr-update/`,
  and devlink's files under `pr-update/`. Each category lives in one place, and
  devlink's can move over later. Trust granted under the old
  `$XDG_STATE_HOME/pr-update/trusted/` was not carried over: a person runs
  `pr-update trust` again.
- A host that builds one attempt store or lease for several repositories has
  the same problem the facts name for `git-ref`. That is outside this record.

## Follow-ups

- A machine target for `pr-update config set`, in cli-tool's `config-command.ts`
  so every tool gets it. `pr-update mirror enable` and `disable` cover the
  `checkout` and `mirror_dir` keys until then.
- Move devlink's files under `osdlc/pr-update/`, or keep them where they are
  on purpose. The trust store has moved: trust-repo resolves it through
  tiered-dirs with its `app` option, as tool `osdlc`, app `pr-update`, so
  consent given to pr-update covers no other osdlc tool.
- Project config at `<repo>/.osdlc/pr-update.yaml` instead of `pr-update.yaml`
  at the root. No repository commits a `pr-update.yaml` today, so the move would
  break no one, but it is not part of this record.
- ref-lease should take a runner. Done: it takes one now, and a target's
  `git-ref` record and lease run on the same runner and environment as the
  target's other git calls (`targetGitOptions`), so they go through
  `withoutRepositoryVars` too. They used to name the target's repository in
  their environment instead (Build note "Repository variables (`GIT_DIR` and
  the rest)").
- A folder check on Windows. Ownership and mode are checked on POSIX only:
  NTFS ACLs are not read, so on Windows a clone directory or `worktrees/`
  that another user can write to is not refused.

## Build notes

- **Decision text edited during the build.** This is Build note 1. S6 to S8 changed the Decision
  to match the code as it was built. Each block they changed ends with
  "(changed during the build: Build note 1)", and each block they added with
  "(added during the build: Build note 1)". The accepted wording of each, and
  the note that explains the change:
  - `mirror_max_age_days`: "a bare `mirror prune` then removes no clone
    unless given `--older-than` or `--all`". See "`mirror prune`'s flags".
  - A located checkout's run worktree: "Inside the checkout the run writes
    only git's worktree records, its scratch branch and the fetched
    `origin/*` refs. A killed run leaves its worktree and scratch branch until
    pruning (below) or a later run on the same checkout removes them." See
    "What a run writes in a located checkout" and "What a killed run can
    leave in a located checkout".
  - Hooks off in a located checkout: not in the accepted text. See "Hooks off
    in run worktrees and other repositories".
  - Who clones: "They take the clone's lock for the fetch and write the
    clone's last-used stamp, so a clone only surveyed is not pruned as
    unused. They prune nothing." See "`survey`, rehearsals and the clone
    lock".
  - First use asks: the accepted text ended at "re-reads the file and uses the
    answer it finds", with nothing on a machine file that cannot take the
    answer (exit 14) or a bad value in it. The build never adopted another
    run's answer, so S13 rewrote that sentence to say what a lost race does.
    See "A machine file that cannot take an answer".
  - `pr-update mirror`: "`enable [--dir <dir>]` writes `checkout: mirror`
    and, with `--dir`, `mirror_dir`". See "`mirror enable --mirror-dir`".
  - Clone step 1: the directory "must not be inside a git working tree, and
    must be missing, empty or already marked by this tool", with no rule on
    owner or mode. See "The folder rule".
  - Clone step 3: "`gh repo clone <host/owner/name> <tmp> --no-upstream --
    --bare`", with no `GH_HOST` and nothing on hooks, where "`<tmp>` is
    `.tmp-<name>.git-<pid>` beside the final directory". See "Clone step 3",
    "Hooks off in run worktrees and other repositories" and "The folder
    rule".
  - Clone step 4: the helper was "`!gh auth git-credential`", `gh` looked up
    on `PATH` by the shell. See "The credential helper".
  - Clone step 5: "set `core.longpaths=true`" only. Clone step 6 ended at
    "fetch with `--prune`", and step 7 was "write the clone's stamp and
    marker, then rename into place". See "The folder rule".
  - A clone that exists: not in the accepted text, which did not say when a
    clone already at the clone path is used, or what happens when a prune
    removed it first. See "The folder rule" and "Clone locks".
  - Trust: "A clone is keyed by `host/owner/name`, which trust-repo does not
    support yet (with [osdlc/osdlc#1010](https://github.com/osdlc/osdlc/issues/1010))."
    trust-repo's repository keys are now built. See "Ports in names and
    paths".
  - The Cleanup table: the kept-worktree row ended at "or the PR moving", the
    `origin/<branch>` row read "`fetch --prune`, on each unscoped run that
    fetches", and the unreachable-objects row read "git's automatic `gc`"
    for every git directory, though a clone has it off (S13 found the table
    disagreeing with the build). See "Kept trees", "A located checkout's
    fetch does not prune" and "The folder rule".
  - Pruning clones: "An `update --apply` holds a clone's lock from its clone
    or fetch through its `git worktree add`, as one step, and again for
    `worktree remove`. … It waits up to 60 seconds for the lock, then skips
    the target with reason `mirror busy`." Dead worktrees were found by "the
    executor's existing check", and a `.tmp-*.git-<pid>` folder "left by a
    killed clone is removed", with no hour's wait, no probe folders, no
    rename before deleting, and no folder rule. See "Clone locks", "Telling a
    dead run", "Leftovers" and "The folder rule".
  - The walk of `worktrees/`: "A directory whose run is dead (the same pid
    check) is removed. … pruning runs `git worktree prune` there and deletes
    the dead run's scratch branch." See "Telling a dead run", "Removing a
    dead run's worktree" and "One check before a removal".
  - *Automatic*: "It prints each one removed and the space freed. A run that
    never touches the cache never removes anything." Nothing on failures,
    folders it left, or a signal. See "Pruning at the end of a run".
  - *By hand*: "`--all` takes every clone, `--dry-run` only reports", with
    nothing on locks or the exit code. See "`mirror prune`'s flags" and "One
    check before a removal".
  - *Never removed*: "a clone whose lock another process holds, or one with a
    kept worktree, even with `--all`. `mirror prune --discard-kept` removes
    the kept worktrees first." Nothing on a live run's worktree. See
    "`mirror prune`'s flags".
- **What a run writes in a located checkout.** Nothing in its working tree,
  index or HEAD. In its git directory:
  - a `worktrees/<id>/` record for each run worktree and kept tree, which
    live under pr-update's cache;
  - the run's scratch branch, `pr-update/scratch-<run>`, deleted at the end,
    made with `--no-track` so it writes no `branch.<name>.remote` or `.merge`
    keys in the checkout's config (the final review of the omnibus found
    them written while a run was on, and left by a killed one);
  - a kept tree's branch, `pr-update/failed-<owner>-<name>-<number>`, kept
    until the tree is discarded;
  - the objects the update builds (merges, rebases, repair commits, and the
    record and lease commits of `git-ref`), and the reflog entries of the
    refs above;
  - `refs/remotes/origin/*` from the run's fetch and push;
  - with `git-ref`, local `refs/pr-update/*` refs mirroring the remote's
    record and lease;
  - the line `/.pr-update-verify.log` in `info/exclude`, written once, when a
    kept tree gets a verify log;
  - with submodules, the `submodule.<name>.url`, `.active` and `.update` keys
    in its config, set for the update and put back as they were after each PR, and
    the submodule clones git makes for the run worktree;
  - nothing in `rr-cache/`: pr-update's merges, rebases and commits there run
    with `rerere.enabled=false`, so rerere neither replays nor records, and no
    `rr-cache/` is made (Build note "The ownership contract").

  pr-update's own git calls there start no `gc --auto` (`targetGitEnv`
  sets `gc.auto=0` and `maintenance.auto=false`); the person's own git
  commands still do.
- **What a killed run can leave in a located checkout.** The run worktree's
  record and the scratch branch (the next run on that checkout removes them,
  since the run's pid is in the worktree's name); `submodule.*` keys that
  were not put back; and, when it stopped between moving a run worktree to
  its PR's branch and writing the record, a run worktree on a
  `pr-update/failed-*` branch with no record. Pruning removes it as a dead
  run's worktree, with that branch. Outside
  the checkout it can leave the run worktree's folder under the
  cache and, with `git-ref`, a lease ref on the remote until its TTL ends.
- **Cleaning up in a located checkout.** The run never runs a bare
  `git worktree prune` there, which would also drop the person's worktrees
  whose folders are missing. When `git worktree remove` of a run's own tree
  fails, it deletes only that tree's `worktrees/<id>/` record, after checking
  that its `gitdir` names a folder under pr-update's own directories.
- **Kept trees.** *Superseded by Build note "The ownership contract"; kept as the record of what was built before it.* A record is used only when its `path` is the kept path its
  file name gives, compared by the real path of its folder. A tree whose
  owning git directory is gone, or that git cannot read, or that someone has
  changed, is never removed for being stale, `--retry-failed` included: the
  PR is skipped until `--discard-kept`. An owner that cannot be read is not
  gone (only `ENOENT` and `ENOTDIR` say so): `update --discard-kept` then
  refuses the record, where before the last review round it took the owner for
  gone and removed the tree. This holds for the project root's
  kept trees too, where `--retry-failed` used to discard a changed one.
  Different filesystems are found by renaming an empty probe folder,
  `.pr-update-probe-*`, into the kept directory and reading `EXDEV`; git's
  text, read in the C locale, is only a fallback. After the second review, a
  restack child (`--restack`) gets every kept-tree check another PR gets
  (changed, owner gone, kept elsewhere); before, a child whose kept tree a
  person had changed was updated and force-pushed. And a child's target's
  own attempt record is checked for an error again after `restackTarget`
  (`broken`), whose look-up of the child's new key can fail too; before, that
  failure read as no record and the child was pushed.
- **Kept records are not trusted.** *Superseded by Build note "The ownership contract"; kept as the record of what was built before it.* A checkout's kept place,
  `.pr-update/failed/`, is in its working tree, so a cloned repository can
  commit a record there that names another repository's git directory and a
  branch to delete. Built after review, a record is refused when its branch
  is not `pr-update/failed-<owner>-<name>-<number>`, its path is not an
  absolute path to that PR's kept folder, or it names a `gitDir` in a
  checkout's own place, where pr-update never writes one. A tree is removed
  only through the git directory serving its place, and only when `git
  worktree list` there shows the folder on the record's branch; that check
  runs before any git runs in the folder. A refused record and its folder are
  left as they are, listed in the report's `keptRefused`, and the PR is
  updated as if nothing were kept, so a committed file cannot hold a PR back.
  After the first review of these fixes, that check was split. A folder `git
  worktree list` does not show at that path, or a kept path that is a
  symbolic link, is refused as before. A folder it shows at that path on
  another branch, or detached, is the person's: the PR is skipped as changed,
  nothing is removed, and `--discard-kept` leaves it (`keptLeft`). Every
  removal of a kept tree, a keep replacing the PR's old one included, checks
  the folders from the place's root down to it. The final review of the
  omnibus found that `mirror prune --discard-kept` force-removed a kept tree
  of a clone with no record, or with a refused one, whatever its branch. It
  now removes such a tree only while the clone lists it on a
  `pr-update/failed-*` branch, as a run stopped before writing the record
  leaves it; on any other branch, or detached, it is skipped as kept and
  reported, and the clone stays. The last review round found the same for a
  tree with a record. Pruning asked only the git directory the record named,
  and took one that was not there for leave to remove: after the clones folder
  was moved, a tree on a person's branch went with their uncommitted work. Now
  the clone being pruned must list the tree on its record's branch, whatever
  the record names, and the tree's own `.git` file must name that clone. The
  second rule is for a copy of a clone, which lists the tree on the branch it
  was on when copied. It means a kept tree of a moved clone stays, with its
  clone, until `git worktree repair`. A kept tree a person switched, and one
  whose record another repository does not bear out, is a skip (exit 0) in both
  modes: it is theirs, and `prune` would otherwise exit 1 for as long as they
  work in it. A record's owner whose worktrees cannot be listed is a failure
  (exit 1); `update` refuses such a record, as before. The extra round after
  the review cap found that the git directory a record names was asked
  whether it listed the tree, but not whether it was the clone being pruned.
  With a copy of a clone repaired to own the tree, `--discard-kept` removed
  the tree, its record and its branch through the original, whose lock the
  prune did not hold. A tree whose record names another git directory that
  still exists now stays, with its clone, in both modes.
- **Names starting with `.`.** *Superseded by Build note "The ownership contract"; kept as the record of what was built before it.* A hard kill can leave the probe in
  `worktrees/<host>/<owner>/<name>/` or `kept/<host>/<owner>/<name>/`. Every
  walk pr-update makes of its own folders skips names starting with `.`:
  listing kept trees, and the walks of `mirror prune` and `mirror list`.
  Pruning removes a `.pr-update-probe-*` folder once it is an hour old.
- **Per-target errors.** An error from a target's own attempt store or lease
  (a remote that refuses `refs/pr-update/*`) skips that target's PRs with the
  error, and the run goes on. An error saving the record of a PR that already
  ran is reported on that PR (`recordError`), and any error no PR or skip
  shows is listed in the report's `recordErrors`. An error from the project
  root's store ends the run, as before. The stores of targets the trust gate
  refused are not pruned.
- **A host's `Ports`.** Scope says they are unchanged. `Ports.locate` is
  widened in a compatible way: `(repo, target?) => string | FoundCheckout |
  null`, asked with a lower-cased `owner/name` and the target's host. A
  one-argument `locate` that returns a path still compiles and is read
  through `--remote`, as before. `FoundCheckout` carries `others`, the
  repository's other checkouts, for the `unpushed_local` guard. A new
  port, `Ports.targetHome(target)`, says where a checkout keeps its run
  worktrees, kept-tree records, attempts and lease. It was optional, with a
  host's checkout served from its own `.pr-update/`; since Build note "The ownership contract"
  it is required. A host gets managed clones only by supplying
  `SurveyEnv.clones`.
- **The host of a bare `owner/name`.** "The project root's host" is the host
  of its `origin`, the remote its code host is picked from, after an SSH
  config alias is resolved with `ssh -G`. When `ssh -G` cannot resolve it, a
  note says so and the alias is used as written. A root that is not on
  GitHub gives github.com. `--remote` names only the project root's own
  repository and the remote it fetches.
- **Which targets can be cloned.** "GitHub only" means github.com, or the
  project root's host when its code host is GitHub (an Enterprise host with
  `code_host.override: github`). Any other host gets the note `there is no
  managed clone for <host>`, is never asked about, and runs no `gh repo
  clone`. Such a target is still listed through `gh` on its own host, so an
  Enterprise host named from a github.com root can be surveyed in a checkout
  but not cloned.
- **Ports in names and paths.** A host's port is kept for `GH_HOST`, the
  clone's credential key and the report. Every clone, run worktree, kept and
  attempt path, and the trust key, use `hostKey`: the host lower-cased with
  no port, so no path segment holds a `:`. `forgejo.local:3000/x/y` and
  `forgejo.local/x/y` were one target. (Changed during the build: S13,
  below; they are now `x/y` on two hosts, a usage error.) The CI review of the omnibus found that `--repo ghe.local:4000/o/n`
  was then served by a clone or a checkout of `ghe.local:3000`, so its PRs
  were listed from one server and pushed to the other. The owner asked for
  the smallest correct change (2026-11-27): a clone's marker records the host
  it was made for, port included (`ghHost`; a marker without one was made
  for its `repo`'s host, which has no port), and it serves only that host.
  A located checkout is used only when its `origin` is an `http(s)` URL on
  the target's port (the scheme's own counts as none), or an ssh URL for a
  target with no port; an ssh port is the ssh server's and cannot be told
  apart from another web port, so it fails closed. `LocateTarget` gained
  `port` for that. A bare `owner/name` takes the port of the project root's
  `http(s)` `origin` with its host, so a root on a port lists and serves its
  sibling repositories from that port. Paths and trust keys still drop the
  port, so two ports of one host still share them: the second port's target
  is refused, never served from the first's clone. Two `--repo`s of one
  `owner/name` on two ports of a host are a usage error, as on two hosts.
- **What `--repo` accepts.** Its `host/owner/name`, port dropped, must be a
  key trust-repo accepts (`parseTrustRepo`): a host name, owner and name of
  at most 200 characters, and no name ending in `.git` (the message gives the
  form without it). A part Windows cannot use as a folder name is refused
  too. Each of these exits 2.
- **A located checkout's fetch does not prune.** The Cleanup table's row for
  `origin/<branch>` said every unscoped fetch prunes. A checkout other than
  the project root is fetched with the refspec
  `+refs/heads/*:refs/remotes/origin/*`, no tags and no `FETCH_HEAD`. A
  refspec on the command line does not stop git from also applying the
  checkout's own fetch lines to what it fetches, so after review every such
  fetch, scoped or not and a clone's too, passes an empty `--refmap=`;
  without it a forced line into `refs/heads/` overwrote a local branch.
  Against that refspec, `--prune` would delete refs its own fetch lines keep,
  such as `origin/pr/*`, so a located checkout is fetched with `--no-prune`,
  which beats a `fetch.prune` or `remote.origin.prune` in its config. A stale
  `origin/<deleted>` there is harmless: survey reads only the listed PRs'
  head and base. The project root and a managed clone still prune.
- **Several checkouts of one repository.** The record did not say which one
  serves the run. The first by path does, and a note names the others. The
  `unpushed_local` guard reads every one, shallow ones included, each against
  its own `origin/<head>`.
- **A shallow-only checkout.** It counts as no checkout. A note says `<path>
  is shallow, so it is not used`, the first-run question names it, and a
  clone is still allowed.
- **A located checkout must pass the folder rule.** The CI review of the
  omnibus found that a located checkout got no ownership check, while a
  clone gets `checkClone`'s, and that a project root at `/tmp/proj` gave
  `/tmp` as the default root. Its `.git/config` runs as the person on fetch
  and push, before and outside the trust gate, and git's `safe.directory` is
  off under `safe.directory=*` and missing in 2.34.0 and 2.34.1. The owner
  decided (2026-11-27): a candidate whose work tree, git directory or
  `config` file belongs to another user or can be written by others
  (`folderProblem`, the clone directory's rule) is skipped with a note, is
  not among the `others` the guard reads, and its work tree is checked
  before pr-update runs git in it (the locator has read its `origin`
  already). The ecosystem package gives no default root outside home that
  others can write to (D-ZVIA, Build note "Default roots others can write
  to"). Since the rule refuses `g+w` unless the group is the person's
  private group, which is never so on macOS, a checkout made under umask 002
  on macOS is no longer used.
- **`roots: []`.** "With no roots" means no file or no `roots` key, as
  D-ZVIA's table says. `roots: []` scans nothing.
- **File attempts.** "One file per `host/owner/name`, head and base" is one
  store per repository, `attempts/<host>/<owner>/<name>/` in the state home,
  holding one file per head and base branch, as the project root's store
  does. A repository with no store of its own falls back to `Ports.attempts`.
- **Kept names.** *Superseded by Build note "The ownership contract"; kept as the record of what was built before it.* In a repository's own kept folder a tree is named
  `<number>`. Its branch stays `pr-update/failed-<owner>-<name>-<number>`, so
  branches in a shared checkout stay apart. A record stores the owning git
  directory (`gitDir`) only for places outside a checkout, so the project
  root's records are unchanged.
- **What a target's trust gate covers.** The Trust bullet first named only
  commands a target's own files choose (`verify: detect`, `lockfile_install`).
  Built, it covers every setting that starts a command in a target's
  worktree, from any config layer or flag: `lockfile_install`, `resolvers`, a
  `verify` other than `none`, `repair.command` and `repair.agent`. The Trust
  bullet now names them. A target's own files
  decide what each of these runs. With none set, no trust is needed. The gate
  runs before any verify list is asked for and before kept trees are
  settled. A grant by name does not cover a located checkout.
- **A clone is made before the trust gate.** *Superseded by Build note "Trust before the clone"; kept as the record of what was built before it.* Cloning has its own consent and
  runs nothing from the repository. An untrusted target's clone stays, and
  nothing runs or is pushed in it.
- **Trust before the clone.** An untrusted target still cost a full clone, or
  a fetch, that the run then skipped (Known problem 2 in
  `docs/guide/architecture.md`). The owner decided to ask the trust gate
  first: `update` asks it about every target but the project root before
  anything is cloned or fetched, and before the question about cloning. An
  untrusted target is left with no checkout and its PRs are skipped
  `untrusted:`. `update --apply` in a terminal asks the person, and a yes
  records the grant as `pr-update trust` does; `--trust` answers yes for the
  run, `--no-trust` answers no; a rehearsal and a run with no terminal skip
  without asking. Under `checkout: local` a target with no checkout is not
  asked about, since it is never cloned. Since the gate runs before PRs are
  selected, a person may be asked about a repository with no PR to update.
  `UpdateEnv.targetTrust` takes a `TrustTarget`, whose `path` and `source`
  are null for a target not cloned yet, which breaks a host's own gate
  written for a `TargetCheckout`.
- **When the clone is made.** `survey` never clones. `update --apply`
  resolves its targets once, clones those with no checkout after consent, and
  then surveys the resolved targets. For a target that can be cloned it holds
  back locate's not-found note, so the person reads one line.
- **`survey`, rehearsals and the clone lock.** As accepted, they took the
  lock for the fetch and pruned nothing. Built, a survey's unscoped fetch of a
  managed clone prunes, since nothing outside pr-update keeps refs there; a
  fetch scoped by `--pr` or `--branch` asks for named refs and does not. `survey`
  takes the lock without waiting and holds it while it fetches and reads the
  clone. When another run holds it, `survey` reads the clone as it is,
  without a fetch, with a note; if the clone is gone after that read, what
  was read is dropped and the target is reported not measured. A rehearsal
  holds locks as `update --apply` does but never waits, and skips a busy
  clone as `mirror busy`.
- **`checkout: local` and a clone that exists.** The clone is not used:
  `local` means no clone.
- **No terminal.** The error also names `pr-update mirror disable`, the way
  to keep the old skip.
- **A machine file that cannot take an answer.** When it is not valid YAML,
  or its top level is not a map, `update --apply` exits 14 before it asks,
  and `mirror enable` and `mirror disable` exit 14 too, leaving it as it is.
  A bad value in it is noted with the file's path and ignored. A relative
  `PR_UPDATE_MACHINE_CONFIG` is an error, exit 1. Every write is a
  compare-and-swap, made holding the lock file `<machine file>.lock`, by the
  rule `repositories.yaml`'s lock follows (taken over once its holder has
  exited or it is ten minutes old). The read the write is based on is made
  under the lock too. The final review of the omnibus found that without it
  two processes could both pass the check, and the second answer overwrote
  the first. The question itself is asked outside the lock, and the lock is
  never held while a person answers. `mirror enable` and `mirror disable`
  write over a `checkout` already there, since the person just asked for that
  value. The first-run answer never does: when the file under the lock
  already holds a `checkout`, nothing is written. If that is the answer the
  person gave (with the same clone directory), the run goes on with it. If
  not, the run adopts neither: it clones nothing, and each target with no
  checkout is skipped with a note naming what the file holds and
  `pr-update mirror enable [--mirror-dir <dir>]` or
  `pr-update mirror disable`, which change it. The CI review of the
  omnibus asked for this: adopting the other answer could clone for a person
  who had just said no, or into a directory they did not give.
  The first review of the final fixes found the same when the answer is
  written: a write keeps the file's other keys, so a `mirror_dir` an editor
  saved while the question was on screen stayed beside the `checkout: mirror`
  written, and the run cloned there. The file as written is now compared
  with the answer the same way, and a mismatch clones nothing, with the note.
- **`mirror enable --mirror-dir`.** Accepted as `--dir`. It is
  `--mirror-dir`, the flag's name on `survey` and `update`. It checks the
  directory as clone step 1 does, but neither makes nor marks it; the first
  clone does.
- **Clone step 3.** `gh repo clone` takes `<owner>/<name>`, so the host goes
  in `GH_HOST`, with its port. `GH_HOST` is set for every target other than
  the project root, github.com included, so a `GH_HOST` in the person's
  environment cannot move a target. `--no-upstream` is a real flag of gh 2.x.
- **Hooks off in run worktrees and other repositories.** The accepted text said nothing
  about hooks. Built, every git call pr-update makes for a target other than
  the project root runs with hooks off (`noHooksEnv` then, `targetGitEnv` now, which sets
  `core.hooksPath=/dev/null`): in a located checkout or a managed clone, in
  their run worktrees, the git that `gh repo clone` runs, and pruning's calls
  in the git directory that owns a dead run's worktree. A review during the
  build (S6, round 1) found hooks on there blocking: the run worktree checks
  out the PR's own files, so a relative `core.hooksPath` such as `.husky`
  would run hooks the PR's author wrote, whether or not the target is
  trusted. The final review of the omnibus turned them off in the project
  root's run worktrees and kept trees too (`gitOf` in `update.ts`), where
  `worktree add`, the forced checkout of the PR's head and the push ran the
  hooks a PR commits, with no trust gate, as on main before this work. The
  person's own pre-push hook no longer runs on pr-update's pushes either. The
  root's own fetch, survey, PR listing and branch mode's sync, in the
  person's checkout, keep its hooks. The same review found that an inherited
  `GIT_CONFIG_PARAMETERS`, which a git alias or hook started as
  `git -c core.hooksPath=.husky` passes on, beat `noHooksEnv`'s
  `GIT_CONFIG_COUNT` entry, since git reads it later. That function is now
  `targetGitEnv`, built on typed-git's `gitConfigEnv`, which also appends
  `'core.hooksPath'='/dev/null'` to `GIT_CONFIG_PARAMETERS`. The CI review
  of the omnibus asked for the same for a clone's `NO_MAINTENANCE` keys, which
  an inherited `-c gc.auto=…` could turn back on: `targetGitEnv` sets
  `maintenance.auto=false` and `gc.auto=0` the same way, for every git call
  in a target, a target's `git-ref` record and lease included. Since
  `targetGitOptions` also serves the project root's run worktrees and kept
  trees, pr-update's rebases, merges, commits and
  pushes there start no `gc --auto` either; the root's own fetch still can,
  and one rule for every call that carries hooks off keeps a per-call `env`
  from dropping a key. A clone's foreground maintenance still gets git's default
  `gc.auto` through its own `-c`, which git reads after both.
- **Repository variables (`GIT_DIR` and the rest).** A git hook exports
  `GIT_DIR`, and a program it starts inherits it. Every git that program runs
  then acts on the hook's repository, whatever directory it runs in; in a
  linked worktree, that moves the main checkout's branch. So these run with
  `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_INDEX_FILE`,
  `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES` and an inherited
  `GIT_CEILING_DIRECTORIES` unset, through typed-git's
  `withoutRepositoryVars` (`REPOSITORY_VARS`), as the locator's own calls do:
  - every git call for a target other than the project root, including the
    git that `gh repo clone` runs and its `git-ref` record and lease, which
    get the runner through ref-lease's `runner` option;
  - every git call the update makes through the client it updates a checkout
    with, the project root's included, since that client runs in the run's
    worktrees and kept trees;
  - every child started in a worktree pr-update made: verify, resolvers and
    `lockfile_install` (the standalone `runVerb`), a repair command, a
    headless repair agent (agent-call's `unsetEnv`) and an attended one.

  The project root's fetch, survey, PR listing, branch mode's sync and its
  `git-ref` record and lease keep the environment as given: they run where
  the person ran pr-update. So the two
  must find the same repository. When one of these variables is set, `survey`
  and `update` first find the checkout twice, with the variables and without
  them, and compare the common directory and the top level. If only one finds
  a checkout, or they find different ones, the run stops with exit 2 before it
  lists or fetches: "pr-update runs in a git checkout; GIT_DIR and
  GIT_WORK_TREE are set and point elsewhere — unset them". A bare repository
  with `GIT_WORK_TREE` (a dotfiles setup) and a `GIT_DIR` naming another
  repository are refused. A git hook's own `GIT_DIR` passes, since a hook runs
  at the top of the work tree. So does a run from a subdirectory with no
  variables, or with both `GIT_DIR` and `GIT_WORK_TREE` naming the checkout.
  `GIT_DIR` alone from a subdirectory is refused: git then takes that
  subdirectory as the top of the work tree. When neither finds a checkout, as
  for a `--repo` run outside one or with git not installed, the run goes ahead
  and the later checks report what is missing. `GIT_CEILING_DIRECTORIES` is
  among these variables, though it chooses no repository: an inherited one can
  stop git finding the directory's own, so it is cleared with the rest
  (typed-git's `REPOSITORY_VARS` gives the reasons). A library host's own
  `runVerb` and repair are its own to run.
- **How a target's PRs are listed.** Every target other than the project
  root is listed by name. Through `gh` that is `--repo owner/name` with
  `GH_HOST` set to the target's host, port kept, github.com included, so a
  `GH_HOST` in the person's environment cannot move it. The code host is chosen from the target's host, not from the remotes of
  the checkout that serves it: a target on the project root's host is listed
  through the project root's code host, and one on any other host through
  GitHub over `gh`. So a Forgejo target on another host is not supported.
  `--remote` names the project root's repository and the remote it fetches;
  the project root's `origin` picks the code host.
- **The folder rule.** Clone step 1 grew the ownership and mode rule now in
  it: a folder anyone can write to is refused, sticky bit or not, and a
  group-writable one unless the group is a user private group of the
  person's (never on macOS). pr-update makes its own folders with mode
  `0o755`, so it never refuses one it made. The same rule guards the
  `<host>` and `<owner>` folders, an existing clone, and every folder pruning
  removes from. For a clone, that is its own folder and its `config` too
  (added after review): a clone others could write to passed before. `gh`
  lays a clone down under the umask, so `makeClone` takes write for group and
  others off the whole tree before the rename. The `<host>` and `<owner>`
  folders are made one level at a time, each only once the folders above it
  pass the rule, before the clone's lock is taken; a folder that fails it, or
  that cannot be made or hold the lock, skips the target with why, where
  before a symbolic link had a folder made at its far end and an unwritable
  one ended the run with `EACCES`. A kept tree is removed, by `mirror
  prune --discard-kept` or by `update`, only when the folders from
  `worktrees/` down to it pass the rule; before review only run worktrees,
  leftovers and `.tmp-*` folders were checked. `Ports.targetHome` gained
  `keptRoot` for it, renamed `worktreesRoot` when kept trees stopped moving
  (Build note "The ownership contract").
  The root is compared by its real path, since git names a worktree by its
  real path: before the first review of these fixes, a state directory
  reached through a symbolic link skipped every folder between it and a kept
  tree. A path that is not under the root at all is refused.
  After the first review of these fixes, the clone is made in a staging
  folder `mkdtemp` makes (`0700`) beside its place,
  `.tmp-<name>.git-<pid>-<random>`, so no one else can reach it before it is
  hardened and renamed into place; pruning's leftover rule takes the new
  name. Its config gets `maintenance.auto=false` and `gc.auto=0` before its
  first fetch, which gets both with `-c` too: a detached `git maintenance`
  that fetch started had taken and dropped `objects/maintenance.lock` while
  the hardening walk ran, and could write in the clone after it. They stay
  in the clone's config, so no git command there starts maintenance in the
  background, where it would write without the clone's lock. pr-update's own
  calls also get them after any inherited `-c` (Build note "Hooks off in run
  worktrees and other repositories"). After the
  second review, so a clone used every day is still repacked, pr-update runs
  `git maintenance run --auto` in the foreground after each fetch of a
  clone, while it still holds the clone's lock, giving `gc.auto` git's
  default back for that call and turning off both `autoDetach` settings. The CLI's
  `main` takes group and others write out of the process's umask, so
  pr-update and every command it runs never create a file others can write
  to: fetches after the clone, run and kept worktrees, `FETCH_HEAD`. A host
  that calls `runUpdate` directly does not get this and sets its own umask.
  On Windows no ownership or mode check is made, since NTFS
  ACLs are not read: only the symbolic-link and marker checks apply.
- **The credential helper.** As accepted, a clone's config got
  `!gh auth git-credential`, which git runs through the shell, finding `gh`
  on `PATH`. The final review of the omnibus found that a relative `PATH`
  entry such as `.` then runs a `gh` the PR commits, since a push runs the
  helper in the run worktree. The helper now names `gh` by its absolute
  path, found on the absolute `PATH` entries only, as command-seam's
  `absolutePathOnly` finds a binary, and shell-quoted (`credentialHelper` in
  `mirror.ts`). Without such a `gh`, no helper is set and a note says so.
  Clones made before this change keep the old helper: none was released.
  The first review of the final fixes found the same hole wider: git looks
  up `ssh` for a push over ssh, the person's global `!gh auth git-credential`
  and `gpg` on `PATH` from the run worktree too, and a clone gets an ssh
  origin whenever gh's `git_protocol` is `ssh`. So `targetGitEnv` also gives
  every git call in a target, and in any run worktree or kept tree, a `PATH`
  holding only the absolute entries of the person's (command-seam's
  `absolutePathEntries`), `/usr/bin:/bin` on Linux and macOS when none is
  left. The helper keeps its absolute path for the person's own git commands
  in a kept tree, which get their own `PATH`.
- **Clone locks.** As accepted, `update --apply` held a clone's lock from its
  clone or fetch through `worktree add`, and again for `worktree remove`.
  Built, an `update` takes every lock it needs before its survey, in sorted
  path order; lets go of a clone with no PR to update once its PRs are
  picked; takes a lock back to remove a worktree or discard a kept one, and
  then waits only when it holds no other lock. A worktree whose lock it
  cannot get back is left, with a note. The final review of the omnibus
  found that keeping a failed PR's worktree (`--keep-failed`) and adding the
  run worktree back ran without the lock, so a `mirror prune --all-clones
  --discard-kept` between the two saw no run worktree and removed the kept
  tree and the clone. The run now takes the lock back for both, by the same
  rule (`ManagedClones.keeping`), and when it cannot, keeps nothing, says so
  in `keepError`, and goes on in the worktree as it is. Rehearsals hold locks
  too, without waiting. The wait polls with `Atomics.wait`, which blocks the process: fine
  for the CLI, not for a host with its own event loop.
- **Telling a dead run.** Pruning reads the run folder's `<pid>.<time>`: the
  run is dead when no process has the pid, or the process with it started
  more than 10 minutes after the time. `sameProcess`'s default 2 seconds
  was too tight for a clock step, so the check passes it a 10-minute
  `toleranceMs`. A start time that cannot be read counts as alive.
  Pids belong to one machine, so the cache and state directories must not be
  shared between machines. The next run in the same git directory, which also removes a killed run's
  worktree (`releaseStaleScratch`), first judged by the pid alone, so a reused
  pid kept a dead run's worktree there until the pid was free or pruning
  removed it. It now judges by pruning's rule (`isRunning` over `runAlive`):
  only a folder named `<pid>.<time>` is a run's, removed when no process has
  the pid or the process with it started more than 10 minutes after the time;
  a folder of any other name stays. It never removes a live run's.
- **Removing a dead run's worktree.** As accepted, pruning removed the
  directory and then ran `git worktree prune` in the owner. Built, it checks
  that the owner's record names the directory back, runs `git worktree
  remove --force` there (under the clone's lock in a clone) and deletes the
  scratch branch. When that fails it deletes only the folder and that one
  record. It never runs a bare `git worktree prune`, which would drop the
  person's own worktrees whose folders are missing.
- **One check before a removal.** Three review rounds each found another place
  where pruning took something it could not read for something that was not
  there, and removed it. So every removal (a dead run's worktree, a probe or
  `.tmp-*` leftover, a kept tree, a clone and the leftover at the name it is
  renamed to) now passes the same check, before a dry run and a real run part:
  - the folder rule, from the root down;
  - what is to be removed, and every folder on the way to it, can be read, and
    what a removal has to empty can be written to; the message names
    `chmod -R u+rwX <path>`. A link is never removed through;
  - `git worktree list` in the owner (the clone, or a dead run worktree's
    checkout) allows it. An owner that cannot be listed keeps its worktrees.
    The clone's list must be the clone's own. *Superseded by Build note "The
    ownership contract": pr-update no longer reads a clone's `worktrees/<id>/`
    records itself; what `git worktree list` shows is what counts, and review
    round 2 confirmed that the check is not brought back.* Its records
    (`worktrees/<id>/`) had to be readable, since git leaves out one it cannot
    read, with no error: a clone with an unreadable record looked unused and
    was removed. After the review cap, an extra round found that git also
    leaves out a record whose `gitdir` file is missing or empty, so every
    record had to be in the list. A kept tree still on disk whose record names
    the clone keeps the clone too when the list does not show it (its record
    folder in the clone is gone, as `git worktree prune` leaves it when it ran
    while `kept/` was not mounted);
  - *Superseded by Build note "The ownership contract": pr-update no longer reads worktree
    locks; git's refusal to remove a locked worktree is a failure, and the
    clone stays.* A worktree that list showed as locked stayed, a dead run's
    or a kept one, and so did its clone. The lock git takes while `git worktree add` runs,
    `initializing`, does not count: a killed add leaves it. git writes that
    word in the language the add ran in, and pr-update's own adds do not fix
    the language, so a translated one counts as a person's lock and keeps the
    tree until `git worktree unlock`. The final check found that a dead run's
    worktree whose folder was missing (an unmounted drive, the case
    `git worktree lock` is for) skipped the lock: its owner is found through
    its folder, so the lock was never read, and the tree, its scratch branch
    and the clone were removed. The clone's own list is now read for the lock
    first. `ownedUnder`'s fallback after a failed `git worktree remove` leaves
    a locked worktree's folder and record, and so does it when the record's
    `gitdir` or `locked` file cannot be read (it took an unreadable lock for
    none), saying why; a prune then keeps the tree and its clone and reports
    it. `update`'s removal of a killed run's scratch worktree skips a locked
    one;
  - the clone's lock can be taken. A dry run takes none: it reads the lock as
    a claim reads it (file-lock's `readHeldLock`, the claim's own parser), so
    it says busy exactly where a claim would, and whether it could be
    written.

  Only `ENOENT` and `ENOTDIR` mean gone. Anything else stays and is reported
  under `failed`, on its own, and its siblings are still pruned. No removal is
  decided from what an earlier walk reported: a clone's listed run worktree is
  dropped with the clone only when its folder is really missing, and one that
  is there keeps the clone. Two inputs to a clone's age follow the rule too. A
  last-used stamp that cannot be read fails the clone (its marker's time, which
  stood in for it, is when the clone was made), and a machine file that cannot
  be read means no clone is removed for its age, since `mirror_max_age_days` in
  it may be `0`. So does one that is read but not valid (a YAML error, no
  mapping, or a value the schema refuses); before the extra round it gave the
  default, 30. A key the schema does not know, or a newer version read as it
  is, still gives the age as read.
- **Leftovers.** A `.tmp-<name>.git-<pid>[-<random>]` folder (a clone's
  staging folder, or a clone a prune could not finish removing) is removed
  once it is an hour old (a `.pr-update-probe-*` folder was too, until kept
  trees stopped moving and the probe went), so a clone in progress is never
  taken. A clone is renamed to a `.tmp-*` name before it is deleted, so a
  removal that stops part-way leaves a leftover, not a broken clone. Empty
  `<host>` and `<owner>` folders stay: removing them raced with another
  run's `mkdir`.
- **`mirror prune`'s flags.** `--all-clones`, not `--all`, which cli-tool
  keeps for `--help --all`. `--older-than` with `--all-clones` is a usage
  error. `--dry-run` takes no lock. `--discard-kept` reaches only the kept
  trees of a clone being removed, and removes a kept tree with no record
  there too. It exits 1 when something could not be removed or read; what it
  skipped (busy, kept, in use, not its own, in a folder that fails the folder
  rule) is not a failure. "Or read" adds to that line, and takes nothing from
  what was a skip but a kept tree whose record's owner could not be listed. A clone a live run has
  a worktree in is in use, and stays even with `--all-clones`. A clone with
  no last-used stamp is aged by the mtime of its marker, which was written
  when the clone was made.
- **Pruning at the end of a run.** It runs after the run has let go of its
  locks, when an `update --apply` served a target from a clone or made a run
  worktree for a located checkout under the cache, and not after a signal.
  After review it reads that from the report's `madeTargetWorktree`, not from
  the results, so a run whose every lease was refused still prunes. Its notes name
  what it removed, the space freed, failures, and what it left for a folder
  someone else could write to or a clone it may not change; a busy, kept or
  in-use clone is not noted, since that is the cache working as meant. It is
  not in the JSON output.
- **Not tested.** Built by construction, with no test that shows it: the
  results of `osdlcDirs` and `prUpdatePaths` on win32 (tiered-dirs tests its
  Xdg convention's Windows paths, `%APPDATA%` and `%LOCALAPPDATA%`, but not
  these two over it); that devlink's `PR_UPDATE_*` variables move none of the
  files above; and that `PR_UPDATE_CONFIG` moves only the project file. The
  machine file reads only `PR_UPDATE_MACHINE_CONFIG` and the `OSDLC_*`
  variables. Also without a test: that only the CLI reads the machine file
  and asks (a library host gets clones only through `SurveyEnv.clones`), and
  that removing a clone leaves its attempt records (pruning never walks
  `attempts/`). In a located checkout, unreachable objects are left to
  the `gc --auto` of the person's own git commands, with no code here; a managed clone gets the
  foreground `git maintenance run --auto` after each fetch instead (Build note
  "The folder rule").
- **Rerere in clones only.** *Changed by Build note "The ownership contract": the
  cache now lives for one run, so the killed-run list below is gone.* S12 turned git's rerere on for every target of
  `update --apply`, which read and wrote the `rr-cache/` of the person's own
  checkout for the project root and a located checkout. The CI review of the
  omnibus found that a resolution the person had recorded there, on any
  branch, was then replayed into a PR and pushed with no resolver, repair or
  report. The owner decided (2026-11-27) that rerere is used only in a managed
  clone, where pr-update owns `rr-cache/`; everywhere else every merge, rebase,
  abort and commit pr-update runs passes `rerere.enabled=false`, so the
  person's own resolutions and config are never used and no `rr-cache/` is
  made. In a clone:
  - `rerere.autoUpdate=false`, so a replayed path stays conflicted in the
    index; a path counts as replayed only where git says so (its
    `Resolved '<path>' using previous resolution.` line) and the file has no
    conflict markers. *Changed by the final review (S15): git prints that
    path unquoted, so a PR's file whose name holds a newline could forge the
    line for another conflicted file. No line is believed when any path
    conflicted at this stop, or at an earlier stop of the same rebase, holds
    a newline or a carriage return. A named path must also have regular
    files on both sides and hold something other than our side's blob, and
    its markers are looked for at every length its `conflict-marker-size`
    can give on old or new git: a whole number in range gives only its own
    length, and any other value 7 as well.* Working it out by subtraction
    from `git rerere remaining` was wrong: a binary or `-merge` conflict is never tracked by
    rerere, so it is missing from that list too and was taken for a replay. A
    replayed path a resolver claims is rebuilt by it; any other is reported in
    the outcome's `replayed`, the text report and the merge commit's message.
  - A PR that is not pushed drops its variant's postimage, preimage and,
    when empty, its `<id>` folder, so a `merge --abort` leaves no
    preimage-only folder.
  - A killed run: before anything can record a resolution (a rebuild, a
    repair, `--continue`, the commit), the run writes the variants it has
    tracked and not accepted to `pr-update-rerere/<pid>.<time>-<random>.json`
    in the clone's git directory, and takes them off when the PR is pushed or
    dropped. The next `update` served from the clone, under its lock and
    before it integrates anything, removes the variants each dead run listed
    (by pid alone, as `releaseStaleScratch` then judged a run) and the list. A
    concurrent run already past that step can still replay a dead run's
    unaccepted resolution until then. (Build note: the list was first
    named after the run's worktree, which `updateAll`'s caller may put at any
    path, so a list under a path not shaped `<pid>.<time>` was never swept.
    It is named by the process's own pid and a run id instead.)
  What is replayed in a clone is a resolution pr-update recorded there and
  pushed with an earlier PR; `verify` is its only check.
- **A person's work in a clone or a kept tree.** *Superseded by Build note "The ownership contract"; kept as the record of what was built before it.* The CI review of the
  omnibus found four ways a person's work could go. The owner decided
  (2026-11-27):
  - A prune removed a clone without asking whether it held work found
    nowhere else. A clone's fetches make only remote-tracking branches, so a
    clone now stays, in a dry run too, while it holds a local branch with
    commits no remote-tracking branch has (`git rev-list <branch> --not
    --remotes`), a stash or a notes ref. The branches the prune deletes
    itself do not count: the kept trees' (all of them go under
    `--discard-kept`), dead runs' scratch branches, and any other
    `pr-update/scratch-*` branch. A `pr-update/failed-*` branch no worktree
    is on does count. In a clone, a stash also counts as a change to a kept
    tree (`keptIsTouched`), so `update` does not discard it as stale; in a
    person's checkout the stash is theirs and does not count. `update` never
    removes a clone, so the clone check is prune's alone.
  - A kept tree whose folder was missing was removed with its clone under
    `--discard-kept`. It now stays, locked or not, like a locked one, until
    the person mounts it or runs `git worktree prune` in the clone.
  - A kept tree a person locked lost its folder: `git worktree remove
    --force` refuses a locked tree, and the folder was deleted after it
    anyway. `keptTreeCheck` now reads the lock (`locked`), and every caller
    treats such a tree as the person's, as it does a moved one; the removal
    itself deletes the folder after a failed remove only once the list shows
    the tree is not locked.
  - A keep made its branch with `git checkout -B`, which repointed a
    `pr-update/failed-*` branch that was already there. It now uses `-b`. A
    branch that is already there is deleted first only while it points at the
    old kept tree's `builtOid` and no worktree has it checked out; otherwise
    the keep fails with a note. A keep that is undone deletes the branch only
    if it made it. `--discard-kept` still deletes a kept tree's branch with
    the tree, commits and all, as it always said.
- **The ownership contract.** The owner decided (2026-11-27), after the CI
  review of the omnibus: everything pr-update makes is its own to delete
  whenever no live run is using it. It reads no locks of its own: when git
  refuses (a worktree locked with `git worktree lock`, say), that is a
  failure, reported, and the clone stays. What stays as it was: paths are
  confined by their real path; a kept record is checked (S11's forged-record
  protection); the folder rule and `checkClone`; the clone lock and the
  live-run check; a thing that cannot be read stays where that guards
  confinement; and in the project root and a located checkout only
  pr-update's own worktrees and `pr-update/*` branches are ever deleted. The
  Decision blocks this changed end with "(changed during the build: Build
  note "The ownership contract")". What changed, with the wording it
  replaced:
  - One layout. Accepted: "The project root keeps today's
    `<projectRoot>/.pr-update/` for its run worktrees, kept worktrees and
    attempt records, and today's `<owner>-<name>-<number>` kept name", with a
    table row for each of "Run worktrees of non-root targets", "Kept worktrees
    of non-root targets" (in state) and "File attempts of non-root targets".
    Built: every target, the project root included, has its run worktrees in
    the cache and its kept records and attempts in the state directory, under
    `<host>/<owner>/<name>`. A project root whose remote names no host goes
    under `github.com`. An old `.pr-update/` is left alone and noted once. A
    breaking change: attempts and kept trees from before are not read.
  - Kept trees stay where they ran. Accepted: a keep moved the run worktree
    to `kept/`, with a fallback to `git worktree add` across filesystems. Built:
    the run worktree switches to `pr-update/failed-<owner>-<name>-<number>`
    and stays in `worktrees/`; its record in `kept/<…>/<number>.json` is what
    makes it a kept tree. So a keep works across filesystems and with
    submodules, and the probe, the move-back and the `.`-name rules went. A
    record whose path git lists on a `pr-update/scratch-*` branch is refused
    (`forged`), and prune treats that tree as a run's; a run worktree on a
    failed branch with no record is a dead run's and goes with that branch.
  - A kept tree is evidence, not work. Accepted, after S13's first fixes: a
    tree someone had changed, locked, or that git could not read was left
    until `--discard-kept`, and a clone that held a person's branch, stash or
    notes stayed (Build notes "Kept trees", "A person's work in a clone or a
    kept tree"). Built: `--retry-failed`, a moved PR and `--discard-kept`
    remove a kept tree whatever is in it, and `mirror prune --discard-kept`
    removes a clone with its kept trees. `pr-update kept push <pr> --to <remote-or-path>` copies a kept
    tree's HEAD out as a branch, `kept/<owner>-<name>-<number>` by default and
    never one under `pr-update/` (a later keep of the same PR in the checkout
    pushed to would take that over, and its discard delete it; review round
    2), refusing a branch that is there unless
    `--force`, which pins the lease to the commit it read. Its commit is read
    from the owner's worktree list, never from git in the tree, and hooks are
    off in the repository pushed from; a local repository pushed to runs its
    own receive hooks, as a server does. The owner is checked before git runs
    in it, as a run checks a managed clone (`checkClone`) or a located
    checkout's git directory (`gitDirProblem`), since whoever can write its
    `config` chooses what git runs there (review round 2). After the release,
    an owner that holds the clone marker must also be a clone of the clone
    directory, and an owner spelled through `..` is refused
    (`treeOwnerProblem`), so a marker copied into a checkout does not pass.
    `update` checks a kept tree's owner the same way before git runs there,
    except for the run's own clones, and without the located-checkout rule
    for the checkout serving the run or the project root. Prune checks a kept tree's owner before
    it lists its worktrees, and a dead run worktree's owner, without the
    located-checkout rule, before it removes the worktree through it.
  - Locks. Accepted: prune honoured `git worktree lock` and kept a locked
    tree and its clone, except git's own `initializing`. Built: no lock is
    read; git's refusal is a failure (exit 1). After review round 2, one lock
    is read again: a dead run's worktree whose `locked` file says exactly
    `initializing` (a killed `git worktree add`) is unlocked and removed
    (`removeWorktree`); any other lock is still refused and reported.
  - rerere for one run. Accepted (S12, then "Rerere in clones only"): rerere
    in a clone with a list of a killed run's unaccepted resolutions, swept by
    the next run. Built: one run at a time holds a clone's cache, through the
    clone's rerere lock (`pr-update-rerere.lock`, taken without waiting; a
    killed holder's is taken over). The holder empties `rr-cache/` when it
    takes the lock, whenever a PR ends without a push, and when it lets go; a
    run without the lock, or whose cache cannot be emptied, uses no rerere.
    So a replayed resolution was made in this run, by a pushed PR or the PR
    in flight. (Review round 2 replaced a first rule, rerere off while
    another live run had a worktree on a scratch branch in the clone: a run
    whose worktree was detached was not seen, and a run that started while
    another held resolutions could replay them once that one died.) The list, the variant tracking and their sweep went.
    Everywhere else pr-update's git passes `rerere.enabled=false`, as before.
  - A record leads no removal by itself (review round 2). A tree removed as a
    plain folder because a record names it (one its clone does not list,
    under `mirror prune --discard-kept`, or one whose record's git directory
    is gone) is refused when it is a live run's worktree, by its name, or
    when its `.git` names another git directory; one whose `.git` cannot be
    read stays (`rawRemovalProblem` in `run-trees.ts`). Prune counts a live
    run's worktree as in use whatever a record says, and `keptTreeCheck`
    refuses a record naming a live run's worktree that is not on the
    record's branch. A run notes the worktrees it works in, so a host that
    runs `update` more than once in one process does not read its own
    earlier kept trees as a live run's.
- **Trust granted before this build.** trust-repo first copied the old
  markers into the new store, and every way of telling whether the copy had
  run brought back a revoked grant in some case. The owner dropped the copy
  (2026-11-23): the store under `osdlc/pr-update/` starts empty, so earlier
  grants stop counting and the person runs `pr-update trust` again, once per
  machine. It fails closed. The README says so where an upgrading user looks
  first.
- **Size.** Against main, at the end of the omnibus (S13, the CI review's
  fixes, the ownership contract and review rounds 2 and 3, included),
  pr-update's `src/` has 7,241 lines added and 576 removed, against the
  estimate of 700, and its `tests/` 10,825 added and 121 removed (`git diff --shortstat
  origin/main...HEAD`, merge base `93271347`, whose pr-update is that of
  `88112cb4`). After review round 2 it was 7,202 and 542, and 10,732 and
  120; before review round 2, 6,778 and 541, and 10,152 and
  119; before the ownership contract, 7,031 and 485, and 10,085 and 93; at
  the end of S12, 6,407 and 455, and 9,585 and 91.
- **Nested groups.** `--repo` takes exactly `owner/name` or
  `host/owner/name`, so a GitLab repository in a nested group can be found
  by the locator but not named as a target. The clone is GitHub only.

## What would reopen it

A host where `gh repo clone` cannot authenticate, or where the clone-local
helper does not authenticate later fetches and pushes; evidence that
`git worktree add` from a bare clone misbehaves with this tool's submodule
handling; or an owner need for a literal `--mirror` push of all refs. For
the amendment: a person or host for whom a second copy of each repository
costs too much disk, or who needs `--repo` targets on a host other than
GitHub before clones support one.
