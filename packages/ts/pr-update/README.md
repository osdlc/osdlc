# @osdlc/pr-update

Survey how far every open pull request has drifted from its base, and bring the
ones that are behind up to date. It can rebase or merge, one PR or a whole
stack, and it predicts conflicts before anything is checked out.

```ts
import { prUpdateConfigSchema, runSurvey, standalonePorts } from "@osdlc/pr-update";
import { spawnRunner } from "@osdlc/command-seam";

const report = runSurvey(
  { repo: [], pr: [], noFetch: false, noDrafts: false, limit: 100, remote: "origin" },
  {
    projectRoot: process.cwd(),
    dryRun: false,
    git: spawnRunner("git"),
    gh: spawnRunner("gh"),
    cfg: prUpdateConfigSchema.parse({}),
    ports: standalonePorts(),
  },
);
```

Or from a shell (`npx @osdlc/pr-update …`, or after installing the package):

```sh
pr-update survey --output json
pr-update update --apply --strategy rebase     # every open PR, parent first
pr-update update --branch --apply              # the PR of the branch you are on
pr-update update --pr 12 --apply --report out.json
```

## Install

```sh
npm install @osdlc/pr-update
```

ESM only. Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`, which is the range of its
dependency `@osdlc/typed-git`. `pnpm add @osdlc/pr-update` and
`yarn add @osdlc/pr-update` work too.

## Requirements

- `git` on `PATH`, always.
- For a GitHub repository, the GitHub CLI (`gh`) on `PATH` and signed in:
  `gh auth login`.
- For a Forgejo repository, `curl` on `PATH` and a token in the
  `FORGEJO_TOKEN` environment variable.

`survey` and `update` check this before they list anything. A missing tool, an
unreadable git remote or a PR listing the host refused is an error with its own
exit code (see Exit codes), never "no open PRs". The message is the one every
tool built on `@osdlc/cli-tool` prints for that failure, for example
`pr-update: gh is not signed in to GitHub. Run \`gh auth login\`.`

## Upgrading from 0.17 or earlier

- **Run `pr-update trust` again.** The trust store has moved to
  `~/.local/state/osdlc/pr-update/trusted/` on Linux and macOS. Trust
  recorded by an earlier release, under `$XDG_STATE_HOME/pr-update/trusted/`,
  was not copied and no longer counts. In a repository you had trusted
  whose `pr-update.yaml` sets one of the gated keys (`lockfile_install`,
  `resolvers[].run`, `repair.command`, `repair.agent`, `test_command`, a
  `repair.mode` other than `headless`, or `verify: detect`), unless
  `pr-update.local.yaml` overrides it, `update` exits `21` until you run
  `pr-update trust` there again, once per machine. An older release keeps reading the
  old place.
- **An unattended `update --apply` whose GitHub `--repo` target has no
  checkout now exits `2`**, where it used to skip that target. A target on
  another code host is still skipped. `pr-update mirror disable` keeps
  the skip; `pr-update mirror enable` lets the run clone it (see
  [Where a target is served from](#where-a-target-is-served-from)).
- **The project root's `.pr-update/` folder is no longer used.** Its run
  worktrees, kept worktrees and file attempt records now live where every
  `--repo` target's do: run and kept worktrees in `worktrees/<host>/<owner>/<name>/`
  in pr-update's cache directory, records in `kept/` and `attempts/` in its state
  directory (see [A checkout found on this machine](#a-checkout-found-on-this-machine)).
  Nothing is moved: a PR the old record held back is tried once more, and an old
  kept tree is not seen. `update` prints a note while the folder is there; delete it
  (and run `git worktree prune` if it held worktrees) once you no longer need it.
- **A kept worktree stays where it ran**, in the cache directory, so a tool that
  empties caches removes it. Copy one out with `pr-update kept push` (see
  [Keeping a failed PR's worktree](#keeping-a-failed-prs-worktree)).
- **git's rerere no longer touches your checkout.** Every git command pr-update
  runs there passes `rerere.enabled=false`, so your `rr-cache/` is neither read
  nor written; rerere is used only in a managed clone, within one run (see
  [Replaying a resolution](#replaying-a-resolution-rerere)).
- **`--repo` is checked more strictly.** A form that is not `owner/name` or
  `host/owner/name` (a URL, say), a name ending in `.git`, a host that is not
  a host name, or a part Windows cannot use as a folder name, exits `2`.

## The command line

`survey`, `update`, `config`, `mirror`, `kept` and `trust` are one `@osdlc/cli-tool`
command tree, so every command answers the same way:

- `--json` (or `--output json`) prints one JSON document on stdout: the
  command's output with `schemaVersion` and `kind` in front (`"kind":
  "survey"`, `"kind": "update"`). Without it the output is text.
- `pr-update --help` and `pr-update` alone list the commands;
  `pr-update <command> --help` shows a command's flags, and `--help --all` (or
  `pr-update help <command> --full`) adds the long description, the hidden
  flags, the exit codes and examples. `pr-update help --json` is the same as
  data.
- `pr-update schema` prints each command's input and output JSON Schema.
- An error is one `pr-update: <message>` line on stderr, with the command's
  usage line for a usage error. Under `--json` the error document
  (`"kind": "error"`, with `code`, `message` and `exit`) is printed on stdout
  too.

A bare `--branch` means the branch checked out in the current directory.

## Why this exists as its own package

A stack of PRs drifts all the time. Every merge to `main` puts the next PR one
commit further behind. A PR three deep in a stack can look clean while its base
is itself out of date. Checking this by eye stops working past a handful of
PRs. A survey costs one GitHub API call and one `git merge-tree` per PR, which
is cheap enough to run on every open PR.

The package runs on its own against any repository, with your own trust rules
and your own code host client. The `CodeHost` port leaves the code host client
to the caller.

It has two layers. The engine (`runSurvey`, `runUpdate`, the resolver steps,
the guards and the `Ports`) names no host, no host config file and no
project's commands. The `pr-update` binary is one host of the engine. Any other
host can embed the engine as a library and supply its own ports.

## One PR, or all of them

With no scope, `update` works on every open PR in the repository, parent
first. `--pr` (repeatable) names PRs: `--pr N` is PR `N` in every repository
of the run, and `--pr owner/name#N` is PR `N` of that one repository, which
must be in the run: named by `--repo`, or, with no `--repo`, the checkout's
own repository.
`--branch [name]` names the PR whose head is that branch. A bare `--branch`
means the branch checked out in the current directory. A branch with no open
PR, or a `--pr owner/name#N` for a repository outside the run, is a usage
error (exit `2`).

Every report names a PR `owner/name#N`, the form GitHub links and `--pr`
accepts, whether the run covers one repository or several. A PR number alone
is ambiguous once a run spans several repositories. In JSON, each PR carries
`repo` (`owner/name`) and `number`, and each repository entry `repo`.

A scoped run measures only what it needs. It lists PRs from the code host
once, then fetches and runs `merge-tree` on just the named PRs and their stack
parents. A host that updates one PR at a time does not pay for a survey of
fifty. A PR whose parent is behind is still reported `blocked`.

In branch mode, after a successful push, the checkout you ran it from is moved
to the pushed head when that loses nothing. That means the checkout is on that
branch, has no uncommitted change, and is exactly at the head the run started
from. A rebase is not a fast-forward, so the checkout is reset to the new head.
It was clean and at the old remote head, so every commit it held is on the
pushed branch. Otherwise the checkout is left alone, and the result's
`localCheckout` says why:
`{ updated: false, detail: "the working tree has uncommitted changes" }`.

`--branch` names a branch of the project root, so a `--repo` target served
from another checkout is not updated in branch mode. Its PRs are listed under
`skipped` with the reason `--branch names a branch of the project root; not
updated in <path>`.

## Other repositories: `--repo`

`--repo owner/name` (repeatable) puts another repository in the run, and
`--repo host/owner/name` names its host too. A bare `owner/name` means the
host of the project root's `origin` when that is GitHub (github.com, or any
host with `code_host.override: github`), and github.com otherwise. Each target is
lower-cased once, so `Acme/API` and `acme/api` are one target, and a
`--pr owner/name#N` matches it in any letter case. A `--repo` that names the
repository of the project root's `--remote`, in any case, is the project root.
Hosts are compared without a port, but a checkout or clone serves a target
only on the port the target names (below). An SSH config alias in a remote
(`git@github-work:o/r.git`) counts as the host `ssh -G` resolves it to; when
ssh cannot resolve it, a note says so and the alias is used as written. Reports and
`--pr` name a repository by `owner/name` alone, so one `owner/name` on two
hosts in one run is a usage error (exit `2`), and so is one on two ports of a
host.

A target's PRs are listed on its own host. A target on the host of the
project root's `origin`, the remote the project root's code host is picked
from, is listed through that code host; one on any other host
through GitHub over `gh`, with `GH_HOST` set to that host (github.com
included, so a `GH_HOST` in your environment does not move it). A Forgejo
repository on a host other than the project root's is not supported.

### Several repositories at once: `--jobs`

`--jobs <n>` updates up to `n` repositories of the run at once, and `pr_update.jobs` sets the
default, which is `1`:

```sh
pr-update update --repo acme/api --repo acme/web --repo acme/ops --jobs 3 --apply
```

A slow verify in one repository does not hold up the next. One repository's PRs still go one after
another, parent first, in one worktree, and so do repositories served from one checkout. The report lists the repositories
in the same order whatever finishes first.

- `--confirm-push` and an interactive repair (`repair.mode: interactive`) need the terminal, so a
  run with either updates one repository at a time, and a note says so.
- A repair in `terminal` mode pauses the other repositories until its session ends.
- The survey before the updates, its fetches included, still reads one repository at a time.
- An error that ends the run starts no further PR; the repositories under way finish the PR they
  are on and clean up first.

### Where a target is served from

Drift is measured, and an update made, in a git repository on this machine.
For each target the run uses the first of these it finds:

1. **The project root**, for its own repository.
2. **A checkout already on this machine**, matched by its `origin`, under the
   roots listed in `repositories.yaml`, the file every osdlc tool shares
   (`~/.config/osdlc/repositories.yaml` on Linux and macOS). With no such
   file, or one with no `roots` key, the run looks beside the project root:
   in the directory that holds it, or the one above when that directory is
   named after the project root's owner (an `<owner>/<name>` layout).
   `roots: []` searches nothing.
3. **A managed bare clone** pr-update keeps for the target. Only a GitHub
   repository gets one, and only with your consent.

```yaml
# ~/.config/osdlc/repositories.yaml
roots:
  - ~/dev/repos
```

Step 3 is set by `checkout` in pr-update's machine file
([The machine file](#the-machine-file)). Both values use steps 1 and 2 first.

| `checkout` | A GitHub target with no checkout |
|---|---|
| `mirror` | is served from a managed clone, which the first `update --apply` that needs it makes |
| `local` | is skipped, and a clone that exists is not used |
| not set | is served from a clone that exists. With none, `update --apply` asks once and saves the answer, or with no terminal exits `2`; `survey` and a rehearsal report the target not measured |

Consent to clone is the first of these that is set: `--mirror-dir <dir>` on
the run, `PR_UPDATE_MIRROR_DIR=<dir>` in the environment, then `checkout:
mirror` in the machine file. The flag and the variable are consent for that
run even over `checkout: local`. `OSDLC_ROOT` and the home variables are not.
`pr-update mirror enable` and `pr-update mirror disable` write `checkout`
ahead of time.

**Known limit: unpushed work in a checkout pr-update cannot see.** A
repository checked out outside every root is not found, so the run serves it
from the clone. The `unpushed_local` guard reads only the checkouts the run
found, and `--force-with-lease` guards only against changes on the remote. So
a run can force-push over a branch whose local checkout holds commits that
were never pushed. List every directory that holds your checkouts in
`repositories.yaml`. A run served from a clone says so every time, naming the
roots it searched (`<repo>: no checkout under <roots> (…); using the clone
<path>`), so a root you meant to list shows up as missed.

### A checkout found on this machine

The search goes three levels below each root. A default root, found beside
the project root, is never above your home directory: a project root directly
in your home directory (`~/widgets`) uses home, and one that is your home
directory itself gets no default root. A root you list in `repositories.yaml`
is searched wherever it is. Outside your home directory, a folder others can
write to (`/tmp`, say) is never a default root. A linked worktree counts as
its main checkout. A repository kept as a bare store with its worktrees beside
it (`proj/.git` pointing at `proj/.bare`) counts as the worktree on the
store's HEAD branch, else its first worktree by path. A shallow checkout is
skipped, since it cannot measure drift. So is one whose work tree, git
directory or `config` file belongs to another user or can be written by
others, with a note
(`<path> is not used: <why>; run \`chmod go-w <path>\``): its git config runs
as you on every fetch and push (see [SECURITY.md](./SECURITY.md)). Writable by
the group counts too, unless the group is your own private group, which is
never so on macOS. With more than one
checkout of a repository, the first by path is used and a note names the
others. The `unpushed_local` guard still reads all of them, shallow ones
included but not one the folder rule refused, each against its own `origin`, since any of them can hold a
branch's unpushed commits. A checkout found this way is fetched and measured through its
`origin`, whatever `--remote` says: `--remote` names a remote of the project
root. That fetch writes only the remote's branches into `origin/*`, with no
tags and no `FETCH_HEAD`. It never writes a local branch, even one the
checkout's own fetch lines map a remote branch into (`--refmap=`). It prunes
nothing, even with `fetch.prune` or `remote.origin.prune` set (`--no-prune`),
so refs the checkout's own fetch lines keep under `origin/` (such as
`origin/pr/*`) stay. A checkout a library host's `locate` returns is fetched
the same way.

A target with no checkout is still listed, reported `no local checkout —
drift not measured`, and a note on stderr names the roots that were searched
and the file that sets them, and says when the depth limit left directories
unopened. A shallow checkout gets its own note (`<path> is shallow, so it is
not used`). In JSON, each repository carries `checkout: { path, source }`, with
`source` `root`, `located` or `clone`, or `checkout: null` when there is none.

`update` updates a checkout found this way without touching its working
tree, index or HEAD. The run worktrees are made from its git directory but live in
pr-update's cache directory, under the target's host (without its port),
owner and name. The project root's live in the same places, under its own
host, owner and name, as do a managed clone's:

| What | Where (Linux and macOS, no variable set) |
|---|---|
| Run worktrees | `~/.cache/osdlc/pr-update/worktrees/<host>/<owner>/<name>/<run>/` |
| Kept worktrees (`--keep-failed`): run worktrees left where they ran | `~/.cache/osdlc/pr-update/worktrees/<host>/<owner>/<name>/<run>/` |
| Kept-tree records | `~/.local/state/osdlc/pr-update/kept/<host>/<owner>/<name>/<number>.json` |
| Failed attempts (`attempts.store: file`) | `~/.local/state/osdlc/pr-update/attempts/<host>/<owner>/<name>/` |

`OSDLC_ROOT` moves all of them, as it moves the machine file
(`OSDLC_CACHE_DIR` and `OSDLC_STATE_DIR` move one directory each). A host whose
remote names none is filed under `github.com`. In the checkout's
git directory the run writes git records: a `worktrees/` entry for each
run or kept worktree, the run's scratch branch (deleted at the end, and made
with `--no-track`, so it adds no `branch.*` keys to your config) and a kept
tree's branch, the objects the update builds, the `origin/*` refs its fetch
and push write, and, with `attempts.store: git-ref`, local `refs/pr-update/*`
copies of the remote's record and lease. It runs its merges and rebases with
git's rerere off, so it adds nothing to `rr-cache/` and replays nothing from it
(see [Replaying a resolution](#replaying-a-resolution-rerere)). A kept tree with a verify log adds
`/.pr-update-verify.log` to `info/exclude` once, and with submodules the
`submodule.*` keys git writes for them (`url`, `active`, `update`) are
set for the update and put back after it. A run that is
killed can leave its worktree's entry and scratch branch, which the next run
on that checkout removes, and `submodule.*` keys that were not put back.
[D-0005's Build notes](docs/planning/decisions/D-0005-managed-bare-mirror-checkout.md#build-notes)
list all of it.

Every git command in that checkout and its run worktrees runs with hooks off
(`core.hooksPath=/dev/null`, set after any `-c core.hooksPath` an inherited
`GIT_CONFIG_PARAMETERS` holds, and `gc.auto=0` and `maintenance.auto=false`
the same way, so pr-update's own calls start no background `gc` there): the worktree holds the PR's own files, and a
relative `core.hooksPath` such as `.husky` would run hooks the PR's author
wrote. So does every git command in the project root's run worktrees and kept
trees, so your own pre-push hook does not run on pr-update's pushes; the
root's own fetch and survey keep its hooks. These git commands get a `PATH`
holding only the absolute entries of yours, so with `.` on `PATH` the `ssh` a
push over ssh starts, a `!` credential helper or `gpg` is never a file the PR
commits. They also run without an inherited `GIT_DIR` or git's other
repository variables, as does every git call and command in any run
worktree, the project root's included, so a run started from a git hook acts
on the right repository (see [SECURITY.md](SECURITY.md)). `survey` and
`update` refuse, with exit 2, a `GIT_DIR` or `GIT_WORK_TREE` that names
another repository than the directory's own, such as a dotfiles setup's. The run never runs a bare `git worktree prune` there, so your own
worktrees whose folders are missing stay listed. With `attempts.store:
git-ref`, the record and the lease are refs on the checkout's own `origin`,
taken per target. When a target's own record or lease fails (its remote
refuses `refs/pr-update/*`, say), that target's PRs are skipped with the error
and the run goes on with the others. An error while saving the record of a PR
that already ran is shown on that PR: `recordError` in JSON, `record not saved:`
in the text; anything not shown on a PR or a skip is listed in `recordErrors`. The project
root's own fetch and survey keep its hooks, and an error from its own record or lease ends the
run, as it always has.

Commands the config names run in that worktree, so each target passes the
trust gate on its own (see Config): a checkout found this way is trusted by
its path, so run `pr-update trust` inside it. The gate is asked before the
checkout is fetched, so an untrusted one is not fetched. An untrusted target's
PRs are listed under `skipped` with a reason that starts `untrusted:` and
names the command to run; the other targets go on. `--trust` covers every
target of the run.

### A target with no checkout: the managed clone

A GitHub target with no checkout on this machine can be served from a bare
clone pr-update keeps for it. A target counts as GitHub when it is on
github.com, or on the project root's host when that host is GitHub (an
Enterprise host with `code_host.override: github`). Any other host gets a note,
`there is no managed clone for <host>`, and no clone.

Only `update --apply` makes a clone, and only with your consent
([above](#where-a-target-is-served-from)). `--mirror-dir` and
`PR_UPDATE_MIRROR_DIR` take an absolute path, or one starting `~/`. With no
consent and no `checkout: local`, the first `update --apply` that needs a
clone asks, naming the repositories, their size, the roots it searched, any
shallow checkout of them, and the clone directory. Enter clones into that
directory and writes `checkout: mirror`; a typed directory is written as
`mirror_dir` too; no writes `checkout: local`, and such targets are skipped
from then on. The run prints the machine file it wrote. When another run
saved the same answer first, the run goes on with it. When another run saved
a different answer, or another directory, while you were answering, or the
file was edited to another `mirror_dir` then, this run clones nothing: it
names what the file holds and says that
`pr-update mirror enable` or `pr-update mirror disable` changes it. With no terminal to ask on, the run exits
`2` and names `--mirror-dir`, `PR_UPDATE_MIRROR_DIR`, `pr-update mirror
enable`, and `pr-update mirror disable`, which skips such targets instead.

Clones go to the first of `--mirror-dir`, `PR_UPDATE_MIRROR_DIR`, `mirror_dir`,
or `~/.cache/osdlc/pr-update/repos/`, one `<host>/<owner>/<name>.git` each,
lower-cased, with the host's port left out. So one clone serves one port of
a host: its marker records the host it was made for, port included
(`ghHost`), and a `--repo` on another port of that host is not served from it,
with a note naming both. A checkout found on this machine is skipped the same
way when its `origin` is an `http(s)` URL on another port than the target's
(the scheme's own port counts as none), or when the target names a port and
the `origin` is an ssh one, whose port, if any, is the ssh server's and says
nothing about the web one. A bare `owner/name` on the project root's GitHub
host takes the port of the root's `origin` too. The directory must be outside
every git checkout and new, empty or already pr-update's, and yours, and
no one else may write to it. On Linux and macOS, a folder anyone can write to is
refused, sticky bit or not. One its group can write to is refused unless the
group is a user private group of yours: not on macOS (where every user's
primary group is the shared `staff`), and the folder's group, your primary
group and your uid are one number, as on Ubuntu, Debian and Fedora, whose
umask `002` makes every folder group-writable. `chmod go-w <dir>` fixes a
refusal; on a filesystem with no Unix permissions, such as exFAT or an SMB
share, choose another clone directory. Otherwise the run exits `2`, naming
it, and writes nothing.

On Windows the folder's access list is read instead of its mode, with the
Windows PowerShell that ships with it. The owner must be you, or
Administrators when you are one. No account but you, the system and
administrators may have write access, to the folder or to what is made in it.
A refusal names the accounts that have it and the `icacls` commands that take
it away. The default clone directory, under your user profile, passes with
Windows' own permissions. A folder made at the top of a drive does not, since
Windows lets every signed-in user write there. An exFAT or FAT drive has no
access lists, so it is refused too. The same check covers a checkout found on
this machine and the folders that hold run and kept worktrees.

Where AppLocker or App Control for Business limits PowerShell to its
constrained language mode, the access list cannot be read. pr-update then
refuses the folder, saying so, and there is no setting to skip the check.

pr-update makes the folders it creates itself (the
clone directory and its `<host>` and `<owner>` folders, the folders that hold
run and kept worktrees, its records) with mode `755` at most, whatever the
umask. The `pr-update` command also takes write for group and others out of
its umask when it starts, keeping the rest, and every command it runs (git,
`gh`, verify) inherits that: pr-update and the commands it runs never create
a file or folder others can write to, so later fetches, run and kept
worktrees and `FETCH_HEAD` are covered. It also covers what pr-update and
its commands write in your own checkout, so a checkout shared by a group
should set `core.sharedRepository=group`. A host that calls `runUpdate` from
the library does not get this; it sets its own umask.
`gh` clones into a staging folder beside the clone's place,
`.tmp-<name>.git-<pid>-<random>`, which only you can open (`700`), so no one
else can reach the clone while it is made. Before the clone is moved into
place, pr-update takes write for group and others off everything in it
(`chmod -R go-w`) and turns off git's background maintenance in it
(`maintenance.auto=false`, `gc.auto=0`), so no git process writes in it
after the command that started it. Instead, after each fetch of a clone and
while it still holds the clone's lock, pr-update runs
`git maintenance run --auto` in the foreground, so a clone used every day is
still repacked. The clone folder and its `config` must then pass the rule
too, since whoever can write that file chooses what git
runs there. Each run worktree's folder is made by `git`; for it only the
owner is checked, and the folders above it must pass the rule. A clone is used only
when pr-update made it: a folder without its marker, a symbolic link in its
place, in place of its `config` or of the `<host>` or `<owner>` folder above
it, a clone or marker another user owns, or a clone, its `config` or a
folder above it someone else can write to, is left alone, and the target is
skipped saying why. A clone is made with `gh repo clone
<owner>/<name> -- --bare` (`GH_HOST` set to the target's host), with no
`upstream` remote. Its own config gets the credential helper `gh auth
setup-git` would write, so later fetches and pushes sign in through `gh`; your
global git config is not changed. It keeps the `origin/<branch>` layout, has no
branches of its own, sets `core.longpaths`, and is fetched with `--prune`.
A step that fails removes the half-made clone, and the target's PRs are
skipped with the error.

Each clone has a lock, `<name>.git.lock`, beside it. An `update` run, with or
without `--apply`, holds a clone's lock:

- from before its survey, when it takes the locks of every clone it will use,
  in sorted path order; this is also when it clones;
- until it knows the clone has no PR to update, after picking the PRs, or else
  until that clone's run worktree is made, or fails to be. With several targets, a clone
  whose turn comes later stays held while the targets before it are updated;
- and again while it keeps a failed PR's worktree and adds the run's next
  one (`--keep-failed`), while it removes the run worktree, or while it
  discards a kept worktree of the clone (`--discard-kept`, `--retry-failed`,
  or a PR that moved).

`update --apply` waits up to 60 seconds for each lock, then skips the
target's PRs as `mirror busy`. Taking a lock back to remove a worktree, it
waits only when it holds no other clone's lock, and otherwise does not wait.
So a run that waits only ever waits for a lock later than every lock it holds,
and no two runs wait on each other in a cycle. A worktree whose clone's lock
it cannot get back is left in the clone, with a note naming it: a run
worktree is removed by the next run in that clone, or by `pr-update mirror
prune`; a kept worktree by running with `--discard-kept` again. A rehearsal (`update` without `--apply`) does
not wait: a clone another run holds is skipped as `mirror busy`, with a note.
`survey` and a rehearsal never clone: they use a clone that exists, fetch it
and stamp it as used, and otherwise report the target not measured with a
note naming `pr-update mirror enable`. `survey` holds the lock while it
fetches and reads the clone, and reads a clone another run holds as it is,
with a note, without waiting; if the clone is gone after that read (a prune
held the lock), what was read is dropped and the target is reported not
measured, with a note. Each use writes the clone's last-used stamp. A clone a prune removed
before a run took its lock is made again, under that lock, by `update
--apply` with consent; otherwise its target is skipped with a note saying so.

A clone is updated, kept and trusted as a found checkout is (above), except
that its trust is keyed by repository: run `pr-update trust
github.com/<owner>/<name>`. The trust gate is asked before the clone is made
or fetched, and before the question about cloning: an untrusted target is
never downloaded, and is never asked about cloning.

### The `mirror` commands

| Command | What it does |
|---|---|
| `pr-update mirror enable [--mirror-dir <dir>]` | Writes `checkout: mirror`, and `mirror_dir` after checking the directory as a clone run does. It does not make the directory; the first clone does |
| `pr-update mirror disable` | Writes `checkout: local` |
| `pr-update mirror list [--mirror-dir <dir>]` | Shows the clones and the run worktrees in the cache, and changes nothing |
| `pr-update mirror prune [--older-than <days> \| --all-clones] [--dry-run] [--discard-kept] [--mirror-dir <dir>]` | Removes dead runs' worktrees, leftovers and old clones (below) |

`enable` and `disable` keep the machine file's other keys and its comments,
print the file they wrote, and exit `14`, leaving the file as it is, when it
is not valid YAML or its top level is not a map. When another run writes the
file at the same moment, `enable` and `disable` write again over it, while the
first-run question's answer gives way to the one already there. All four take
`--json`.

### Cleaning up: `mirror list` and `mirror prune`

`pr-update mirror list` (or `--json`) shows each managed clone with its
repository, size, last use (its stamp) and kept worktrees, and then every run
worktree under `~/.cache/osdlc/pr-update/worktrees/`, saying whether the run
that made it is still going and which git directory owns it. It takes no lock
and changes nothing.

`pr-update mirror prune` removes:

- the worktree of every run that is gone, at any age, whatever repository it
  belongs to. It reads the worktree's `.git` file and its record's
  `commondir` to find the checkout or clone that owns it, and removes it
  through that one with `git worktree remove --force`, deleting the run's
  scratch branch and any other `pr-update/` branch it is on, when its
  `git worktree list` has it. A kept worktree is not a dead run's: a run
  worktree a valid kept record names stays (see
  [Keeping a failed PR's worktree](#keeping-a-failed-prs-worktree)). In a clone it does this only
  while holding the clone's lock, and only in a clone of the clone directory it walks: a run
  worktree whose owner holds pr-update's clone marker but is not in that directory stays, named
  as not a clone pr-update may change. Before it asks a kept tree's owner whether the tree is on
  a scratch branch, it checks that owner as `kept push` does; one that fails is not asked, and
  the tree stays. It
  never runs a bare `git worktree prune`, so your own worktrees whose folders
  are missing stay listed. With the owner gone, only the folder goes;
- leftover `.tmp-*` clone folders more than an hour old;
- each clone not used for `mirror_max_age_days` (default 30), going by its
  last-used stamp, or by when its marker was written if it has no stamp. At `0` it
  removes no clone, unless you pass `--older-than <days>` or `--all-clones`
  (not `--all`, which goes with `--help`).

A run is gone when no process has the pid its worktree's folder,
`<pid>.<time>`, is named for, or the process with that pid started more than
10 minutes after that time, so a pid a later process reused does not keep a
dead run's worktree. The margin is wide because start times are read
against the clock, which a clock step can move; a start time that cannot be
read counts as running. Pids belong to one machine: pr-update's cache and state
directories must not be shared between machines (a network home, a synced
folder), or one machine's prune can remove a worktree another machine's run
is using.

It never removes a clone another run holds, one with a kept worktree (unless
`--discard-kept`, which removes those first), one a live run has a worktree
in, one with a worktree outside pr-update's `worktrees/`, or a folder without
pr-update's marker. Everything in a clone, and every run and kept worktree, is
pr-update's: no one works inside them, so what is in them (commits, a stash,
changes) never keeps them. It never follows a symbolic link or removes
anything from a folder another user owns or others can write to (the clone
directory's rule above). Such a folder under the cache's `worktrees/` is fixed
with `chmod -R go-w` on that directory, which the message names. It never waits for a lock: a clone
another run holds is left as `mirror busy`. `--dry-run` only says what would
go. It takes no lock, only reads whether another run holds it, the way a run
that claims the lock reads it. `list` and
`prune` take `--mirror-dir`, so a clone directory left behind by a moved
`mirror_dir` can be cleaned.

With `--discard-kept`, a clone's kept worktrees go first, through that clone,
on whatever branch and whatever is in them, with their records (a record whose
tree is gone too), and then the clone. One whose own `.git` file names another
git directory keeps itself and its clone: the clone was moved (run
`git worktree repair` in the clone, as the message says), or the one pruned is a
copy. A prune holds only the lock of the clone it prunes.

pr-update reads no worktree locks of its own, but one. It removes a worktree
with one `git worktree remove --force`, which git refuses for one locked with
`git worktree lock`. That worktree is reported under `failed`, with git's
reason, it and its clone stay, and `prune` exits `1`; run
`git worktree unlock <path>` to let it go. A dry run reads the lock from
git's list, reports the same worktree under `failed`, and exits `1` too. `update` leaves a
locked worktree of a killed run in place the same way. The one lock read is
git's own: a `git worktree add` that was killed leaves its worktree locked
with the reason `initializing`. A run worktree whose run is over, whose lock
says exactly `initializing`, is unlocked and removed.

A kept record never leads a removal by itself. A tree the clone does not list,
which `--discard-kept` removes as a plain folder because a record names it,
stays with its clone when it is a live run's worktree, when its `.git` names
another git directory, or when its `.git` cannot be read. A live run's
worktree keeps its clone whatever a record says of it.

Everything a prune removes passes the same checks first, in `--dry-run` too:
the folder rule, the clone's or checkout's `git worktree list`, and the
clone's lock. What cannot be read stays; only a path that is not there counts
as gone. So a worktree, a leftover or a clone stays whole when a folder on its
way or in it cannot be read, or cannot have its entries removed; the message
names `chmod -R u+rwX <path>`. A clone also stays when its lock or its
last-used stamp cannot be read, while a kept worktree's record names it though
its list does not show the tree (unless `--discard-kept`), and with any
worktree of it that stays. When the machine file cannot be read, or is not valid (a YAML
error, or a value the schema refuses), no clone is removed for its age, unless
you pass `--older-than` (or `--all-clones`). A key the schema does not know
leaves the age as read.

`prune` exits `1` when something could not be removed or read. Each such thing
is reported on its own, and the rest are still pruned; `list` notes what it
cannot read. What it skips is not a failure: a clone or worktree that is busy,
in use or kept (or a kept tree whose `.git` file names another clone), is not
its own, or is in a folder that fails the folder rule. A clone whose removal stops part-way is left as a `.tmp-*` folder,
which a later prune removes.

At the end of an `update --apply` that used a clone or made a run worktree in
the cache, the run prunes the same way, as a bare `mirror prune` would, and
notes each thing removed, each thing it left for a folder someone else could
write to or a clone pr-update may not change, each thing it could not remove,
and the space freed. The JSON output and `--report` hold all of it under
`pruned`, in the lists `mirror prune --json` prints. A pruning that fails does not change the run's exit. A
run that never touched the cache, a run a signal stopped, and a rehearsal
remove nothing.

## Three things it knows that a per-PR check cannot

Drift is measured locally. GitHub reports `mergeStateStatus: BEHIND` only
when branch protection requires an up-to-date branch. Without that rule the
field says nothing, however far a branch has drifted. So `survey` counts
commits behind with `git rev-list --left-right --count` over the
remote-tracking refs.

Being out of date passes down a stack. When PR A targets PR B's head branch, A
is stacked on B. Updating A before B is wasted work, because A's base is about
to move. `survey` builds the stack graph, sorts it parent first, and marks a
child `blocked` on the nearest ancestor that is itself behind, however many
levels up that ancestor is. `update` updates a blocked child in the same run,
right after its parent (see below).

A rebase is not always safe. `--force-with-lease` compares against the remote,
so it does not notice a checkout holding commits nobody has pushed. Rebasing
over that would lose the work with no warning. The `guards.unpushed_local`
guard checks for this before every preference, and no override turns it off.

## A whole stack in one run

One run over a repository updates each stack whole, parent first. A run that
names PRs, with `--pr` or `--branch`, updates only those, unless you ask for
the stack under them:

```sh
pr-update update --apply                        # every stack in the repository
pr-update update --restack --branch --apply     # the stack under the branch you are on
```

`pr_update.restack` changes this for a project, and `--restack` or
`--no-restack` for one run:

| `restack` | A run over the repository | A run with `--pr` or `--branch` |
| --- | --- | --- |
| not set | whole stacks | only the named PRs |
| `true` | whole stacks | the named PRs and their stack ancestors |
| `false` | one level | only the named PRs |

A named PR that is `blocked` stays so, unless the run restacks.

At one level per run, a stack of N levels takes N runs: each updates the lowest
PR that is behind and leaves the PRs above it `blocked`. In a restack:

- A blocked PR whose parent is updated in the run is updated right after it,
  onto the head the parent just got. A rebase replays only the PR's own
  commits, with `git rebase --onto <parent's new head> <parent's old head>`,
  so the parent's old commits are not replayed onto its new ones. The result
  carries `restackedOnto` (the parent's number), and the text says
  `(restacked onto owner/name#N)`.
- A rehearsal (no `--apply`) builds each level on the one below it, in the
  temporary worktree, and pushes nothing. It shows which levels would
  conflict.
- A child goes up only onto a parent that was pushed. If the parent conflicts,
  fails, or its force-push is declined at `--confirm-push`, the child and
  everything above it stay `blocked`, and `skipped` says which parent held
  them back.
- A blocked PR whose parent is not updated in the run (a guard skipped the
  parent, say) stays `blocked`.
- With `--pr` or `--branch`, the named PRs' stack ancestors are updated too,
  since a PR cannot be restacked onto a parent the run leaves behind. PRs
  above the named ones are not.
- A failure recorded for the child (see below) is checked against its new base
  sha, the head its parent just got.

A rebase outside a restack passes `--fork-point`. Where this clone's reflog still
holds the parent's old head, a child updated in a later run leaves the parent's old commits behind
instead of replaying them. A fresh clone or CI checkout has no such reflog and rebases as before, so
a host that updates stacks should still restack.

## Conflicts, predicted before anything is checked out

`survey` predicts each PR's merge with `git merge-tree`, which merges in the
object database and never touches a working tree. That is what makes a survey
of every open PR cheap. A full checkout per PR would take minutes, not seconds,
across a large stack. A conflict prediction carries the conflicted paths and
`conflictBaseSha`, the commit the base ref pointed at when it was measured. A
caller can use it to tell whether the prediction is still current.

## Resolving a conflict without asking anyone

`update` tries a fixed list of resolvers, in order, before it gives up on a
conflict:

1. git's own `rerere` replay of a resolution made earlier in the run, in a managed clone only.
2. The built-in lockfile rule: take a side, then re-run `lockfile_install`.
3. The project's own `resolvers`: glob-matched paths, each with the shell verb
   that rebuilds them (`make docs`, for example).
4. A host's in-process `generators`.

None of them gets a conflict in a [submodule](#git-submodules).

A conflict that no resolver claims is reported with the path and the reason,
in `update`'s structured `conflicts` field. It is never guessed at.

### Replaying a resolution: rerere

git's rerere is used only in a managed clone, whose `rr-cache/` is
pr-update's own, and only within one run. There, `update --apply` runs its
merges and rebases, and the commits that finish them, with
`rerere.enabled=true` and `rerere.autoUpdate=false` set for those commands
only. When a resolver or an accepted repair resolves a conflict, git records
the resolution at the commit. When the same conflict comes up again later in
the same run, at a later rebase stop or in a sibling PR, git replays the
resolution. So a stack of sibling PRs on one base that meet one conflict needs
it resolved once, and a repair is called once, not once per PR.

- What is shared: within one run, in one clone, the resolutions of the PRs
  that were pushed and of the PR in flight. Nothing else. One run at a time
  holds a clone's cache: a run takes the clone's rerere lock,
  `pr-update-rerere.lock` in the clone, without waiting, and a run that cannot
  get it (another run holds it) works without rerere. The holder empties
  `rr-cache/` when it takes the lock, whenever a PR ends without being pushed
  (it failed or conflicted, you declined the push, a repair was rejected, a
  rebase was abandoned, or the update threw), and when it lets go, after its
  last PR in the clone. The lock of a run that was killed is taken over by the
  next run, which empties the cache first, so a killed run's resolutions are
  never replayed.
- When the cache cannot be emptied (it cannot be removed, or the clone's git
  directory cannot be found), the run uses no rerere from then on.
- In the project root and in a checkout found on this machine, every merge,
  rebase and commit pr-update runs has `rerere.enabled=false`, whatever your
  config says. Your own `rr-cache/` is never replayed from or added to, and
  pr-update never makes one there.
- A replayed path that a resolver claims (a lockfile, a `resolvers` rule, a
  generator) is still rebuilt by it. Any other replayed path keeps the replay,
  and is listed in the result's `replayed` field, in the text report, and in
  the merge commit's message. A path counts as replayed only where git says it
  used a recorded resolution: a binary or `-merge` conflict, which rerere never
  tracks, is a plain conflict. git prints a path unquoted, so when any
  conflicted path holds a newline or a carriage return, no such line is
  believed and nothing counts as replayed. A replay that keeps our side's
  whole file is not counted either; it is resolved like any conflict.
- `verify` is the only check of a replayed path. A replay can be wrong where
  the same conflict needs a different answer, such as a file whose
  surroundings differ outside the conflict. With the default `verify: none`,
  nothing checks it.
- A rehearsal (no `--apply`) does not use rerere at all, so it records nothing,
  and it may report a conflict that `--apply` clears with a resolution made
  earlier in the run.
- `pr_update.rerere: false` turns it off in clones too: every merge and
  rebase then runs with `rerere.enabled=false`.

### The fallback chain

A rebase replays every commit, so it can stop once per commit. Generated files
tend to conflict at every stop, so the resolvers run at every stop, for as long
as the rebase keeps stopping. The chain:

1. Rebase, with the resolvers at each stop.
2. A stop they cannot clear aborts the rebase, and the PR is retried as a
   merge with the same resolvers. This is `pr_update.on_rebase_conflict`:
   `merge` (the default) retries, `fail` reports the PR as a conflict
   instead, `repair` repairs the stop, and `handoff` gives the rest of the
   rebase to one agent (see below).
3. A merge that still has a conflict goes to `repair`, called once, which edits
   files in the open merge only. By default `repair` is never called during a
   rebase. Repairing each stop of a 20-commit rebase could mean 20 agent calls
   on 20 versions of one conflict.
4. Otherwise the PR is reported for a person. The failed-attempt record keeps
   it from being retried until its head or base moves.

When step 2 ran, the result's `strategy` is `merge`, whatever was planned, and
`strategyFallback` says what stopped the rebase. A reader must use the result's
strategy, not the requested one, because a PR planned as a rebase can be pushed
as a merge.

### Repair at rebase stops

For a repository that refuses merge commits, set `on_rebase_conflict: repair`:

```yaml
pr_update:
  on_rebase_conflict: repair
  repair:
    agent: claude
    max_rebase_stops: 3 # default
```

At a stop the resolvers cannot clear, `repair` is called with `kind: conflict`, the
conflicted paths and `replaying` (the commit's sha and subject, and the base it moves
onto; as `PR_UPDATE_COMMIT`, `PR_UPDATE_COMMIT_SUBJECT` and `PR_UPDATE_ONTO` for a
command). The prompt asks it to keep that commit's intent, not the branch's final state.
`update` runs the usual checks, then `git rebase --continue`, and the next stop gets the
resolvers and a repair again. After `repair.max_rebase_stops` repairs in one rebase, or on
a failed repair, the rebase is aborted and the PR is reported as a conflict. It never falls
back to a merge. `guards.max_rebase_commits` bounds the rebase length, so the two settings
bound the cost. `repaired` gets one entry per stop. It needs a configured repair with
`conflict` in `repair.on`, and a rehearsal never calls it, so a stop it would have
repaired is reported as a conflict.

An agent can handle the stops of a rebase in three ways:

| Setting | What runs | It knows |
|---|---|---|
| `on_rebase_conflict: repair`, `repair.session: new` (default) | A new agent session at each stop | That stop only |
| `on_rebase_conflict: repair`, `repair.session: resume` | One session for the PR, resumed at each later stop | What it did at the PR's earlier stops |
| `on_rebase_conflict: handoff` | One session, which finishes the rebase itself | The whole rebase |

Each entry of `repaired` for a rebase stop says which one ran in `mode` (`new`, `resume` or
`handoff`), the agent's id of a kept session in `session`, and how many stops it covers in
`stops`, so runs can be compared from `--output json` or `--report`.

**`resume`.** A session is never carried to another PR. It has to stay on disk to be resumed, in
the agent's own folder (`~/.claude/projects/`, `~/.codex/sessions/`, `~/.cursor/`,
`~/.pi/agent/sessions/`), and pr-update does not remove it: no agent has a command for that. An
agent that names no session gets a new one at each stop, with a note, and so do `repair.mode`
`interactive` and `terminal`. A `repair.command` gets the id in the request's `session`, and
is recorded as `new`.

**`handoff`.** At the first stop the resolvers cannot clear, one session resolves the files, runs
`git add` and `git rebase --continue`, and goes on until the rebase is over.
`repair.timeout_seconds` bounds the whole session. At that first stop the resolvers still
rebuild the files they claim; at the later ones they do not run. `update` then checks the result,
and pushes nothing unless all of this holds:

- the rebase is finished, on the branch it started on, and no other ref was created, moved or
  deleted, by the session or by a fetch meanwhile (another run's scratch branches aside);
- the commits already replayed are untouched, and every commit that was left is there, in order,
  with its author and message. One the base already holds, which git drops itself, may be gone; one
  whose conflict was resolved to nothing, or whose change is there only through an earlier
  resolution, counts as dropped;
- a commit that replays without a conflict has exactly the content git gives it;
- at most `repair.max_rebase_stops` commits met a conflict, and those hold no conflict
  markers and no `git diff --check` errors that the commit or a resolver did not bring. A file
  changed in one of them outside its conflicts is allowed, and named in the `repaired` entry's
  `note`.

In the messages of the commits replayed from the first stop on, git tidies blank lines and trailing
spaces, and it cuts a stopped commit's message at a scissors line (`# --- >8 ---`) of its own.

Otherwise the branch is put back and the PR is reported as a conflict. `verify` and the push
follow as usual. It needs git 2.41, and a rebase of plain picks. It works with `repair.agent:
claude`, which is allowed those git commands and no others that change anything; with any agent in
`interactive` or `terminal` mode, where you approve what it runs; and with `repair.command`, which
gets hooks off and no editor in its git environment, and the cap in `PR_UPDATE_MAX_STOPS`. A
headless `codex`, `cursor` or `pi` cannot run git in a run worktree, so `update --apply` exits `2`.

### Repair

`repair` is the only step that uses judgement, and it is opt-in. With `repair.agent`,
`repair.command` or a host's `repair` port, `update --apply` calls it once for whatever the
resolvers left: an unclaimed `conflict` (on a merge, or at each rebase stop with `on_rebase_conflict: repair`; `handoff` is called once for the rebase), and a failed verify step when `repair.on`
lists `verify-failed` (for either strategy). It is async, because an agent run takes minutes.
`repair.timeout_seconds` kills one that runs too long. The repair only edits files. `update`
rejects it if HEAD moved or a ref was created, if a [submodule](#git-submodules) is at another
commit, or if conflict markers or `git diff --check` errors remain. Otherwise `update` stages,
commits, re-runs `verify` and pushes. The result lists each fix under `repaired`. A rehearsal never
calls the repair.

A conflict marker, here and for a replayed path, is a line that starts with a run of exactly the
marker size of `<` or `>`. The size comes from the file's `conflict-marker-size`, read as any
supported git reads it: git 2.48 and later take only a whole number, and earlier git takes the
leading digits, so `8abc` is 8 there and 7 from 2.48. A whole number from 1 to 2147483647 is read
the same by both and gives only that size, so a file whose size is raised may hold 7-character
lines. Any other value gives every size either git could use, 7 among them.

`repair.command` runs a shell command in the update worktree. It gets the
request as JSON on stdin and as `PR_UPDATE_KIND`, `PR_UPDATE_PR`,
`PR_UPDATE_BASE`, `PR_UPDATE_HEAD`, `PR_UPDATE_WORKTREE`, `PR_UPDATE_PATHS`
(one per line) and `PR_UPDATE_REASON`. Exit 0 claims success. The last line of
output is the note.

`repair.agent` (or `update --repair-agent <agent>`) runs a built-in headless
agent instead. Only one of the two may be set. A config that sets both is
refused with exit `14`.

| Agent | Runs |
|---|---|
| `claude` | Claude Code (`claude`) |
| `codex` | OpenAI Codex (`codex exec`) |
| `cursor` | Cursor's CLI (`agent`) |
| `pi` | the pi coding agent (`pi`) |

Each preset is one [`@osdlc/agent-call`](https://www.npmjs.com/package/@osdlc/agent-call)
call, run in the update worktree with file edits allowed, no permission
prompts, and the repair timeout. Shell is off for claude, cursor and pi; codex's
`--sandbox workspace-write` also allows workspace commands. agent-call builds every CLI's
argument list, so this package writes no per-agent flags. The agent CLI must be
installed and signed in. `repair.model` passes a model name to it. The exit
status gives `ok`, and the agent's final line gives the note. All presets share
one prompt, `repairPrompt(req)`, which states what the repair may and may not
do. A library host that runs its own agent can reuse it.

The agent runs in a worktree of the PR's branch, whose content its author controls, so each
preset keeps that branch from steering it. `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and
`GITHUB_ENTERPRISE_TOKEN` are set empty in the agent's environment, for every agent. For `claude`
the call also passes `--setting-sources user` and an empty strict MCP set, so the branch's
`.claude/settings.json` (hooks, permissions, env), `.claude/settings.local.json` and `.mcp.json`
do not load. agent-call has no equivalent switch for `codex`, `cursor` or `pi`, so for those only
the token scrub applies: a branch's own project config for them (`.cursor/`, `.codex/`, `.pi/`)
may still load. In CI, prefer `claude`, or a `repair.command` you wrote yourself. A
`repair.command` is a shell command of yours and gets the parent environment unchanged.

#### Several API keys

The agent's key variable may hold several keys, separated by commas or whitespace, as a CI secret
set to `work-key,personal-key` does: `ANTHROPIC_API_KEY` for `claude`, `CODEX_API_KEY` for
`codex` (`codex exec` ignores `OPENAI_API_KEY`), `CURSOR_API_KEY` for `cursor`
(`REPAIR_KEY_VARS`). A headless repair tries them in order
with agent-call's `callWithKeys`. A key that is rejected or out of credit is passed over, with a
notice that names it by position (`repair (claude): key 1 in ANTHROPIC_API_KEY failed
authentication; remove it from the secret`), and is not tried again for the rest of the run, so
the repairs after it start at the key that worked. A rate limit or any other failure does not move
to the next key. When every key is dead, the repair gives up with a note that says so (`claude:
all 2 keys in ANTHROPIC_API_KEY are out of credit or quota`), and later repairs in the run start
no agent. That holds for a single key too: once it fails, the run stops starting the agent. With
no key the agent uses its own login. `pi` reads the
key of whatever provider it is set up for, so its environment is passed on unchanged. In
`interactive` and `terminal` mode the session gets the first key in the list. This is the same
list the `claude-pr`, `codex-pr` and `cursor-pr` actions take, so one secret serves both; `codex-pr`
reads its list from `OPENAI_API_KEY`, so pass that secret to pr-update as `CODEX_API_KEY`.

An agent reads the repository and can run tools, so a `repair.agent` (like a
`repair.command`) read from the project file needs trust (see Config).
`--repair-agent` and `--repair-command` on the command line are your own
consent and need no trust. They override whatever the config names.

### Repairing with the person watching

`repair.mode` (or `update --repair-mode <mode>`) says how `repair.agent` runs. `headless` is the
default. `interactive` runs the agent's own CLI in this terminal with stdio inherited, so you can
answer its questions or stop it; it needs a terminal (a usage error without one) and repairs one
PR at a time. `terminal` opens the session through `@osdlc/agent-seat` in a detached tmux session,
named `sd-pr-update-<pr>-<pid>` in the run's notes (`tmux attach -t <name>`), and waits for it to
end. tmux is the only agent-seat host that holds a launch until the session ends, so it is the only
one `terminal` uses, and the run waits on that session before the next PR. The prompt is the same
`repairPrompt(req)`, given as the session's first message, and the agent CLI runs without the
host's GitHub tokens. When the session ends, the same checks as a headless repair decide: HEAD
unmoved, no refs, no submodule at another commit, no conflict markers, `git diff --check` clean, then
stage, commit, verify and push. A session that exits non-zero, or that you quit without a fix, gives
`conflict` or `failed` as a headless repair that gave up does. `repair.mode` other than `headless` in the project file
needs trust like `repair.agent`; `--repair-mode` is your own consent. `config set pr_update.repair.mode`
works from the command line only and is refused over MCP and HTTP.

## Git submodules

The update worktree is made with `git worktree add`, which leaves submodules
empty. With `pr_update.submodules: auto` (the default) and a `.gitmodules` in
the worktree, `pr-update` runs `git submodule update --init --recursive` after
each PR's checkout, and again after a rebase or merge that moved a gitlink or
changed `.gitmodules`, before `verify`, the resolvers and `lockfile_install`
run. `submodules: off` leaves them alone. The URLs come from the PR's own
`.gitmodules`, so they are fetched with whatever credentials the run has. Because a PR's
author controls that file, the update runs with `protocol.file.allow=never` and
`protocol.ext.allow=never`: a submodule URL that is a local path or an `ext::` command fails
instead of running. Network URLs (`https`, `ssh`) are still cloned; set `submodules: off` for a
repository whose PRs you do not trust. The trust gate covers only commands the project file
names, not PR content, so it does not apply here.

A submodule that will not check out ends that PR as `failed` with
`submodule setup failed: <detail>`. It says nothing about the PR, so it is not
recorded as a failed attempt and the next run tries again.

A conflict in a submodule, such as a pointer both sides moved, has to be settled
by hand. It goes to no resolver, not even one whose `paths` match it, and `repair`
is not called for a PR that has one, even when the PR has other conflicts too. The
PR is reported as a `conflict` that names the commits, its branch stays as it was,
and the run goes on with the next PR. A `repair` for anything else that changes the
commit a submodule is at, or adds a repository to the worktree, is rejected. It may
check a submodule out at the commit it is pinned to.

With `on_rebase_conflict: handoff`, `update` sees only the stop it hands over. A
submodule conflict at a later stop meets the session, which is told to leave the
rebase there. `update` does not check that it did.

## Checking before a push

`verify` decides what must pass before an updated branch is pushed. `none`
(the default) leaves it to CI on the PR. `check` and `test` run a verb list in
the update worktree, and a failure blocks the push. The host resolves that
list through `Ports.resolveVerifyVerbs({ which, trust, repo, checkout })`. It
is asked once for each repository the run surveyed in a local checkout, named
by `repo` (`owner/name`) and `checkout` (its path), so repositories that build
differently (`make`, a package manager, `cargo`) can each get their own list.
Every call comes before the first update, so a list refused for one repository
stops the run before anything is pushed. A standalone run has no list for
`check`, and runs `test` from `test_command`:

```yaml
# pr-update.local.yaml
pr_update:
  verify: test
  test_command: bun test
```

With `verify: test` and no `test_command`, a standalone `update` fails before
it touches any PR. `test` never guesses.

### `verify: detect`

`verify: detect` is the opt-in middle ground for a person updating PRs across
many repositories, none of which has a `test_command`. It walks a fixed ladder
in each PR's own update worktree, after checkout and before verify, and runs
the first rung that matches:

1. `test_command`, when configured;
2. a `test` recipe in a `justfile` (`just test`), then a `test` target in a
   `Makefile` (`make test`);
3. `scripts.test` in `package.json`, run with the package manager its lockfile
   names (`pnpm test`, `yarn test`, `bun run test`; `npm test` for
   `package-lock.json` or no lockfile). The `npm init` placeholder is not a test;
4. `cargo test` for `Cargo.toml`, `go test ./...` for `go.mod`, `sbt test` for
   `build.sbt`.

The run prints the choice for each PR on stderr
(`pr-update: verify: detect owner/name#12: make test  (Makefile test target)`).
When no rung matches, that PR's update fails, naming what was looked for; the
other PRs go on. A failure of that kind is reported but not recorded as a failed
attempt, so it does not block a retry once a test command exists. Nothing beyond the ladder is guessed. Because the repository's
own files choose the command, `verify: detect` in the project file is gated
like `test_command`: it needs `--trust` or a recorded trust. A host that
supplies `Ports.resolveVerifyVerbs` receives `which: 'detect'` and may call the
exported `detectVerifyCommand(dir, testCommand?)` for the same ladder, and may
throw `NothingDetectedError` when it finds none. `pr_update.verify` is also
written from the command line only: `config set pr_update.verify` is refused
over MCP and HTTP, since `detect` lets the repository choose a command.

Detection runs once per PR, so a PR that adds or removes a `justfile`, `Makefile`
or `package.json` test script is judged by its own files. Every other `verify`
value resolves once per repository.

## Not retrying a failure that will repeat

An update that ends `conflict` or `failed` will fail the same way next time, unless the head or the
base has moved. So `update --apply` records each failure in `attempts/<host>/<owner>/<name>/` in
pr-update's state directory (one file per repo, head and base branch; see
[A checkout found on this machine](#a-checkout-found-on-this-machine)), keyed by repo, head branch, head sha, base branch and base sha. Once a
PR has failed `max_failed_attempts` times (default `1`) at its current key, later runs list it under
`skipped` with the reason `failed N time(s) at this head and base; waiting for either to move`, and
do not check it out. A new commit on either branch changes the key, so the next run attempts it
again. A PR whose head or base sha is unknown has no key and is never skipped. An `updated` or
`up-to-date` result clears the record for that head and base. An entry older than 30 days no longer counts.

Each PR's record is written as soon as that PR finishes (a failure recorded, or an `updated` result
clearing it), not after the whole batch, so a run killed by a job timeout keeps what it learned.

`--retry-failed` attempts recorded PRs anyway and still records new failures.
`max_failed_attempts: 0` turns the check off. A rehearsal reads the record but
never writes it. It cannot call the repair, so its failures say nothing about a
real run.

### Sharing the record and a lock through refs on the remote

By default the record is per machine. A CI job and a laptop, or two CI runs, each know only their
own failures, and can update the same branch at once. With

```yaml
pr_update:
  attempts:
    store: git-ref
```

the record lives on the `--remote` (default `origin`) as refs, and `update --apply` also takes a
lease on each head branch while it updates it. `@osdlc/ref-lease` (`refStore`, `claim`, `refKey`) does every write as a
compare-and-swap (`push --force-with-lease`), so the remote decides who wins a race. The lease
is on whenever the store is `git-ref` and never otherwise; there is no separate switch.

| Ref | Holds |
|---|---|
| `refs/pr-update/attempts/<head>--<hash>` | `{ "entries": [...] }`, the file store's JSON, one ref per repo, head and base branch |
| `refs/pr-update/lock/<head>--<hash>` | `{ holder, pr, startedAt, expiresAt }`, the lease on one head branch |

`<head>` is the branch name with every character outside `A-Za-z0-9_-` turned into `_` and cut to
60 characters, and `<hash>` is 10 hex digits of the exact name (and, for attempts, the repo and base
branch), so any branch name gives a valid ref name and two names never collide. `attempts.ref_prefix`
(default `refs/pr-update/`; must start with `refs/` and stay out of `refs/heads`, `refs/tags` and
`refs/remotes`) moves both namespaces.

Records are read with one fetch of `<ref_prefix>attempts/` per run. A write that loses its
compare-and-swap reads the ref again and applies the same change to what it finds (up to five
times), so two runs that fail the same PR at once both count. Entries older than 30 days are
deleted at the start of an `--apply` run (a ref whose entries are all old is removed). A rehearsal
reads the record, never writes it and never takes a lease.

The lease: before checking a PR out, the run creates the lock ref, or replaces it when its
`expiresAt` is past or it names this same holder (a crashed earlier run of this holder). The holder
is `github-run-<GITHUB_RUN_ID>` when that is set, else `<hostname>:<pid>`, each followed by a random suffix per run. A PR whose lease another
live holder has is skipped, with the reason `another pr-update run is updating this branch
(<holder>)`, and its failure is not recorded. The lease is deleted after the push, in a `finally`,
pinned to the commit this run wrote, so a lease that expired and was taken over is never deleted
from under its new holder. Nothing renews a lease: one left by a killed run lasts until
`lease.ttl_seconds` (default `repair.timeout_seconds` plus 600, or 1800 without a repair timeout),
so set it longer than your slowest PR update.

```sh
git ls-remote origin 'refs/pr-update/*'                       # what is recorded and who holds what
git fetch origin 'refs/pr-update/*:refs/pr-update/*'          # read them locally
git show refs/pr-update/lock/<name>:lease.json                # one payload
git push origin --delete refs/pr-update/attempts/<name>       # forget one PR target's record
git push origin --delete refs/pr-update/lock/<name>           # break a stuck lease
```

Some hosts accept only `refs/heads` and `refs/tags` from a push (a ruleset or a server hook). Such a
remote refuses these refs, and the run stops with an error that names the remote and this setting.
Set `attempts.store: file` there. The file store is the default, so nothing changes until you opt in.

## Keeping a failed PR's worktree

A run that ends `conflict` or `failed` normally throws its worktree away, and a person who picks the
PR up has to fetch, rebase, re-run the resolvers and re-run verify to get back where it stopped.
`update --apply --keep-failed` (or `pr_update.keep_failed: true`; `--no-keep-failed` overrides it)
keeps that PR's worktree as evidence, and the run goes on in a new one. The tree stays where it
ran, in `worktrees/<host>/<owner>/<name>/` in pr-update's cache directory, the project root's as
any other. It is put on a branch named `pr-update/failed-<owner>-<name>-<number>`, and a record,
`kept/<host>/<owner>/<name>/<number>.json` in pr-update's state directory, names it. The result
carries `keptWorktree: <path>` and the text output says `kept: <path>`.

```sh
pr-update update --apply --keep-failed
pr-update kept push 12 --to ~/src/widgets   # copy the evidence out as a branch
cd ~/src/widgets && git switch kept/acme-widgets-12
```

A kept tree is pr-update's, as everything it makes is, so treat it as read-only evidence and do
your work on a copy. `kept push` (below) makes that copy.

- The tree is the state the update ended in. A failed verify leaves the built merge or rebase
  result. A conflict is aborted, which leaves the PR's own head.
- A failed verify's log (the verb, its exit status and its output) is written to
  `.pr-update-verify.log` in the tree, and the repository's `info/exclude` lists it, so it is never
  committed by accident.
- Only `--apply` runs keep anything. A failure that says nothing about the PR (see `unrecorded`)
  is not kept. A tree holding submodules is kept like any other. When a keep fails, the result's
  `keepError` says why. When the tree is kept but the run worktree that comes after it cannot be
  added, the kept tree and its record stay, `keepError` says so, and the run updates no more PRs
  in that repository.
- A later run lists a PR with a kept worktree under `skipped`, reason
  `failed worktree kept at <path>`, while its head and base sha are unchanged. The tree goes,
  whatever is in it, when the PR's head or base moves (the PR is then attempted again), when
  `--retry-failed` names the PR, or with `update --apply --discard-kept`, which removes every kept
  worktree of the surveyed repositories before the run. The output's `discarded` lists what was
  removed. `mirror prune` removes a clone's kept trees with the clone only under `--discard-kept`.
- The tree is in the cache directory, so a tool that empties caches removes kept trees too.
  Push one out with `kept push` before you clean the cache, if you want it.
- A kept tree's record names the git directory that owns it. A target can be served from
  different checkouts on different runs, so a run served from another one leaves the tree alone
  and lists the PR under `skipped`, reason `kept elsewhere: <path> is a worktree of <git dir>`,
  while the PR is unchanged or under `--retry-failed`. A PR that has moved has its old tree
  removed through the git directory that owns it, as does `--discard-kept`.
- A restack child is held back while another checkout owns its kept tree. Whether
  its tree is current is not judged, since its base is its parent's new head: the tree is left,
  and a new keep replaces it.
- The record is what tells a kept tree from a dead run's worktree: no prune removes a run
  worktree a valid record names. A record is refused when its branch is not
  `pr-update/failed-<owner>-<name>-<number>`, its path is not a folder directly in the
  repository's `worktrees/` folder or is a symbolic link, or `git worktree list` in the git
  directory it names does not show a worktree there, or shows one on a run's scratch branch. A
  refused record and its folder are left as they are, the output's `keptRefused` lists the record
  with why, the text says `kept record <file> left alone: <why>`, and the PR is updated as if
  nothing were kept. A worktree on a kept branch with no record (a keep that stopped part-way) is
  a dead run's worktree, and `mirror prune` removes it with its branch.
- A kept tree git will not remove (one locked with `git worktree lock`) stays, and is listed in
  `keptLeft`; the run exits 1.
- A kept tree is removed only when the folders from `worktrees/` down to it pass the folder rule
  (see the clone directory, above); otherwise it stays, and `keptRefused` says why, as does the
  skip of a PR that moved. The same check holds whenever a kept tree is removed, including when a
  new keep replaces the old tree of the same PR.
- Before any git runs in the git directory that owns a kept tree, other than a clone the run uses,
  that directory is checked as `kept push` checks it (below). One a record spells through `..` is
  refused. One that holds pr-update's clone marker (`pr-update-clone.json`) must be a clone in the
  clone directory, `<dir>/<host>/<owner>/<name>.git`, that passes the clone checks; a marker
  copied into a checkout does not make it a clone, the checkout serving the run included. Any
  other, except the checkout serving the run and the project root, must be a git directory a
  located checkout could have. When the check fails, the tree and its owner are left alone: the PR is skipped with
  reason `kept worktree <path> stays: <why>`, and `--discard-kept` also lists the record in
  `keptRefused` with why. A PR whose tree another checkout owns is skipped as `kept elsewhere`
  before any check while it has not moved, for a restack child, and under `--retry-failed`.
- An old `<root>/.pr-update/` folder, from 0.17 or earlier, is no longer read; see
  [Upgrading from 0.17 or earlier](#upgrading-from-017-or-earlier).

### `kept push`

```sh
pr-update kept push <pr> --to <remote-or-path> [--branch <name>] [--force] [--repo <owner/name>] [--mirror-dir <dir>]
```

Pushes the HEAD commit of `<pr>`'s kept worktree to `--to`, as the branch
`kept/<owner>-<name>-<number>` or `--branch`. The pushed branch is yours: no pr-update command
removes it. So it is never a `pr-update/` branch, which pr-update makes and deletes in every
checkout it serves: a `--branch` that starts `pr-update/` is a usage error.

- `<pr>` is a PR number of the project root's repository (its `origin` remote), or of `--repo`
  (`owner/name` or `host/owner/name`, as `update --repo` takes it), or `owner/name#<number>`.
- `--to` is a remote of the repository (`origin`, say), a URL, or a local repository's path. A
  relative path is read from the working directory.
- The tree is found through its record, with every check above, and its commit is read from the
  worktree list of the git directory that owns it. Nothing in the tree changes, and no git runs
  in it.
- The git directory that owns it is checked first, as a run checks it: one that holds pr-update's
  clone marker as a clone of the clone directory (`--mirror-dir`, else the one a run would use:
  `PR_UPDATE_MIRROR_DIR`, the machine file's `mirror_dir`, or the default; see the clone
  directory, above), any other as a located checkout's git directory. A tree kept by
  `update --mirror-dir <dir>` needs the same `--mirror-dir <dir>` here. It is not used when it is
  outside that clone directory, when its record spells it through `..`, or when it or its
  `config` belongs to another user or others can write to it, since whoever can write that
  `config` chooses what git runs there. Nothing runs in it then.
- A branch already there is refused, naming the commit it holds. `--force` replaces it with
  `--force-with-lease`, pinned to that commit, so a push that landed in between is not lost.
- Hooks are off in the repository pushed from, as for every git pr-update runs. A local
  repository pushed to runs its own receive hooks (`pre-receive`, `update`, `post-receive`), as a
  server does: git starts its `receive-pack` without the config pr-update passes, and they are
  that repository's own.
- `--json` prints `{ repo, number, worktree, sha, to, branch, replaced }`; `replaced` is the
  commit `--force` replaced, or null.
- Exits 0 when pushed; 1 when the PR has no kept worktree (or its record is refused), its owning
  git directory is not used, the branch is there without `--force`, or the push fails; 2 for a
  `<pr>`, `--branch` or `--to` it cannot read, or a `--branch` under `pr-update/`.

## Seeing a force-push before it happens

`update --apply --confirm-push` stops before each rebase force-push. It prints
the PR, the commits that will be on the branch (`git log
<remote>/<head>..HEAD`), how many commits the push replaces, and `git diff
--stat <remote>/<head> HEAD`, then asks `Force-push to <head>? [y/N]`. Only
`y` or `yes` pushes. Anything else leaves the branch as it was and reports
`push declined`. A prompt that fails (the terminal went away) counts as no and
is not recorded as a failed update. A merge push is a fast-forward and is not
asked about, and a dry run never asks.

The flag needs `--apply` and a terminal on stdin and stderr. A library caller
sets `confirmPush: true` in the args and may supply `Ports.confirmPush` to ask
some other way than the terminal.

## A report a host can read

`update --report <file>` writes the run's result as JSON (the same document
`--json` prints, `schemaVersion` and `kind` included) through a temp file and a
rename, so a reader never sees half of it. Once the command line
parses, any report left by an earlier run is removed first, so a file that is there belongs to this run. It is written
whenever the run produced a result, on a clean exit and on a conflict or failure
alike. Each PR's entry carries its `repo` and `number`, `status`, the `strategy`
that ran, `strategyFallback`, `repaired`, `conflicts` and `localCheckout`, so a
host can act on each outcome without parsing text. When git will not remove the
run's own worktree at the end (a locked one, say), the last PR's entry keeps its
outcome and carries `worktreeLeft` with why; the text adds
`worktree left: <why>`. `skipped` lists the PRs left
alone, each with its `repo`, `number` and `reason`. `notFound` lists the `--pr`
selectors no surveyed PR matched (`#N` or `owner/name#N`). `repos` lists the
repositories surveyed, exactly as `survey` reports them. A run that throws
writes an error report instead (its shape: [Exit codes](#exit-codes)). A run refused before it starts (a
flag that does not parse, a missing tool or no trust) writes none.

There is no interactive checklist. `--confirm-push` is the way to ask before a
force-push.

## Config

The binary reads the `pr_update:` and `code_host:` blocks of `pr-update.yaml`
in the project root, layered under `pr-update.local.yaml` (the gitignored,
per-checkout overlay). It reads no other file, and every other top-level key is
skipped unread. Every key is optional, so `survey` and `update` work with no
config file at all.

| Source | Wins over |
|---|---|
| A CLI flag | everything below |
| `pr-update.local.yaml` | `pr-update.yaml` |
| `pr-update.yaml` | the built-in defaults |

`PR_UPDATE_CONFIG=path/to/file.yaml` replaces that pair with the named file and
its overlay (`file.local.yaml`). A path that does not exist is an error. A key
the blocks do not define, at any depth, and a malformed value both exit `14`.

`pr-update config list|get|set|unset|path|explain|scaffold` reads and edits
those files. They are `@osdlc/cli-tool`'s shared `config` commands, so they
behave as in every tool built on it, `--json` included. `--local` writes the
overlay; the default is `pr-update.yaml` (`--project`). A value is read as
JSON, else as the bare string (`config set strategy merge`,
`config set max_failed_attempts 3`). `set` validates the merged result before
it writes, and keeps comments and layout. Only the result is checked, so `set`
or `unset` can repair a file that is invalid now. A change that would leave the
config invalid is a usage error (exit `2`) and writes nothing. The exception is
`unset` when the config is invalid already: it writes the file and warns about
what is still wrong, so a file with two unknown keys is repaired one key at a time. The write
is a compare-and-swap: when the file changed between the read and the write
(an editor saved it), it is left as it is and the command exits `1` with code
`config-conflict`; run it again. A file
that is not YAML at all, or a `PR_UPDATE_CONFIG` naming a missing file, exits
`14`; `config path` still lists the files. `set` and `unset` take `--dry-run`.
An unknown key exits `2`, except that `unset` removes one that the layer's file
has under `pr_update` or `code_host`. `get` of a key with no value, and `unset` of a key
the file does not set, exit `1`. `config` alone lists. `explain` shows each layer
(default, project, local), the value it sets and which won. A key without a
section prefix means `pr_update.<key>`: `pr-update config set strategy merge`
equals `pr-update config set pr_update.strategy merge`, and every answer
prints the qualified key.

A standalone run also reads `attempts.store` (`file` or `git-ref`, default `file`),
`attempts.ref_prefix` (default `refs/pr-update/`) and `lease.ttl_seconds` (default derived, see
above). A host that embeds the package supplies `Ports.attempts` and `Ports.lease` instead.

These settings are gated: `lockfile_install`, `resolvers[].run`,
`repair.command`, `repair.agent`, `test_command`, a `repair.mode` other than
`headless`, and `verify: detect`. Each makes the tool start a command, or an
agent that can run tools, that the repository chose, or run the agent without
the headless call's isolation. When one is set in the project file, unless
`pr-update.local.yaml` overrides it, `update` exits `21` until you consent. Pass `--trust`
for one run, or run `pr-update trust` once to record the repository (kept under
`~/.local/state/osdlc/pr-update/trusted/` on Linux and macOS, moved by `OSDLC_ROOT`
or `XDG_STATE_HOME`). `trust` is cli-tool's shared command:
`--show` reports the repository's trust, `--list` every trusted repository and
`--untrust` removes the record.

Trust recorded by an earlier release, before the store moved, no longer
counts; see [Upgrading](#upgrading-from-017-or-earlier).

`pr-update trust` keys on the working directory's repository root. Given
`host/owner/name` (`pr-update trust github.com/acme/api`), it records that
repository instead, for a run that reaches it through a clone rather than a
checkout of yours. Name the host without a port and the repository without
`.git`: a `--repo ghe.example:8443/acme/api` is trusted by
`pr-update trust ghe.example/acme/api`. So there is one grant per host name,
whatever the port: trust-repo's repository keys hold no `:`, which keeps them
apart from a Windows path such as `C:\x`, and a clone's folders name the host
without its port too, since a Windows folder name cannot hold a `:`. `--show` and `--untrust` take the same form;
`--list` takes none. A checkout found under your roots is trusted by its path, like the
project root; a grant by name does not cover it.

Every `--repo` target passes this gate before `update` runs a command in it
(`lockfile_install`, `resolvers`, a `verify` other than `none`, `repair.command`
or `repair.agent`, from any config layer or flag). An untrusted target is
skipped, not refused: the run exits `21` only for the project root.

The gate is asked before `update` clones or fetches the target, so an
untrusted target costs no download. When the run writes (`--apply`) and has a
terminal, `update` asks about an untrusted target there. Yes records the
grant, as `pr-update trust` does, and the run goes on with the target; no, the
default, skips it. Like the question about cloning, it is written to stderr
and read from stdin, so it is asked under `--json` too when both are a
terminal. Without a terminal it is skipped without asking. A rehearsal never
asks: it reports the target `untrusted:`. Under `checkout: local` a target with
no checkout is not asked about, since it is never cloned: it is skipped for
that. Two flags answer
ahead of time: `--trust` is yes for this run only and saves nothing;
`--no-trust` is no, and asks nothing. Since the gate runs before the PRs are
selected, you may be asked about a repository that turns out to have no PR to
update. An untrusted target is not touched at all: its kept worktrees stay,
under `--discard-kept` too.

### The machine file

What a repository may not decide, because it is about this machine, lives in
pr-update's machine file, not in `pr-update.yaml`:
`~/.config/osdlc/pr-update/config.yaml` on Linux and macOS (`OSDLC_ROOT` or
`XDG_CONFIG_HOME` moves it with the rest of the osdlc directories, and
`PR_UPDATE_MACHINE_CONFIG`, an absolute path, names the file itself). It is
for the managed clones of targets with no checkout on the machine (see
[A target with no checkout](#a-target-with-no-checkout-the-managed-clone)).
`pr-update mirror enable` and `pr-update mirror disable` write it
([The `mirror` commands](#the-mirror-commands)).

| Key | Meaning |
|---|---|
| `checkout: local \| mirror` | `local` never clones: a target with no checkout is skipped. `mirror` clones it. Unset until you answer |
| `mirror_dir: <path>` | Where clones go: an absolute path, or one starting `~/`. Default `repos/` in pr-update's cache directory |
| `mirror_max_age_days: <n>` | A clone unused this long is removed by `mirror prune` and at the end of an `update --apply` that used the cache. Default 30; `0` turns that off (dead runs' worktrees are still removed) |

An unknown key, a bad value or a YAML error there is reported, when a run
reads the file, with the file's path, and skipped. While the file holds a bad
value or a YAML error, a prune removes no clone for its age, since the age in
it is not known ([Cleaning up](#cleaning-up-mirror-list-and-mirror-prune)). A file pr-update cannot
write an answer into, because it is not valid YAML or its top level is not a
map of keys, makes `update --apply` exit `14` before it asks the clone
question, and `mirror enable` and `mirror disable` exit `14` too; the file is
left as it is. None of these keys is accepted in `pr-update.yaml`, its `.local`
overlay or a host's `pr_update:` block: there they are unknown keys (exit
`14`), so a cloned repository cannot choose where the tool writes on your
disk.

Only one of `repair.command` and `repair.agent` may be set, checked on the
merged config. A `pr-update.local.yaml` that wants an agent where the project
file names a command must also set `command: null`, or the merged config names
both and is refused.

### Caller-named config

The engine's loader takes the file name and the env variable from its caller.
The binary passes `{ name: 'pr-update.yaml', envVar: 'PR_UPDATE_CONFIG' }`. A
host that keeps these blocks inside its own config file passes that file's
`ConfigFileSpec` to `loadConfigLayers(file, projectRoot)` and gets the same
schema, defaults and layering, or hands it to `main(argv, ctx, { configFile })`
to run the whole binary against it. A host may also mount `prUpdateSection` in
its own section list, or build a `PrUpdateConfig` from whatever config format
it already has. Nothing here requires a config file.

## The `Ports` a host supplies

Four things this package does not know for itself, two optional extra
conflict resolvers, an optional record of failed updates and lock, and an
optional push confirmation:

| Port | What it answers |
|---|---|
| `locate(repo, target?)` | Where `owner/name` (lower-cased; `target` adds the host) is checked out on this machine: a path, read through the run's `--remote`, or `{ path, source, remote, others? }`, read through `remote`; `null` for none. `source` is `located` for a checkout of the person's, fetched without pruning and trusted by its path, or `clone` for a clone the host keeps for the run, fetched with `--prune` and trusted by `host/owner/name`. A bare path counts as `located`. `others` lists the repository's other checkouts, which the `unpushed_local` guard also reads. Asked once per target per run |
| `targetHome(target)` | Where each repository the run updates, the project root (`source: 'root'`) included, keeps what the run makes for it, outside its checkout: `worktrees`, its run worktrees (a failed PR's kept tree stays among them); `kept`, the records of its kept trees, `<number>.json` each; optionally `worktreesRoot`, the folder of the host's own that holds `worktrees` (a kept tree is removed only when the folders from there down pass the folder rule); and its failed-update record and lease. For the project root, `Ports.attempts` and `Ports.lease` win where set |
| `runVerb(verb, cwd)` | Run one shell verb, for resolvers and verify. A result, or a promise of one (see [Keeping the event loop free](#keeping-the-event-loop-free)) |
| `resolveVerifyVerbs({ which, trust, repo, checkout })` | The trust-gated verb list `verify: check` or `verify: test` runs before a push, asked once per repository |
| `generators` (optional) | In-process rebuild steps, each with `claims(path)` and `run(worktree)`, which may return a promise |
| `repair(req)` (optional) | The last step, async: edit the worktree to fix a `conflict` or `verify-failed` |
| `attempts` (optional) | The project root's failed-update record: `get(key)`, `recordFailure(key, reason)`, `clear(repo, head, base)`, and optionally `prune()`. An error from it ends the run |
| `lease` (optional) | The project root's lock: `acquire({ head, pr })` returns `{ ok: true, release }` or `{ ok: false, holder }`; taken around each PR's update in an `--apply` run. An error from it ends the run |
| `confirmPush(preview)` (optional) | Under `confirmPush: true`, whether to make one rebase force-push; the terminal prompt when absent |

`standalonePorts(cfg, projectRoot)` gives a `pr-update` CLI run defaults for the four required ports
(locate, targetHome, runVerb, resolveVerifyVerbs) and for repair, attempts and lease.
Its `locate` finds a checkout under the `repositories.yaml` roots as above, scanning them once for
the ports object, so make one per run. It builds `repair` from `repair.agent` or `repair.command`.
Its `targetHome` puts every repository, the project root included, in pr-update's directories, as
under [A checkout found on this machine](#a-checkout-found-on-this-machine), with attempts in
`attempts/<host>/<owner>/<name>/` in the state directory (`fileAttemptStore`). With
`attempts.store: git-ref` the project root's record and lease are refs on the `--remote`
(`refAttemptStore`, `refBranchLease`), as `Ports.attempts` and `Ports.lease`, and every other
target's are refs on its own `origin`. It answers `verify: test` with
`test_command`, and refuses `verify: check`. A standalone run has no host registry to look up
`check` in, so set `verify: 'none'`, or embed this package as a library and supply real ports.

`standaloneTargetHome(cfg, { env, git })` is the `targetHome` of `standalonePorts` alone, for a
host that supplies its own `locate` and the rest. With it, each repository's run worktrees, kept
trees and records go where `pr-update` itself puts them, so `pr-update kept push` finds a kept
tree a host's run left, and a kept tree is removed only when the folders from pr-update's
`worktrees/` down pass the folder rule. It reads only `attempts`, `lease` and
`repair.timeout_seconds` from `cfg`, each with its default when left out (a `PrUpdateConfig` with
no `attempts` gets the file store); the directories and the home directory from `env`; and uses
`git` as the runner for a target's `git-ref` record and lease. With `git-ref`, the project
root's home names no record or lease, as above, so the host supplies `Ports.attempts` and
`Ports.lease`, or the project root has none. `standalonePorts` builds its own `targetHome` with it.

`runUpdate` updates every target with a checkout, not only the project root. Before it clones or
fetches any target other than the project root, it asks `UpdateEnv.targetTrust(target)` about
each one, one at a time, whether or not it has a PR to update. `target` is a `TrustTarget`: the
repository and the checkout that would serve it. A GitHub target with no checkout yet, asked
about only when the run has `clones`, has `path` and `source` null. For a host that supplies its
own `targetTrust` this is a breaking change from 0.18: a gate written for a `TargetCheckout` no
longer fits, and must accept a `TrustTarget` and handle a null `path` and `source`. The gate gives null to go
on, or the reason to skip the target, which is then never cloned or fetched. Without `targetTrust` no target is checked: each may run its commands,
and the host's own trust rules apply only through `Ports.resolveVerifyVerbs`.
`commandRepair(command, timeoutSeconds)` and `agentRepair(agent, options)` are the command and
agent repairs, for a host that does its own trust check. `planRepair` shows the call a preset would
make without running it.

### Keeping the event loop free

A host with work of its own on the event loop, such as a timer that renews a lock or a second
`runUpdate`, can keep it running while PRs are updated:

```ts
import { spawnRunnerAsync } from "@osdlc/command-seam";

await runUpdate(args, {
  ...env,
  gitAsync: spawnRunnerAsync("git", { absolutePathOnly: true }),
});
```

- `UpdateEnv.gitAsync` runs the git steps of each PR: the run worktree, checkout, rebase or
  merge, commit and push. Without it they run through `git` and block, so a host's own `git`
  runner is never bypassed.
- `runVerb` and a generator's `run` may return a promise. `standalonePorts`' `runVerb` does. One
  of your own should unset the variables that pick a repository, such as `GIT_DIR`, as it does.
- `locate` may return one too, for `runUpdate` only (`UpdatePorts`): `runSurvey` returns its
  report, not a promise.

Then `runUpdate` calls on different repositories overlap under `Promise.all`, and `jobs` in one
call does the same. Two calls on one repository at once are not supported this way: the second can
wait, blocking, for a clone lock the first holds. What still blocks: the survey, its fetches and
the making of clones included; the attempt record and the lease; and keeping or removing a
worktree. A host whose lock must outlast a long survey should allow for that.

## Code hosts

`survey` and `update` list PRs through the `CodeHost` port
(`@osdlc/code-host`, `listPrDetails`), so no GitHub client is imported
here. The `pr-update` binary picks the host with `selectCodeHost`. A
`github.com` remote, or a repository with no `origin`, uses GitHub over `gh`.
Any other remote is taken as a self-hosted Forgejo, over `curl`, with the token
in `FORGEJO_TOKEN`. `code_host.override: github` or `forgejo` in the config
forces the choice, for example for a GitHub Enterprise host. The token's
variable name is not configurable here. It is always `FORGEJO_TOKEN`.

`--remote` (default `origin`) names the remote whose URL gives the repository,
the one fetched, the one whose remote-tracking refs (`<remote>/<branch>`) drift
and conflicts are measured against, and, for `update`, the one pushed to. On
GitHub, its repository's PRs are the ones listed; on Forgejo, `origin`'s are. It
does not change which code host is chosen: that always reads `origin`. A
`--repo` target is listed by its host instead (see
[Other repositories](#other-repositories---repo)).

A host that embeds the engine as a library supplies `SurveyEnv.codeHost`, and
none of this applies to it. When `SurveyEnv.codeHost` is absent, the library
uses GitHub over `gh`. It does not read the remote, so an embedding that never
named a host never starts talking to Forgejo. `selectedCodeHostFor` is the
CLI's factory, if a library caller wants the same choice.

Whatever the host, a listing it could not complete (not signed in, no
network, a refused token) makes `runSurvey` throw a `FailureError` from
`@osdlc/result`. It carries the code host's `CodeHostFailure` (its `kind`,
`message` and `hint`). It is never an empty list. The CLI prints it as
`pr-update: <message> <hint>` and exits with the code for its kind. A host
that cannot be built throws the same way, from `selectedCodeHostFor`.

With several `--repo` targets, one repository that cannot be listed does not
abort the others. Every repository is surveyed. The failed one is recorded on
its `repos` entry (`failure: { kind, message, hint }`, and no PRs) in both
`survey` and `update` output, and printed on stderr as
`pr-update: <repo>: <message> <hint>`. The run then exits with the code of the
first failure (a later one with a different code is printed but does not
change it). With a single repository the failure is thrown.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Clean run (`survey` when every PR listing worked; `update` when no PR ended `conflict` or `failed`) |
| `1` | Something went wrong that no other code names, for example: the run finished but a PR ended `conflict` or `failed`; `mirror prune` could not remove or read something; `kept push` found no kept worktree, would not use the git directory that owns it, met a branch already there without `--force`, or could not push; `config set` lost a race with another write; `PR_UPDATE_MACHINE_CONFIG` is not absolute; or an unexpected error |
| `2` | The command cannot run as typed, for example: a malformed flag, `--repo` or `--pr`, a `kept push` `<pr>`, `--branch` or `--to` it cannot read, a `--branch` with no open PR, a `--pr owner/name#N` for a repository outside the run, one `owner/name` on two hosts, an unusable clone directory, an `update --apply` that must ask whether to clone and has no terminal, or a `GIT_DIR` or `GIT_WORK_TREE` that names another repository than the directory's own |
| `14` | A config file is invalid or unreadable, or the machine file cannot take an answer about cloning (not valid YAML, or not a map), in `update --apply`, `mirror enable` or `mirror disable` |
| `21` | `update` refused for want of trust in the project root. An untrusted `--repo` target is skipped instead |
| `22` | A tool the run needs is not installed: `git`, and `gh` (GitHub) or `curl` (Forgejo) |
| `23` | The code host refused the caller or answered unusably: not signed in, no `FORGEJO_TOKEN` or a refused one, no such repository, an HTTP error |
| `24` | There is no repository to work on: no readable git remote, one that names no repository, or not a git checkout (pass `--remote` or `--repo`) |
| `25` | The code host could not be reached, timed out or rate-limited the caller; try again later |
| `128+N` | `update` was stopped by signal N (`130` for Ctrl-C, `143` for `SIGTERM`). What is under way gets up to 5 seconds to clean up; a second signal while the agent is still being killed does not shorten that, and a later one ends pr-update at once. A run cut off there can leave a worktree, which the next run clears, and a verify or push still running, unless the signal reached it too, as Ctrl-C in a terminal does. It runs no end-of-run prune |

A `survey` whose PR listing failed exits with that failure's code, such as
`23`. With several repositories it reports the others first, and the first
failure's code wins.

`22` to `25` are not pr-update's own. They are the failure codes every tool
built on `@osdlc/cli-tool` shares (`EXIT_FAILURE`), so a script that handles one
handles the others. `21` is this tool's. Any other failure of a tool the run
shells out to is an ordinary `1`.

With `update --report`, a run that failed before it had a result writes
`{ "error": "<message and hint>", "failure": { "kind", "message", "hint" } }`
(`failure` only for a classified failure; `hint` only when there is one). A
refusal before the run starts (a missing tool, a missing remote, no trust)
writes no report.

## When not to use

- You want a hosted bot that keeps PRs current without a machine of yours
  running: use Kodiak or Mergify.
- You only need to update one PR by hand: GitHub's "Update branch" button or
  `git rebase` does it.
- You manage a stack you author yourself and want a branch-stack workflow
  end to end: use Graphite or git-town.
- Your host is neither GitHub nor Forgejo and you do not supply a `CodeHost`
  adapter: there is nothing to list PRs with.

## Prior art

From the author's knowledge, read on 2026-10-20 and not re-checked against
current docs. The design record,
[D-0001](docs/planning/decisions/D-0001-engine-hosts-and-one-judgement-seam.md), has the
full table.

- GitHub "Update branch" merges or rebases the base into one PR from the web
  UI. This package borrows the two strategies, and adds conflict resolution and
  stacks.
- Kodiak and Mergify keep PRs current with their base through a hosted bot and
  a merge queue. This package borrows "update only what is behind, in order"
  and runs locally instead.
- Renovate rebases its own PRs and regenerates lockfiles by re-running the
  package manager. The lockfile rule and `resolvers` follow that: a derived
  file is regenerated, not merged.
- `git rerere` replays a recorded resolution. It is the first resolver, used in a
  managed clone within one run.
- Graphite `gt restack` and git-town `sync` restack a branch stack parent
  first. The stack order, blocked children and `--restack`
  (`rebase --onto` the parent's new head) follow the same idea. See
  [D-0002](docs/planning/decisions/D-0002-restack-a-whole-stack-in-one-run.md).

## Running from a checkout

To try a change to pr-update with the `pr-update` already on your PATH, link a
checkout of this package:

```sh
pr-update dev link ~/src/osdlc/packages/ts/pr-update   # every `pr-update` now runs that checkout
pr-update dev status                             # which code runs, and why
pr-update dev off                                # back to the installed copy
```

`PR_UPDATE_HOME=<checkout> pr-update …` does the same for one run. The checkout runs
from source under Bun, so it needs `bun` on PATH and the checkout's
dependencies installed and built. The installed copy says which checkout it
hands off to on stderr; `PR_UPDATE_QUIET=1` silences that line.

[docs/guide/architecture.md](docs/guide/architecture.md) follows one run through the code,
with the file and line of each step, and lists the known problems.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
