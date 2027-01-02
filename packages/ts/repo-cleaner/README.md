# @osdlc/repo-cleaner

What has been merged into the default branch, and what can go away.

repo-cleaner finds the worktrees, local branches and remote branches whose
work has landed, and deletes them safely. It judges each one `delete`,
`review`, `keep` or `blocked`, with the evidence behind the verdict, the risks
deleting it carries, and the literal command that would delete it.

It works in three phases, and runs nothing until one is named:

| Phase | Command | What it does | Deletes? |
|---|---|---|---|
| **status** | `repo-cleaner status` | Looks: every row with its verdict, the reason, and the git command that would delete it | Never |
| **plan** | `repo-cleaner plan -o <file>` | Saves what status found: each row with its fingerprint, and the options it ran with | Never |
| **clean** | `repo-cleaner clean`, or `clean --plan <file>` | Checks each row again, shows the steps, asks, and deletes what it may | Yes |

By default it looks at your own machine only: worktrees and local branches,
nothing fetched, no pull-request lookup, judged against the `origin/<default>`
you last fetched (the header says `not fetched`). `--remote` judges a remote's
branches too: it fetches the remote first and asks GitHub or GitLab about pull
requests. Remote branches are shared and often number in the hundreds, so
they make a look much slower.

```console
$ repo-cleaner status --all
/Users/me/work/api  (acme/api, default main, origin)
  branch    fix/login-redirect         delete   PR #412 merged
            git update-ref -d refs/heads/fix/login-redirect 3f9c2e1d8b7a6c5d4e3f2a1b0c9d8e7f6a5b4c3d
  branch    spike/cache                review   mixed or absent signals; needs --allow abandon-unmerged (drops 2 commits)
            git update-ref -d refs/heads/spike/cache 9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b
  worktree  /Users/me/work/wt/412      delete   clean; PR #412 merged
            git -C /Users/me/work/api worktree remove /Users/me/work/wt/412
  remote    origin/fix/login-redirect  delete   PR #412 merged (auto-delete didn't fire)
            git push --force-with-lease=refs/heads/fix/login-redirect:3f9c2e1d8b7a6c5d4e3f2a1b0c9d8e7f6a5b4c3d origin :refs/heads/fix/login-redirect

3 to delete, 1 to review, across 1 repository.
```

The words it uses (phases, rows, verdicts, risks, scope, landed) are defined
in [the terms](docs/planning/terms.md), and the design is
[D-4CE9](docs/planning/decisions/D-4CE9-the-cli-by-use-case.md).

On a terminal, the report and the preview are colored: red for a delete,
blue for a prune, yellow for a review, a blocked or a skipped row, green for a
keep. `NO_COLOR` turns this off; a pipe or a file gets no color unless
`FORCE_COLOR` asks for it. A long sweep step draws a progress bar on stderr,
and `clean` draws its steps as a list that updates in place, with a bar for the
whole run underneath:

```text
  ██████████ ✓ prune   worktree:/Users/me/work/wt/old
  █████░░░░░ › delete  branch:feat/a
  ░░░░░░░░░░   delete  branch:feat/b
  ░░░░░░░░░░   delete  remote:origin/feat/b
  ████████░░░░░░░░░░░░░░░░░░░░░░ 1/4
```

A list taller than the terminal scrolls to keep the running step in view, and
a failed step's error is printed in full under the list.

Where stderr is not a terminal (a file, CI, an agent), the progress is plain
lines instead: one as the sweep starts each repository, and one for each step
in it. A long silence then points at the step and the repository it waits on.
`--no-progress` turns both off.

```console
$ repo-cleaner status --all ~/work 2>progress.log
$ cat progress.log
repo-cleaner: finding repositories
[1/2] reading the repository · ~/work/api
[1/2] fetching · ~/work/api
[1/2] checking worktrees · ~/work/api
…
[2/2] reading the repository · ~/work/web
[2/2] fetching · ~/work/web
```

## Install

```sh
npm install @osdlc/repo-cleaner
```

ESM only. Compiled JavaScript with type declarations, for Node 22 or newer.

For the command, install it globally:

```sh
npm install -g @osdlc/repo-cleaner
```

If the shell then says `Unknown command` or `command not found`, npm put the
command in a directory that is not on `PATH`. `npm prefix -g` prints where
it went; the command is in its `bin`. This is common with a Node version
manager (proto, nvm, fnm, volta): each Node version has its own global
directory, and a shell setup that names one version's `bin` directly misses
the others. Let the manager set `PATH` instead. In fish, with proto:

```fish
# ~/.config/fish/config.fish, in place of a fish_add_path …/node/<version>/bin line
proto activate fish | source
```

nvm users in fish can use a fish port such as `nvm.fish`; fnm has
`fnm env --use-on-cd --shell fish | source`. Then open a new shell and check
with `type repo-cleaner`.

An installed copy says when a newer one is published. `repo-cleaner
--version` names the latest version and the command that installs it, and a
run on a terminal ends with one line on stderr, at most once a day, when the
copy is a minor version or more behind. Nothing is printed under `CI`, with
`OSDLC_NO_UPDATE_CHECK=1`, or with `--format json`. See `@osdlc/cli-tool`'s "Saying
when a newer version is published".


## Recipes

Each recipe is something a person would say, the command, and what happens.
Every command here runs in `tests/recipes.test.ts`, so a recipe that stops
working fails the build.

### Starting out

**"What is this, and how do I use it?"**

```console
$ repo-cleaner
```

Explains the phases and exits 2: nothing ran. `repo-cleaner --help` lists the
phases and exits 0; `repo-cleaner <phase> --help` shows a phase's options, and
`--help --extended` the full reference, with what each exit code means.

### Looking

**"What can I clean up here?"**

```console
$ repo-cleaner status
```

This repository's worktrees and local branches, each with a verdict, the
reason and the exact git command that would delete it. Run from anywhere
inside the checkout. Nothing is fetched, but the default remote's pull
requests are looked up when its CLI (`gh`, or `glab` for GitLab) is installed
and signed in: a branch squash-merged on GitHub is `delete` with "PR #7
merged", and one with an open PR is `keep`. The line under the report says
what was looked up and what was not. A remote on github.com or gitlab.com is
asked; any other host only when `gh` or `glab` is signed in to it by that
name, so a Bitbucket or Gitea remote is not sent to GitHub. Each host's CLI is
probed once per sweep. The listing goes through `gh api graphql`, up to 100
pull requests a call, so a small repository costs three calls: its open pull
requests, its newest of any state, and whether it is a fork. A busy one costs
one more for each further hundred, and a fork's parent is listed too. A branch
or worktree that is still undecided costs one call more, to ask which pull
request holds its tip commit, up to 50 in one repository ([Finding a branch's
pull request](#finding-a-branchs-pull-request)). A probe
that does not answer in 15 seconds, or a listing call in 60, is stopped, and
the lookup counts as one that failed.

**"…without asking GitHub."**

```console
$ repo-cleaner status --provider none
```

No pull request is looked up, and rows are judged on git alone, so a
squash-merged branch whose patch git cannot match on `main` is `review`. With
`gh` missing or signed out, a local sweep judges the same way and says so
once, in the line under the report. `--fetch` fetches the default remote
first; nothing else does in a local sweep. `--provider github` asks `gh` for a
host `auto` passes over, such as an SSH alias (`git@github-work:acme/app.git`).

**"…and on the remote too."**

```console
$ repo-cleaner status --remote
$ repo-cleaner status --all
```

`--remote` is the default remote's branches (usually `origin`); `--all` is
local and the default remote's branches. Each fetches the remote first and
looks up pull requests, because a remote branch can only be judged against
the remote as it is now.

**"Across every project I have."**

```console
$ repo-cleaner status ~/Developer
```

A directory that is not a checkout is searched for checkouts. Every phase
takes the same targets; see [Targets](#targets).

**"Do I have the same project checked out twice?"**

```console
$ repo-cleaner status --all ~/Developer
Duplicate checkouts
  acme/app (renamed from acme/old-app)
    /Users/me/Developer/app
    /Users/me/Developer/old-app
```

Two main checkouts of one repository are listed first, under "Duplicate
checkouts". A checkout is matched by the repository its default remote's URL
names: the host, the port and the whole path. Case is ignored only on a host
known to be GitHub or GitLab. With remote rows (`--remote`, `--all`) and the
provider signed in, the provider is asked for the repository's current name
(`gh api repos/<owner>/<name>`), so a checkout whose remote still uses a
repository's old name is matched with one that uses the new name;
`renamedFrom` in `--format json` lists the old names. An answer from another
host than the URL's counts only for an SSH alias that `ssh -G` maps to that
host, so `codeberg.org/acme/app` is never taken for `github.com/acme/app`. A
name the provider cannot give is noted, and that checkout is matched by its
URL, as is one whose URL has a port of its own. Without remote rows, or with
`--provider none`, the URL is the key, and an old and a new name are two
repositories.

Each distinct name is asked for once. Where a remote's pull requests are
listed, the listing makes the same call anyway, so `--all` adds none. A remote
whose pull requests are not listed costs one call more: the default remote
under `--remote=<name>`, the `--against` remote, or a later checkout's remote
when only remote branches are swept.

A repository's remote branches are judged once in a sweep, in the first of
its checkouts by path, and by the first of its remotes there when two name
it. The others list no rows for that remote and say where they were judged:

```text
/Users/me/Developer/old-app  (acme/old-app, default main, origin)
  note: Remote branches of `origin` are judged in /Users/me/Developer/app, a checkout of the same repository.
```

So the totals count each remote branch once, and `clean --all` over the same
directory deletes each once. The checkouts with local rows still fetch every
remote they would alone, so a worktree gets the same verdict either way. A
remote row's `hasLocal` says whether the checkout that judged it has a local
branch of that name.

The first checkout decides by its path, not by what it knows. A single-branch
clone, one whose `refs/remotes/origin/HEAD` names an old default branch, or,
with `--mine`, one with another `user.email` can give a remote branch a
different verdict than the next checkout would, or not show it. Sweep the
checkout you trust on its own (`repo-cleaner status --remote <path>`) to have
it judge them. With `--offline` every checkout lists its own remote-tracking
refs, which can be missing or older in another, so there a branch can be
listed, and counted, more than once; `clean` still deletes it once.

**"Which worktrees take the most disk?"**

```console
$ repo-cleaner status --worktrees --sizes
```

Reads each worktree's size with `du -sk` (disk usage, not apparent size),
lists rows largest first within each verdict, and ends the totals line with
what the `delete` and `review` rows would free; `--format json` has each size
as `evidence.sizeBytes` and the totals as `reclaimableBytes`. Slower: it reads
every file under every worktree. A worktree whose `du` fails or runs past 60 s
shows `?` (`sizeBytes: null`) and keeps its verdict; the totals line counts
those `delete` and `review` ones as "not measured", so its bytes read as lower
bounds, and a `du` that hit an unreadable file still gives its total, also a
lower bound. Branch and remote rows have no size. Only `status` takes
`--sizes`; `plan` and `clean` refuse it, and `clean` measures each worktree
it removes without being asked.

### Cleaning

**"Just clean it up."** Immediate, still safe:

```console
$ repo-cleaner clean -y
```

Deletes every local row judged `delete`, without asking. `review`, `keep` and
`blocked` rows are never touched. Before each delete it checks the row again
and deletes only the commit it saw.

**"Clean, but show me first."**

```console
$ repo-cleaner clean
```

Shows the steps and asks:

```text
/Users/me/work/api
  prune   worktree:/Users/me/work/wt/old
          git -C /Users/me/work/api worktree remove /Users/me/work/wt/old
  delete  branch:fix/login-redirect
          git update-ref -d refs/heads/fix/login-redirect 3f9c2e1d…
  skip    worktree:/Users/me/work/wt/spike
          needs-pick: review: clean but no clear disposability signal; pick it to run it

would delete: 1 local branch, 1 stale worktree pruned
skipped 1, not deleted: 1 needs-pick (name with --pick)
Delete 2 items? [y/N]
```

`clean` throws away anything typed while the sweep ran, so a key pressed
early cannot answer the question, and says so when it did. Once it has run,
it reports the disk space the removed worktrees freed (`freed: 4.2 GB (2
worktrees)`), each measured with `du` just before it was removed.

With no terminal to ask on (a script, an agent), it refuses unless `-y` is
given.

**"Only local", "only the remote", "both".**

```console
$ repo-cleaner clean --local -y
$ repo-cleaner clean --remote -y
$ repo-cleaner clean --all -y
```

`--local` (the default) is worktrees and local branches; `--remote` the
default remote's branches only; `--all` both. Narrower: `--worktrees`,
`--branches`. Scope flags add up: `--worktrees --remote` is worktrees and the
default remote's branches.

**"I just merged my PR: clean up that branch everywhere."**

```console
$ repo-cleaner clean --branch feat/login --all -y
$ repo-cleaner clean --branch HEAD --all -y
```

Its worktree, its local branch and its remote branch, each if it is `delete`.
`HEAD` is the branch checked out here.

**"What exactly would it do?"**

```console
$ repo-cleaner clean --all --dry-run
```

The same checks and the same step list as a real run; deletes nothing.

### Choosing remotes

**"Clean a remote other than origin."**

```console
$ repo-cleaner clean --remote=upstream -y
$ repo-cleaner clean --remote --remote=upstream -y
$ repo-cleaner clean --local --remote=upstream -y
```

A bare `--remote` is the default remote: `origin` if there is one, else the
remote the default branch tracks, else the only remote; with several remotes
and none of those, it is refused and asks for a name. Another remote is named
with `=`, and `--remote` is repeatable. `--all` with `--remote=<name>` is
refused: write `--local --remote=<name>`.

`--remote upstream`, with a space, reads `upstream` as a target. When no
directory of that name exists but a remote does, it is refused (exit 2) with
the fix: `upstream is a remote, not a directory: write --remote=upstream`.

**"Clean my fork's branches that landed upstream."**

```console
$ repo-cleaner clean --remote --against upstream -y
```

Here `origin`, the default remote, is your fork, and `upstream` the original
project. Without `--against`, each remote's branches are judged against that
remote's own default branch, and your fork's `main` is usually stale, so
merged work would look unmerged. `--against upstream` judges every row
against `upstream/main` instead; the fork's own `main` is still kept.

A pull request belongs to the repository it targets, so the PRs opened from a
fork live in its parent. For a fork on GitHub, the parent's pull requests
whose head repository is the fork are listed too: an open one keeps the
branch, one merged at the branch's exact commit proves it landed on
`upstream/main`, and with none the branch is judged on git evidence, with no
`confirm-open-pr`. A parent listing that fails or reaches its cap keeps that
gate. A merged pull request counts only for the repository it was merged in:
one merged into your fork's own `main` says nothing about `upstream/main`, and
without `--against` one merged in the parent says nothing about your fork's
`main`.

**"Every remote."**

```console
$ repo-cleaner status --remote='*'
```

Every configured remote, each fetched, and each remote's branches judged
against its own default branch. Where remotes are separate homes (a GitHub
`origin` and a company GitLab `internal`, each merging its own branches), a
branch merged into `internal/main` is `delete` without any flag.

**"Only my own remote branches."**

```console
$ repo-cleaner status --remote --mine
$ repo-cleaner clean --remote --mine -y
$ repo-cleaner clean --remote --author alice --author bob@example.com -y
```

In a shared repository most remote branches are other people's. `--mine`
keeps only the remote branches that are yours, which is either of:

- a branch whose pull request your signed-in `gh` or `glab` account opened;
- a branch whose tip commit you authored or committed. Your emails are
  `git config user.email` and the ones the forge lists for the account: on
  GitHub the public one, the verified ones when the token has the `user:email`
  scope, and the two `users.noreply` addresses of the host that answered.

`--author <login|email>` does the same for someone else, such as a lead
cleaning up after a team. A value with an `@` is an email, any other a login.
It is repeatable, and with `--mine` keeps theirs and yours. A login is
compared with the pull request's author, and an email with the tip's author
and committer, so `--author alice --author bob@example.com` keeps a branch
whose PR alice opened and one whose tip bob wrote.

Nothing whose owner cannot be told is hidden. A branch with no pull request
author to compare when no email is known, or whose tip is not in the clone
(a single-branch clone, a narrowed refspec), is shown, with a note on the row
and one on the repository saying how many and why. Local rows are not
filtered, and each remote's default branch is still shown.

A branch is judged by author before it is classified, so one left out costs no
landing check, and a host's `annotate` never sees it.

The remote branches left out are counted, not dropped silently: the totals end
with `1,640 remote branches by others not shown.`, and `--format json` has
`othersLeftOut` per repository and for the sweep. The sweep's options, and so
a plan, record `mine` and `authors`. When `--mine` cannot read the signed-in
account (no provider, or the CLI is missing or signed out), one note says so
for the sweep, and those branches count as yours by email alone. `clean`
deletes only the rows the filter kept, and a plan holds only those.

### Deciding the unclear ones

**"Let me choose."**

```console
$ repo-cleaner clean -i
```

A checklist of the rows: `delete` rows ticked, `review` rows not, `keep` and
`blocked` rows shown but not selectable. Type item numbers or ranges to
toggle them, and Enter to accept. Ticking a row with a risk asks for the risk
by name. Needs a terminal.

**"Delete this one too; I've checked it."**

```console
$ repo-cleaner clean --pick feat/spike -y
$ repo-cleaner clean --pick feat/spike --allow abandon-unmerged -y
```

A `review` row runs only when picked. A row that would lose something
carries a named risk, and is skipped until that risk is allowed; see
[Pick and spare](#pick-and-spare) and [Rows, verdicts and
risks](#rows-verdicts-and-risks).

**"Delete the old branches I never came back to."**

```console
$ repo-cleaner clean --pick-review-older-than 30d --archive --allow discard-archived --dry-run
$ repo-cleaner clean --pick-review-older-than 30d --archive --allow discard-archived -y
```

Picks every `review` local branch not committed to or moved for 30 days, and
pushes its work to an archive branch on the default remote before deleting
it. Read the dry run first: `--allow <risk>` covers **every** row of the run,
not only the old branches, so a recent row judged `delete` that carries the
risk goes too. To accept a risk for one row, name it: `--allow
abandon-unmerged=feat/spike`. A branch whose pull requests could not be
checked is skipped.

Without `--archive` (`--allow abandon-unmerged` instead), a deleted branch's
commits may be gone for good at the next `git gc`, which git also runs by
itself. `--receipt <file>` records each deleted branch's sha, which brings it
back until then: `git branch <name> <sha>`. See [Pick by age](#pick-by-age).

**"Never touch these."**

```console
$ repo-cleaner clean --all --spare 'release/*' --spare staging -y
```

`--spare` takes a row or a glob.

**"Delete it, but keep a copy of the unfinished work."**

```console
$ repo-cleaner clean --pick feat/spike --archive --allow discard-archived -y
```

Before deleting, pushes the row's unlanded commits and uncommitted files to an
archive branch on the default remote, checks it is there, then deletes; see
[Archive before delete](#archive-before-delete).

### Working with others and with machines

**"Plan now, clean later, or hand it to someone."**

```console
$ repo-cleaner plan --all -o plan.json
$ repo-cleaner clean --plan plan.json -y
```

The plan records each row's evidence. `clean --plan` checks every row again
against the repository as it is then, and drops any that changed. The plan
fixes what is cleaned, so targets and scope flags are refused with `--plan`;
`--pick`, `--spare` and `--allow` still choose among its rows. `--plan -`
reads the plan from stdin. The receipt is written beside the plan file. See
[Plan and clean](#plan-and-clean).

**"An agent or a script needs to read it."**

```console
$ repo-cleaner status --format json
$ repo-cleaner clean --all -y --format json
```

No prompts without a terminal, a JSON report or receipt on stdout, and
[exit codes](#exit-codes) that say what happened.

**"No network."**

```console
$ repo-cleaner status --provider none
$ repo-cleaner status --all --offline --provider none
```

The first judges worktrees and local branches on git alone. The second also
judges remote branches from the remote-tracking refs on disk. Without
`--provider none`, pull requests are still looked up. `clean` still
asks the remote before deleting a remote branch, and refuses if it cannot. See
[`--offline` reads what is already on disk](#--offline-reads-what-is-already-on-disk).

**"A remote I have no checkout of."**

```console
$ repo-cleaner clean https://github.com/acme/app.git --dry-run
```

Remote branches only, through a clone kept in a cache; see [A remote with no
checkout](#a-remote-with-no-checkout).

## The grammar

```text
repo-cleaner                                                       explain the phases; run nothing
repo-cleaner status  [target...] [what] [how sure] [output]        look
repo-cleaner plan    [target...] [what] [how sure] -o <file>       save a plan
repo-cleaner clean   [target...] [what] [how sure] [which] [go]    delete
repo-cleaner clean   --plan <file|-> [which] [go]                  delete what a plan saved
repo-cleaner cache   [list | remove <url>... | remove --all]       the clone cache
repo-cleaner help    [phase] [--all] [--json]                      help, as text or JSON
repo-cleaner schema  [phase]                                       each phase's flags, as JSON Schema
repo-cleaner dev                                                   run a development checkout
```

The phases are commands of one [`@osdlc/cli-tool`](../cli-tool/README.md)
app, so their help is generated from the flags they declare.
`repo-cleaner <phase> --help --extended` is the same as
`repo-cleaner help <phase> --all`: the reference below, every option, and the
exit codes, as JSON with `--json`. A word that names no phase is refused with
exit 2, and a near miss is named (`did you mean status?`). The phases take no
`--json` or `--output`: each writes its own output, and `--format` chooses its
form. `--json` and `--output`, in any form, are refused with exit 2.

| Group | Flag | Meaning |
|---|---|---|
| what | `--local` | Worktrees and local branches. The default when no scope flag is given. |
| | `--remote` | Branches on the default remote: `origin`, else the one the default branch tracks, else the only one. |
| | `--remote=<name>` | Branches on this remote; `*` is every remote. Repeatable, and combines with a bare `--remote`. |
| | `--all` | `--local` and `--remote`. |
| | `--worktrees`, `--branches` | Only worktrees, or only local branches. |
| | `--mine` | With remote rows: only your own remote branches, by the pull request's author or the tip's email. |
| | `--author <login\|email>` | With remote rows: only this person's remote branches. Repeatable. |
| | `--max-depth <n>` | How many levels below a directory target a checkout may sit and still be found. Default 3: `repos/<owner>/<repo>` from `~/dev`. A whole number, 1 or more. |
| how sure | `--fetch` | Fetch the default remote before judging local rows. Off by default. |
| | `--offline` | No fetch; judge from the refs on disk. Pull requests are still looked up; add `--provider none` for no network at all. |
| | `--fetch-timeout <s>` | How long one repository's fetch, or one `ls-remote`, may take, in seconds, before it is stopped and that repository fails. Default 180. A whole number, 1 or more. See [A fetch that waits on a credential](#a-fetch-that-waits-on-a-credential). |
| | `--against <remote>` | Judge every row against this remote's default branch. Without it, each remote's branches are judged against their own remote's default branch, and local rows against the default remote's. |
| | `--provider <auto\|github\|gitlab\|none>` | Where pull requests come from, for remote rows and for local rows (the default remote's). Default `auto`, by each remote's host. `none` looks nothing up. An explicit `github` or `gitlab` over remotes on different kinds of host is refused. |
| | `--branch <name\|HEAD>` | One branch's rows: its worktree, local branch and remote branches. Never a default branch. |
| which | `--pick <row>` | Also run this `review` row. Repeatable. |
| | `--pick-review-older-than <duration>` | Also run every `review` local branch not committed to or moved for this long: `12h`, `30d`, `6w`. |
| | `--spare <row\|glob>` | Leave these rows alone. Repeatable. |
| | `--allow <risk>[=<row>]` | Accept a risk, for every row or one. Repeatable. |
| | `--archive` | Push unlanded work to an archive branch before deleting. |
| | `--archive-exclude <glob>` | With `--archive`, leave these files out of a snapshot. Repeatable. |
| | `-i`, `--interactive` | Choose rows from a checklist. |
| go | `-y`, `--yes` | Delete without asking. |
| | `--dry-run` | Check and show the steps; delete nothing. |
| | `--receipt <file>` | Where the receipt goes. Default: beside a `--plan` file, else none. |
| output | `--format <text\|json\|summary\|commands>` | `status`: default `text`; `commands` is only the safe delete commands, for a script. `clean`: `text` or `json`. |
| | `--all-rows` | `status` also shows `keep` rows. A worktree kept for its open PR that holds work is shown without it. |
| | `--sizes` | `status` only. Read each worktree's size on disk, list rows largest first within each verdict, and total what the `delete` and `review` rows would free. Slower. |
| | `--no-progress` | No progress on stderr: no status line on a terminal, no progress lines elsewhere. |
| | `-o, --out <file>` | `plan`: where the plan goes; `-` (the default) is stdout, and the totals go to stderr. |

`status --format summary` counts rows per repository:

```console
$ repo-cleaner status --all --format summary
/Users/me/work/api  (acme/api, default main, origin)
                   total  merged  delete  prune  review  blocked   keep
  local branches      12       8       6      0       1        0      5
  worktrees            4       3       1      1       0        1      1
  remote branches     40      31      30      0       6        0      4

37 to delete, 1 to prune, 7 to review, 1 blocked, across 1 repository.
```

`prune` counts worktree rows whose directory is gone, or is no longer a
checkout: deleting one drops the stale record, with `git worktree remove
<path>` for a directory that is gone (that worktree's record alone) and the
repository-wide `git worktree prune` for one left without its `.git`, and a
directory that is still there stays. `merged` counts rows whose work is on the
default branch, by ancestry, by a merged PR at the branch's head, or by a patch
match; the default branch, the primary worktree, and a symbolic branch and the
branch it points to are counted in `total` but not judged.

The text and summary reports leave terminal controls out of the names, paths
and commands they print. `--format commands` and `--format json` give them as
they are, for a script.

## Reference

### Targets

A target is what to sweep:

| Target | Swept |
| --- | --- |
| a checkout | that repository; a linked worktree sweeps the repository it belongs to |
| a directory | every checkout found under it, three levels deep at most; `--max-depth` changes that. A folder whose name starts with a dot is not searched, but counts when it is a checkout itself, such as `~/.oh-my-zsh` |
| a remote URL (`https://`, `ssh://`, `file://`, `user@host:path`) | its remote branches only, through a clone kept in the cache directory (see [A remote with no checkout](#a-remote-with-no-checkout)) |

No target is the same as naming the current directory: at a checkout's root
it sweeps that repository, and in a directory of checkouts it sweeps each
one. In a subdirectory of a checkout, such as `src/`, it sweeps the checkout
around it. That happens when the search below finds no checkout and the
checkout around tracks files in the directory (or git cannot say, in which
case the report gives git's reason). So a directory of checkouts inside a
checkout of its own, such as `~/Developer` under a home directory kept in
git, still sweeps the checkouts below it, or reports that it found none, as
long as the home repository tracks no file there. A search that finds
checkouts it cannot read is reported as it is. A subdirectory named as a
target is read as written and searched.
What a target names is read off the disk rather than from how it is written:
a path that is itself a checkout names that repository, and a path that is
not is searched for the checkouts under it, descending through directories
that are not checkouts and stopping at the ones that are. A directory holding
a checkout and three of its worktrees sweeps one repository, not four; the
worktrees appear as rows of that repository.

The report ends with what the search cost — `searched 1 target: 214
directories read, 12 checkouts found.` — because those numbers are how a
target pointing at the wrong directory gets caught. A search that passes
10,000 directories says so on stderr while it is still running. A target that
resolves to nothing is reported rather than dropped.

### Archive before delete

Deleting a worktree with uncommitted files, or a branch with unpushed commits,
loses that work unless you allow `abandon-unmerged` or `discard-changes` and
accept the loss. With `--archive`, the run's first step per repository pushes
the work to the repository's own remote, checks with `ls-remote` that the
branch is there, and only then deletes:

1. Each accepted branch or remote branch with unlanded commits contributes its
   tip. Each accepted worktree with unpushed commits contributes HEAD.
2. Each accepted worktree with modified, staged or untracked files contributes
   a snapshot commit, built in a temporary index (`GIT_INDEX_FILE`) on top of
   HEAD, so the worktree's own index and files are not touched. It holds the
   files as they are on disk: where a staged change is undone in the file, or
   the file was deleted after it, or a staged file matches an ignore rule, the
   archive fails unless `discard-changes` is allowed for that worktree. A staged version of a file that was changed again
   is not kept, only the file as it is.
3. One archive commit has the remote default branch's tree and, as parents,
   the default branch's tip and everything contributed. Its message names the
   source of each parent and the files left out.
4. It is pushed to `refs/heads/archive/<repo>-local-<YYYY-MM-DD>`, with `-2`,
   `-3` and so on when that branch exists. `<repo>` is the checkout's folder
   name without a leading dot. If the push or the check fails, nothing in that
   repository is deleted, and the receipt is `failed` at the `archive` step.
   Other repositories in the run go on. The step records the ref, the sha and, for each parent, the rows it
   holds.

`--allow discard-archived` then takes the place of `abandon-unmerged` and
`discard-changes` on a row whose work the archive holds. A `review` row still
runs only when picked. A row keeps its own risk where the archive does not hold
the work:

- A worktree with a file the snapshot leaves out keeps `discard-changes`.
  Left out: secret-shaped files (`.env*`, `*.pem`, `*.key`,
  `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`,
  `credentials` and `credentials.*`), files matching `--archive-exclude`, and files
  over 10 MiB (`maxFileBytes` in the library). Ignored files are not archived
  and need no grant: they go with the worktree, as in a clean without
  `--archive`.
- A worktree with submodule commits, stashes or files keeps `abandon-unmerged`
  and `discard-changes`: the archive holds none of them. Neither does it hold
  the worktree's stashes. A worktree whose directory is gone has nothing to
  snapshot.
- A worktree with a git operation in progress, or with commits only its HEAD
  reflog holds, keeps `abandon-unmerged`: the archive holds its HEAD and files,
  not those.
- A worktree whose HEAD names no commit, on a branch with no commit yet or one
  that was deleted, keeps both risks: there is no commit to build on.

A worktree whose uncommitted files were archived is not removed when its files,
its index or its HEAD changed since, or when a new file that the snapshot leaves
out is there. A file, a stash or a commit that came into a submodule needs
`discard-changes` or `abandon-unmerged` by name. Both are checked after the
worktree's size is measured, right before the remove, the worktree's own files
last. A file saved while `git worktree remove` deletes the folder is not seen,
and can go with it.

An unattended run should not grant `discard-archived`.

To restore from an archive, fetch it and read the parent that holds your work.
The message of the archive commit lists the parents; the receipt records them:

```sh
git fetch origin archive/api-local-2026-11-19
git log -1 --format=%B FETCH_HEAD            # which parent is which
git worktree add ../restored FETCH_HEAD^2    # parent 2, a snapshot or a tip
git branch spike/cache FETCH_HEAD^3          # or keep a parent as a branch
```

The archive commit needs a git identity; without one configured, it is
written as `repo-cleaner`. Pruning old archive branches is not done here.

### Pick and spare

**`--pick <row>`** means "also run this row". `clean` deletes the rows judged
`delete`; a `review` row, or a `keep` row with an action (a branch with an
open pull request), is deleted only when it is picked, so a borderline row
never goes as part of a batch. To leave rows out, spare them. The library's
`select` takes an exact list of rows instead, for a checklist or a host that
chose the rows itself.

Picking does not approve anything: a picked row that carries a risk still
needs `--allow` for it. A `blocked` row, or a `keep` row with no action, is
skipped and shown with the reason.

**`--spare <row>`** means "leave this row alone, and make sure it is what I
saw". A bare name (`--spare staging`) is that branch everywhere: its
worktree, its local branch, and its remote branch on every remote; in a
repository without it, nothing. A glob (`--spare 'release/*'`, `--spare
'remote:origin/tmp-*'`) leaves every row it matches alone, by name, a remote
branch also by its name without the remote, and a worktree by the branch it
has out; `*` stays within a `/`, `**` does not. A glob that matches nothing
is no error. The usual case: delete a merged worktree and its local branch, but keep
the branch on the remote as a backup.

- A spared row is not deleted, even if it is judged `delete`.
- A remote branch spared by its full name (`remote:origin/x` or `origin/x`),
  not by a bare branch name or a glob, is still checked. If it is gone or its tip moved
  since the plan, the run stops before deleting anything: you spared it for
  what it held, so if that changed, the rest of the plan rests on a wrong
  assumption. The run's first step checks the tip again with `git ls-remote`,
  so one that moves after the check stops the run too. This holds under
  `--offline` too: `clean`'s re-check asks the remote, so a spared branch the
  remote deleted refuses the run, whatever the tracking refs on disk say.
- Sparing a worktree also spares its branch, which was only free to delete
  because the worktree was going.

#### Pick by age

**`--pick-review-older-than <duration>`** picks every `review` local branch
that is older than the duration, so a long tail of old unfinished branches
need not be named one by one. The duration is a whole number, 1 or more, and
`h`, `d` or `w`: `12h`, `30d`, `6w`. It is at most 100 years (`36500d`); a
longer one is refused.

A branch is as old as the later of two dates: its last commit (the committer
date), and the newest entry in its own reflog, when it has one. So a branch
made, reset or rebased this week is not old, however old the commit it is at.
One used between the plan and the run is skipped as `changed`, even when it is
back at the same commit.

- It picks local branches only. A worktree, a remote branch, and a `keep` or
  `blocked` row are never picked by age; name them with `--pick`. A branch
  with an open pull request, one checked out in a worktree, or one a rebase or
  bisect in progress uses is `keep`, so a dirty worktree or one with a live
  process is never touched by it. A branch whose worktree is judged `delete` is
  judged on its own, and can be picked; it goes only when the same run removes
  that worktree.
- **It never takes a branch whose pull requests were not checked.** Where
  the lookup gives no answer (`gh` or `glab` is missing or signed out, the
  listing failed or is incomplete, no provider serves the default remote, or
  `--provider none`), the row is skipped as `not-allowed`, and the reason says
  so. Sign in, or pass `--allow confirm-open-pr` (`--allow
  confirm-open-pr=<row>` for one) once you have checked yourself. With `--all`
  or `--remote`, `auto` only guesses that a host other than github.com is
  GitHub, which is no check either: name it with `--provider github`. A branch
  whose names found no pull request, and whose tip commit was not looked up,
  counts as checked; its row says so in a note. A branch picked by name with
  `--pick` does not need this.
- A picked row still needs `--allow` for its risks, usually
  `abandon-unmerged`. The preview shows each one with its date.
- `--allow <risk>` covers every row of the run, not only those picked by age: a
  recent row judged `delete` that carries the risk goes too. Use `--allow
  <risk>=<row>`, once per row, to accept it for only some.
- A deleted branch's reflog goes with it, so without `--archive` its commits may
  be gone at the next `git gc`. `--receipt <file>` records the sha of each, and
  the rows picked by age in `pickedByAge`, as `--format json` does.
- `--spare` leaves a row out of the pick.
- With `--archive`, the work of each picked row is pushed to an archive branch
  before it is deleted.
- With `--plan`, both dates are read from the plan, which records them for
  each local branch. The re-check looks pull requests up again, unless the
  plan was made with `--provider none`, and judges on what it finds then, not
  on what the plan found. The age is measured from when `clean` runs, not from when
  the plan was made, as without `--plan`: `30d` means 30 days old now. The
  preview shows what that picks and asks first. A plan made before it recorded
  the date is refused; make a new one. A row spared or picked by name needs no
  date.
- A row picked by age runs only while the re-check still judges it `review`.

### Rows, verdicts and risks

A **row** is one thing that could be deleted, named `<kind>:<name>`. A bare
name or path works when only one row has it.

| Row | What it is | Deleted with |
| --- | --- | --- |
| `worktree:<path>` | a linked worktree | `git worktree remove`; when its directory is already gone, the same on its record alone, or `git worktree prune` when the directory is left without its `.git` |
| `branch:<name>` | a local branch | `git update-ref -d refs/heads/<name> <sha>` |
| `remote:<remote>/<name>` | a branch on a remote | `git push --force-with-lease=…:<sha> <remote> :refs/heads/<name>` |

A **verdict** is what the sweep concluded about a row:

| Verdict | Meaning | What `clean` does |
| --- | --- | --- |
| `delete` | Its work is on the default branch, or it is otherwise safe to lose | Deletes it, once its risks are allowed |
| `review` | The signals are mixed, or it holds work | Deletes it only when picked and its risks are allowed |
| `blocked` | Something rules removal out, such as a lock, a running process, or a worktree or submodule that cannot be read | Never deletes it; fix the cause and sweep again |
| `keep` | Structural (the default branch, the current checkout, the primary worktree, a symbolic branch the remote or the checkout reports as one, the branch it points to, and a branch that a rebase or bisect in progress uses), or in use (an open pull request) | Never deletes a structural row; deletes one in use only when picked and `confirm-open-pr` is allowed |

Deleting a symbolic branch deletes the branch it points to, so both are kept.
A remote reached over git protocol v0 does not say which branches are symbolic,
nor do remote-tracking refs, so there an alias is judged like any other branch.
When its delete takes along the branch the remote's HEAD names, the step fails
and gives the command that restores it, or the commit where the checkout does
not have it; another branch lost that way is not noticed, nor is this one when
the remote cannot be listed right after the delete.

The report shows `prune` for a `delete` row whose worktree directory is
already gone: only the stale record goes. The record holds the worktree's
HEAD, so one on a branch that still exists, or at a commit a local branch, a
tag or a remote-tracking branch holds, is a `delete`. A detached one with its
own commits would leave its HEAD on no ref: its prune is a `review` that
carries `abandon-unmerged`, and `evidence.headOnRef` is `false`. One whose
HEAD git cannot place (`null`) is held the same way. So is one whose branch
was deleted: git then names no commit for it (it lists an all-zero id), so the
row says its last commit is not known and names no `git branch` command to
restore it; its note says where the commit may still be found.

A **risk** is what deleting a row would lose. Each row lists its risks, and
you approve them by name with `--allow`:

| Risk | Meaning |
| --- | --- |
| `abandon-unmerged` | Commits not on the default branch and not captured by an exact-head merged PR, or a worktree's (or its submodules') commits and stashes that no remote has. Also what only a worktree's git dir holds: a git operation in progress (`evidence.operations`), or commits its detached HEAD moved off (`evidence.reflogOnlyCommits`). `evidence.uniqueCommits` counts the commits: on a branch row against `evidence.landedAgainst` (`origin/main`, not a local `main` that may be stale or missing), or against the local default branch named in `evidence.uniqueCommitsAgainst` when `origin/main` is missing; on a worktree row, the commits ahead of `evidence.compareAgainst`. It is null when they cannot be counted. |
| `discard-changes` | Uncommitted or untracked files in the worktree or any of its submodules. |
| `discard-archived` | With `--archive`, stands for `abandon-unmerged` and `discard-changes` on a row whose work the archive holds. See [Archive before delete](#archive-before-delete). |
| `confirm-open-pr` | The branch has an open pull request, or open pull requests could not be checked (the CLI is missing or signed out, or the listing failed) so one cannot be ruled out; deleting the remote branch closes it. |

A worktree's submodules are part of it: one `--allow` on the worktree row
covers the same risk in every submodule. A stash in the worktree itself is
shared with the main checkout and survives, so it carries no risk.

A branch whose worktree is judged `delete` is not held by it: the sweep judges
the branch on its own and records the worktree's path in `evidence.worktree`,
so one run removes the worktree and then deletes the branch. `clean` deletes
such a branch only when the same run removes its worktree, and drops it as
`held` otherwise. With `--branches` no worktree is swept, so the branch
stays held.

### Refused combinations

A combination of options is refused when it contradicts itself, or when one of
its options would have no effect: a flag that is silently ignored leaves you
believing something that is not true. repo-cleaner never guesses, and no
option silently overrides another.

Refused before anything is deleted, with exit 2. Most are refused before
anything is swept; a row named two ways (a bare name and its id), and an
`--allow` for a row, are checked against the plan, after the sweep:

| Combination | Why |
| --- | --- |
| No phase named | The bare command explains the phases and runs nothing |
| A target that is no directory but a remote's name | `--remote upstream` with a space; write `--remote=upstream` |
| `--all` with `--remote=<name>` | `--all` is the default remote; write `--local --remote=<name>` |
| The same row in `--pick` and `--spare` | Asks for the row to be deleted and kept |
| `--allow <risk>=<row>` for a spared row | Approves deleting something that will not be deleted |
| `-i` with `--pick` or `--pick-review-older-than`, or with `--plan -`; `-i` without a terminal | The checklist chooses the rows, on the terminal |
| `--pick-review-older-than` with a scope that has no local branches (`--worktrees`, `--remote`) | It picks local branches only |
| A picked or spared row of a kind the scope leaves out | The row cannot be in the run |
| A picked or spared row that is not one of `--branch`'s rows | The same |
| `--branch` with more than one target, with a remote URL, or naming a default branch | `--branch` means one branch of one checkout, and a default branch is never a candidate |
| `--plan` with targets, scope flags or sweep options | The plan already fixed what is swept |
| `--plan -` without `--yes` or `--dry-run` | stdin carries the plan, so nothing can ask |
| `--yes` with `--dry-run` | One deletes without asking, the other deletes nothing |
| `--receipt` with `--dry-run` | Nothing runs, so there is nothing to record |
| `--archive-exclude` without `--archive`, or `--allow discard-archived` without `--archive` | There is no archive for them to act on |
| `--fetch` with `--offline`, or with remote rows only | They contradict, or remote rows fetch anyway |
| `--offline` without remote rows | Nothing is fetched without them |
| `--mine` or `--author` without remote rows | Local rows are not filtered |
| A remote URL target with `--local`, `--worktrees` or `--branches`, with `--offline`, or mixed with checkout targets | A remote URL has only remote branches, and it is fetched to be swept |
| `--all-rows` with any `--format` but `text` | `--all-rows` shows keep rows in the text report only |

A repository that cannot be judged as asked is an error row, and the rest are
still swept: a `--remote=<name>` or `--against` remote it does not have, a
bare `--remote` where several remotes leave no default, and an explicit
`--provider github` or `gitlab` over remotes on different kinds of host.

Refused after the sweep, before deleting, with exit 1:

- a picked, spared or allowed row the plan does not have;
- a row name that matches rows in more than one repository: sweep or plan
  only the repository it is in (a bare name can also be given as its full id,
  when the matches are of different kinds);
- a spared remote branch that moved since the plan, or that the re-check no
  longer finds;
- `--pick-review-older-than` with a plan that does not record when its
  branches were last committed to.

Allowed, because nothing contradicts:

| Combination | What happens |
| --- | --- |
| The same row picked twice | It runs once |
| `--allow <risk>` with `--allow <risk>=<row>` | The broader one covers it |
| `--allow` for a risk no row that runs carries | Runs; the preview lists it as `unused` |
| Picking a `blocked` or `keep` row | It is skipped and shown with the reason; the rest runs |
| A `--spare` glob that matches nothing | Nothing is spared by it |

### A remote with no checkout

```bash
repo-cleaner status git@github.com:acme/api.git
repo-cleaner clean git@github.com:acme/api.git
```

A remote URL target sweeps a remote's branches when you have no checkout of
it. It clones the URL once, with `--no-checkout`, into
`repo-cleaner/remotes/` under the cache directory (`~/Library/Caches` on
macOS, `$XDG_CACHE_HOME` or `~/.cache` on Linux, `REPO_CLEANER_CACHE_DIR` to
move it), and sweeps that clone. Later runs reuse the clone and fetch. Only
remote branches are swept: the clone's own branches and worktree are not
yours. Deletes are pushed to the URL from the clone, compare-and-swap as
always. A local bare repository is named as `file:///path/to/repo.git`.

The clone is kept, not deleted after the run, so a plan of a remote URL can
run later from anywhere: the plan names the clone's directory.
`repo-cleaner cache` lists the clones with their URL and size;
`repo-cleaner cache remove <url>` drops one, and `cache remove --all` drops
every one, a clone left by a stopped run included. A plan whose clone was
removed cannot run; sweep again. The clone is a full one, not
`--filter=blob:none`: the patch check reads file contents.

A clone is reused only while its `origin` fetches from that URL and pushes to
it alone; `clean --plan` checks the same of a plan's clone before deleting. A
`url.<base>.insteadOf` or `pushInsteadOf` in your own git config applies to the
clone as to any other; one in the clone's config is refused.
The clone's directory name and every message carry the URL with its
credentials, query and fragment removed.

## How it decides

Three signals settle most items. The first two are enough alone; the third needs a content check too (see [Patch equivalence](#patch-equivalence)):

| Signal | Source |
| --- | --- |
| A `MERGED` pull request from this repository, into the default branch the row is judged against, in the repository that branch is in, whose head commit is the branch tip | `gh api` (or `glab` for GitLab), one listing per repository |
| The branch tip is reachable from the default branch | `git merge-base --is-ancestor` |
| The branch's changes are on the default branch under other commit ids (rebase merge, cherry-pick, squash merge) | `git cherry` plus `git merge-tree`, see [Patch equivalence](#patch-equivalence) |

Ancestry is measured against `<remote>/<default>`, so work merged only into an
unpushed local default branch does not count. Without a remote, the local
default branch is used.

A merged PR that fails the repository, base or head check is kept in
`evidence.pr` with `proof` set to `other-repo`, `other-base` or `head-moved`.
The repository is the one the PR targets, compared by host and project path
with the remote the row is judged against (`--against`, else its own); one that
cannot be told is not proof. When the remotes' hosts differ, `ssh -G` says which
host an SSH alias (`git@github-work:acme/app.git`) stands for. PRs from someone else's fork are ignored.

### Finding a branch's pull request

A local branch or a worktree finds its PR in three ways, in order. The first
that finds a PR from this repository wins, and `evidence.pr.foundBy` says
which:

| `foundBy` | The PR whose head is |
| --- | --- |
| `name` | The local branch's name |
| `upstream` | The name of the branch's upstream (`origin/feature/x` → `feature/x`), on the remote whose PRs were listed. It counts when the remote branch is gone too, and not when it is a default branch. |
| `commit` | Asked by the tip commit: `gh api repos/<owner>/<name>/commits/<sha>/pulls`, or GitLab's `projects/<path>/repository/commits/<sha>/merge_requests` |

The upstream covers a branch pushed under another name (`git push origin
local:feature/x`) and a branch a tool made for a PR under a name of its own.
The commit covers a branch with no upstream. A row found by upstream or commit
has a note that says so:

```text
PR #412 was found by the branch's upstream `origin/feature/x`, not its own name.
PR #413, whose head branch is `feature/y`, was found by the tip commit 1f3c…, not a branch name.
```

An upstream is not always where a branch was pushed. `git switch -c feat
origin/main` makes one that tracks the branch it was started from:

- An upstream that is the remote's default branch, or has the name of the
  default branch the row is judged against, is ignored. A release PR from
  `main` into `production` is not `feat`'s.
- For any other upstream, git cannot tell the two apart. A branch started at
  `origin/develop` and one pushed as `feature/x` and committed to since both
  have the PR's head as an ancestor. So when that PR's head is not the row's
  tip, the tip commit is asked about too, and a PR that fits better is used
  instead: one merged at the tip into the branch the row is judged against, or
  an open one at the tip. Without one, an open PR of the upstream keeps the
  row, so a branch started from `develop` is kept while `develop` has an open
  PR. When the upstream's PR is merged or closed and does not hold the tip, an
  open PR that does is used instead.

The commit lookup is one call per row, so it is made only for a row that
nothing else settled, which would be `review` without it, kept only for such
an upstream's open PR, or `delete` only on a [subject
match](#matched-by-subject), and that a PR could settle: not a worktree with
uncommitted files or submodule work, nor one whose HEAD is on the default
branch already. A worktree just made from `main` can sit at the head of the PR
that was merged last, which says nothing about the worktree. It is made for at
most 50 commits per repository. The first lookup that fails stops the rest,
since a rate limit or a network that is down would fail them all. A row left
out by the cap or a failure has a note that says so, instead of that no PR was
found, and the repository has one with the count and the reason. A commit the
forge does not have, such as one never pushed, has no PRs: GitHub answers it
with a 422.

Several PRs can hold one commit. A PR merged at the tip into the branch the
row is judged against comes first, even when an open PR stacked on the branch
holds it too, since it shows the work landed. Then an open PR whose head is the
tip, even when another PR merged that head into another branch. Then a PR whose
head is the branch's name or its upstream's, then the most live (open, merged,
closed). GitHub answers open and merged PRs by commit, not closed ones. A PR
found by commit is judged as any other: it is landing proof only when it merged
into the default branch at the exact tip, and an open one keeps the branch.
With `--against` another remote, only open ones are used, since a PR merged
here did not merge there. In a fork, PRs from the fork to its parent are not
found by commit, only by name and upstream, and the parent's own PRs, which did
not merge in the fork, are not used. Remote branches use their name
alone, which is already the PR's head.

A `--branch` sweep lists only that branch's PRs, so an upstream with another
name is listed on its own; when that listing fails, the repository has a note.

Everything else is held back, but for a local branch or a clean worktree
whose commits are all [matched by subject](#matched-by-subject) and whose
changes are there: that row is `delete`, and still needs `--allow
abandon-unmerged`. Any other branch that is neither merged nor an ancestor is
`review` with the reasons spelled out, not a guess. A worktree with uncommitted
files is never proposed for removal whatever else is true of it, and neither is
one with unpushed commits that none of these checks finds on the default
branch: losing an hour of someone's work costs more than any amount of clutter.
A worktree's commits are counted against its upstream, else
`<remote>/<default>`; when that does not resolve (a remote never fetched), or
the worktree's HEAD does not (its branch deleted), the count is not known,
which is not none: `evidence.aheadUnknown` is set, the reason names what did
not resolve, and the row carries `abandon-unmerged`. Untracked files are counted
even where `status.showUntrackedFiles=no` would hide them: the sweep runs `git
status --untracked-files=normal`, since `git worktree remove` deletes them.

A worktree whose branch has an open pull request is `keep` even when it
holds work: the work is in flight, not left behind, so it stays out of the
`review` pile. Its reason says what it holds (`open PR #7; holds 1 dirty
file`), and `status` shows it without `--all-rows`, so the work stays in
sight; a clean one is hidden as before. Its notes name the dirty files and
the commits not yet landed, and say when the PR's head is not the worktree's
HEAD. Its risks are the same as a `review` row's plus `confirm-open-pr`, so
`clean` removes it only when it is picked and every one of them is allowed:
`--pick ../wt-topic --allow discard-changes` skips it as `not-allowed (needs
confirm-open-pr)`. A blocker still makes it `blocked`. The rule is for a
worktree still on disk: one whose directory is gone has nothing in flight
there, only its record and git dir, so its prune is judged as above whatever
its PR.

A clean worktree whose HEAD is merged by ancestry alone, with no merged PR
or patch match, needs one more sign, because a worktree that `git worktree
add -b` just made from the default branch is merged that way too, and
removing it would lose the ignored files of work about to start. The sign is
in `evidence.branchUsed`: `commits` when the branch's reflog records a commit,
cherry-pick, `am`, or a merge or pull that made a merge commit (a
fast-forward only moves the branch), and `upstream` when the branch
tracks a branch on a remote, other than the default branch (a branch made
with `--track` from `main` or `origin/main` does not count). With either, the worktree
is `delete`; with neither (`null`) it stays `review`.

A clean worktree whose HEAD is on a branch of the fetched remote is also
`delete`, whatever its PR state short of an open one (which keeps it), because the remote holds every commit. The
sweep must have fetched that remote (it is in scope, or `--fetch`, without
`--offline`): a local sweep's remote-tracking refs may name branches the remote
has deleted, so there the row keeps its verdict and a note says `--fetch` would
check. Every remote the sweep fetched counts. The default branch
does not count, the branch needs the same sign of use as above, and a dirty
worktree or one with submodule work is judged as before. `evidence.recoverableFrom`
lists the remote branches (`origin/topic`) and is part of the plan's
fingerprint. If a run also deletes every branch in that list, the worktree
needs `--allow abandon-unmerged`, since the run would remove the last copy.
That counts a delete made through another checkout or another remote of the
same repository. A plan keeps the provider's current name for each remote
(`canonical`), so the two names of a renamed repository are matched too; with
`--provider none`, or when the provider did not answer, they are not. Where two
remotes have the same path and one's host may be an SSH alias of the other's,
they count as one. So do an SSH and an HTTP(S) remote with the same path on two
hosts, unless either is a public forge such as github.com: a self-hosted server
can have a name for each.

A clean worktree with a detached HEAD can go once a ref keeps its commit and
its HEAD has sat still. Tools make these on purpose, as read-only snapshots of
a repository at a commit. One whose HEAD is on the default branch, or on a
branch of a remote the sweep fetched (named in `evidence.recoverableFrom`), is
`delete` once its HEAD has not moved for 7 days: "clean; detached at a commit
on origin/main, and HEAD has not moved for 12 days". So is one whose own
commits landed by a patch match or as a merged PR's head, and one whose commits are all [matched by
subject](#matched-by-subject), which still needs `--allow abandon-unmerged`.
Another fetched remote's default branch does
not count: one only on `upstream/main`, swept against `origin/main`, stays
`review` with `abandon-unmerged`. An open pull request does not hold one back:
a detached worktree at a commit of a fetched remote branch is `delete` after
the wait even while that branch has an open one, since the branch keeps the
work. The wait is there because `git worktree add
../x origin/main` also makes a detached worktree, for work about to start, and
removing it would lose its ignored files.

The wait only says that HEAD has not moved, not that nobody uses the worktree.
Editing an ignored file such as `.env`, running a build, stashing, or moving
the worktree does not start it again. Ignored files are deleted with the
worktree; a note on the `delete` row names them. Lock a worktree to keep it
(`git worktree lock`).

`evidence.headMovedAt` is when HEAD last moved: the later of the newest time in
the worktree's HEAD reflog and the time its `HEAD` file was written. The file
counts because a commit can carry an old date, and because a reflog expires. A
younger worktree, one with a time in the future, or one where neither can be
read (`null`), stays `review`, and a note says why.

One whose HEAD no ref holds stays `review` with `abandon-unmerged`. So does one
whose HEAD was at a commit before that no branch, tag or remote-tracking branch
holds, after `git checkout --detach origin/main` or an amend, say: only its
HEAD reflog has that commit, and the reflog goes with the worktree.
`evidence.reflogOnlyCommits` lists them, a note names a few, and `null` means it
could not be told, which is held the same way. Two cases are not looked for: a
worktree that is on a branch now, whose HEAD reflog may hold commits made while
it was detached (after a rebase or an amend it nearly always holds some, so
every used worktree would be held), and a commit that only a `refs/worktree/`
ref holds. A HEAD that moves after the worktree was judged does stop its delete,
on a branch too and also when it is back where it was. `evidence.headReflog`, the
newest entry of the HEAD reflog, tells: a new one is there then. An entry that is
gone does not count, since `git gc` expires them. A repository that keeps no
reflogs (`core.logAllRefUpdates=false`) does not show a HEAD that moved and came
back. A dirty one stays `review` with
`discard-changes`; a lock or a running process still blocks it.

A worktree with a rebase, `git am`, bisect, merge, cherry-pick or revert left
unfinished is never `delete`, on a branch or detached: "clean, but a rebase is
in progress". git detaches HEAD for a rebase, so it can look like a finished
snapshot, while its git dir holds the only copy of the edits `--autostash` put
aside. The row is `review`, `evidence.operations` names the operation, and even
a pick needs `--allow abandon-unmerged`. Finish or abort it, then sweep again.
A prune of a worktree whose directory is gone is held the same way, by an
unfinished operation and by commits only its reflog has. A local branch that an
unfinished rebase or bisect will come back to is `keep`, though git lists it as
checked out nowhere: "held by an unfinished rebase or bisect".

Some worktrees are held back whatever their branch says and whatever is
allowed. Each lands in `row.blockers`, the row's verdict is `blocked`, and it
carries no command and no action:

| Blocker | Why |
| --- | --- |
| `locked-worktree` | Someone ran `git worktree lock` and the lock's owner is alive or unknown; the reason is in `evidence.lockReason`. A lock whose owner is dead is not a blocker (see below). |
| `live-process` | A process other than an idle shell has its working directory in the worktree (`evidence.liveProcesses`), lock or not. |
| `process-probe-failed` | The process table could not be read (no `lsof`, a timeout, an `lsof` that failed outright), so nobody can say the directory is idle. `evidence.processProbeError` has the message. |
| `hidden-index-flags` | Files marked skip-worktree or assume-unchanged hide edits from `status`. |
| `nested-repository` | A tracked file's path, a directory with tracked files, an untracked directory, at any depth, or an ignored directory, at its top, has a `.git`: it is a repository with its own history, or was one. One further down in an ignored directory is not looked for, and goes with the worktree as every ignored file does. |
| `branch-in-other-worktree` | Another worktree has the same branch checked out (`evidence.otherWorktrees`). |
| `submodule-unreadable` | A submodule could not be read, so nobody can say it is safe to lose (see [Submodules](#submodules)). |
| `worktree-unreadable` | The worktree itself could not be read: its index is damaged, say, its `.git` file names a git dir that is gone, or you may not read its directory or a folder in it. |

A worktree that cannot be read is held back alone: the rest of the repository
is judged as usual. Then `evidence.readError` says why, and
`evidence.dirtyFiles` and `evidence.unpushedCommits` are absent, since what the
worktree holds is not known. One broken submodule can be enough for that,
because `git status` fails in the worktree too. For a folder it may not read,
`git status` only prints a warning and leaves the folder out, so repo-cleaner
tries each folder itself: those with tracked files, the untracked ones at any
depth, and the ignored ones at their top. One further down in an ignored folder
is not looked for.

### Submodules

A linked worktree's submodules keep their git dirs inside the worktree's own
git dir (`.git/worktrees/<id>/modules/<name>`), not the main checkout's. Removing
the worktree, or pruning it once its directory is gone, deletes them: a commit
made in a submodule and never pushed goes with it, and so does a stash or a
local branch. Plain `git worktree remove` refuses every worktree with a
checked-out submodule, or with a submodule git dir a `git submodule deinit`
left behind, whatever state it is in. It takes `--force`, and `--force` also
skips git's own check for modified and untracked files.

So the sweep reads every submodule itself, nested ones through their parents,
and every left-over submodule git dir, and records what it found in
`evidence.submodules`. A submodule is judged as part of its worktree: the same
risks apply wherever they are, and one `--allow` on a worktree row covers its
submodules too.

| Found in a submodule | Effect on the worktree row |
| --- | --- |
| Commits that no remote-tracking ref holds, but a local branch, a tag that was not fetched or any other ref does, or HEAD in the submodule or in a worktree linked to it; or a stash | `review`, carries `abandon-unmerged`; the reason names each submodule and what it holds |
| Modified, staged or untracked files, or any file in the directory of one that is not checked out | `review`, carries `discard-changes`; `evidence.submoduleDirtyFiles` counts them |
| Skip-worktree or assume-unchanged files, nested repositories | `hidden-index-flags`, `nested-repository`, with the submodule's path in front |
| A git call that failed, a directory that could not be read, or a left-over git dir that is damaged: its `HEAD` or `objects` are gone, or a branch or the stash is, while its reflog is there | `submodule-unreadable` blocker |

A worktree whose submodules are all clean and pushed is judged as any other,
and when it is `delete` its command is `git worktree remove --force`
(`evidence.forcedForSubmodules` is `true`, and the reason says why). Just before that
remove, `clean` checks the worktree's own files and every submodule again,
since git will not, and refuses the step if it would lose anything not allowed. Before any
other remove it checks the submodules, nested repositories and index flags, which git does not
look at either. It also refuses when HEAD of a submodule, or of a worktree
linked to one, has moved since the row was judged, unless `abandon-unmerged` is
allowed by name: a commit made in between may be in no ref. A submodule's
state is part of the plan fingerprint, so a submodule that moved since the plan
drops the row first. Commits that HEAD of a submodule had left before the row
was judged, and no ref holds, are not looked for. A submodule that keeps no
reflogs does not show a HEAD that moved and came back.

A worktree added without `--recurse-submodules` has an empty directory for
each submodule. Once that directory is removed, `git status` shows
` D <path>`. That is no change to keep: the gitlink is in the commit. So a
submodule whose directory is missing, while the index still records HEAD's
commit for it, is not a dirty file, at any depth. A nested one is not a dirty
file of its parent submodule, and a parent whose only change it is does not
make the worktree dirty.
`evidence.missingSubmodules` lists each, a note says it is not checked out,
and the row is judged by the other rules. Plain `git worktree remove` still
counts it as a change, so the remove is forced, and the reason says so. An
archive snapshot keeps the submodule as HEAD has it. Any other change to a
gitlink, such as a different commit staged or the directory replaced by a
file, is dirty as before.

A worktree whose directory is gone is read through its git dir: unpushed work
in a left-over submodule git dir makes the prune row a `review` that carries
`abandon-unmerged`.
A worktree whose directory is gone is removed by its own record. One whose
directory is left without its `.git` takes the repository-wide `git worktree
prune`, which drops every gone worktree, not only the planned one. So such a
row runs last, and only while every other gone worktree that prune would drop
goes in the same run; otherwise `clean` drops it (`blocked`, with the reason).
A run never drops the record of a gone worktree it did not select.

Commits count as pushed only when a remote-tracking ref of the submodule holds
them. A superproject that records a submodule commit reachable from no branch
on the submodule's remote (fetched by sha, or on a branch since deleted) carries
`abandon-unmerged` until a fetch brings it under one. In the submodule,
`git log --exclude=refs/stash --all --not --remotes` lists the commits that count.

A tag on such a commit counts too, unless it was fetched, as the tag of a release
made beside the default branch is. git does not record that, so when only tags
hold unpushed commits, a sweep that fetches asks the submodule's remotes with
`git ls-remote --tags`, once for each remote. A tag that a remote has at the same
object does not count, and `evidence.submodules` then has `fetchedTags`, a digest
of the tags, by which `clean` knows them again right before the remove. A sweep
that does not fetch, or a remote that does not answer, leaves the tags counted.

### Patch equivalence

A rebase merge, a cherry-pick and a squash merge put the work on the default
branch under new commit ids, so the tip is not reachable from it and no PR
head matches. The sweep then compares by patch id (`git cherry`), which ignores
ids, messages and dates. It runs only when the first two signals do not
settle the item, for local branches, remote branches and worktrees alike.

A patch id is a heuristic, not proof, so a patch match alone does not make a
branch as safe as an ancestor. A second, independent check must agree:
`git merge-tree --write-tree <default> <tip>` must come out clean with exactly
the default branch's tree, which shows the branch's content is already there. It
needs git 2.38 or later; an older git, a conflict or any failure counts as not
agreed. The row is `delete` either way, but only an agreed check drops the
`abandon-unmerged` risk. Without it a branch row keeps carrying that risk, and
a worktree with unpushed commits stays `review`. The row carries three pieces of
evidence, and its reason says which case applied:

| Evidence | Value |
| --- | --- |
| `evidence.landing` | `patch-equivalent` |
| `evidence.landingCheck` | which check passed, below |
| `evidence.landingContentConfirmed` | `true` when the merge-tree check agreed, `false` otherwise |

| `evidence.landingCheck` | Meaning |
| --- | --- |
| `per-commit` | Every commit on the branch has a commit with the same patch id on the default branch. Covers rebase merges and cherry-picks. |
| `squashed` | A commit holding the branch's combined change (its tree on the merge base) has a commit with the same patch id on the default branch. Covers squash merges. |
| `head-moved` | A merged PR's head passes `squashed`, and every commit after that head passes `per-commit`. Covers a branch that moved on after its squash merge. |

`squashed` accepts any one commit on the default branch with the same net
patch, not necessarily one that came from this branch. That is acceptable only
because the content check, or `--allow abandon-unmerged`, stands behind it.

The squashed check builds one commit object with `git commit-tree` and no ref.
It leaves the index, the working tree and every ref alone, and needs no git
identity configured. Every git call of the check ignores `git replace` refs
(`GIT_NO_REPLACE_OBJECTS=1`).

The check decides what gets deleted, so a doubt is never evidence. None of
these count as landed:

- a commit that is not on the default branch, however many others are (the
  commits that are missing are listed in `evidence.unmatchedCommits` and in the
  investigation text when part of the work did land);
- a git call that fails, or output that cannot be read;
- a shallow clone, a missing merge base, a ref that does not resolve;
- an empty change: an empty commit, or a branch whose commits cancel out;
- any merge commit in the range, a plain merge of the default branch included,
  for `per-commit` (neither `git cherry` nor `git log` shows its change); the
  `squashed` check, which reads the combined change, can still pass;
- a squash merge that was edited by hand, because the patch ids differ.

A patch id says two changes are the same, not that they come from the same
branch, and it ignores whitespace. A one-line change that the default branch
also made independently, an indentation-only difference, or work that landed
and was then reverted all match by patch id; the content check does not agree
with them, so they keep needing `--allow abandon-unmerged`.

### Matched by subject

A commit rebased with a conflict resolved, or cherry-picked and then edited,
has a new patch id, so the patch checks miss it. When no patch check passes,
the sweep compares each commit of the branch with the default branch's
commits since their merge base, by subject, author and author date. A rebase
and a cherry-pick keep all three, and another commit that says the same thing
has another date. A copy whose date was reset (`--reset-author`,
`--ignore-date`) does not match. Authors are read through the repository's
`.mailmap`.

The result is in `evidence.subjectsLanded`:

```json
{ "matched": 2, "total": 3, "unmatched": ["4f1c2ab Wire the parser into the CLI"] }
```

A subject is not content. So when every commit matches, the sweep also looks
at each path that any of the branch's commits changed, also one that a later
commit put back. The outcome is `changesPresent`, and it is `true` only when
every path passes:

- A path that is the same on both, or deleted on both, passes. This is the
  only way for a symlink, a submodule, a file that is not text or is over
  16 MiB, and a file whose lines the branch only reordered.
- Any other file is compared by line: each line a commit adds, and the tip
  still has, must be in the default branch's copy as often as in the tip's, and
  each line one removes must be there no more often than in the tip's. For an
  added line that is in the file more than once, such as `enabled: true`, a
  line next to it must be the same, so one that somebody else added to another
  block does not count for it.
- A file whose mode the branch changed, such as a script made executable, must
  have that mode on the default branch.
- A path that cannot be read or whose name is not UTF-8 does not pass, and
  neither does a branch whose commits cancel out, or one of more than 50
  commits.
- The commit on the default branch that a commit matched must itself make the
  same line changes: add each line as many times, and remove each as many times
  or leave none. So the same text added or removed by another commit, elsewhere
  in the file, does not count, and neither does a line the default branch
  already had, unless the whole file is the same. The lines that both commits
  leave in the file as often must also be in the same order, so a line moved or
  added somewhere else does not pass. Lines only the default branch has are
  ignored, so a conflict resolved by keeping both sides passes.

Some work that did land is held back too, because the lines cannot tell it from
work that did not: when the default branch had itself reordered lines of the
file, or when the matched commit leaves a line that the branch removed in part,
such as `}` or a blank line, in the file more or fewer times than the branch
does.

The files are compared as they are on the default branch now, so a later edit
there to a line the branch added often makes `changesPresent` `false` for work
that did land; that row stays `review`.

- Every commit matches and `changesPresent` is `true`: a local branch is
  `delete` with `abandon-unmerged`, and its reason says the subjects matched
  but not the patch. A clean worktree is removable the same way, even with
  unpushed commits. `clean` skips these rows unless you pass
  `--allow abandon-unmerged`.
- Every commit matches but `changesPresent` is `false`, as when the commit was
  amended on the branch after it landed: the row stays `review`, with a note.
- Some commits match: the row stays `review`, and a note gives the counts and
  the commits that did not match.

These never match: a merge commit, a subject that starts with `wip`, `fixup!`,
`squash!`, `amend!` or `Merge `, and a subject of fewer than three words (a
word has a letter in it, so `Fix #12 crash` has two). Each commit on the
default branch matches one commit of the branch at most. A branch the patch
checks settle is judged by them alone. A remote branch records the counts, but
its verdict does not change, so its files are not compared and it has no
`changesPresent`. Squash merges are not covered here: their
subject is the pull request's title.

### Locks and running processes

A crashed coding agent leaves its worktree locked. The sweep reads one generic
token from the lock reason, `pid <N>`, optionally followed by `start <time>`,
and asks whether that process is still running. It reads nothing else of the
reason, so a free-form reason such as `keep, build running` always blocks.

- The owner is dead: the lock is not a blocker. `evidence.staleLock` is `true`,
  `evidence.lockOwner` holds the pid and start time, and the row's commands begin
  with `git worktree unlock`. `clean` unlocks, removes and verifies it, and the
  receipt records the `unlock-worktree` step.
- The owner is alive, or cannot be ruled out: `locked-worktree`.
- A lock writes `pid <N>` and, to guard against pid reuse, `start <time>`. The
  start is read by [`@osdlc/file-lock`](../file-lock/README.md)'s
  `sameProcess`, which takes:
  - its `processIdentity`, the most reliable form: on Linux
    `linux:<boot id>:<start ticks>`, checked against `/proc`, which neither a
    clock change nor a time zone moves; elsewhere `start:<ms>`;
  - a full ISO-8601 timestamp with a time of day and a zone
    (`2026-10-25T18:22:19Z`; one with no zone is not accepted), epoch seconds
    (9-10 digits) or epoch milliseconds (12-13 digits);
  - the `ps -o lstart` form (`Sat Oct 25 18:22:19 2026`), which matches when it
    is the real start in some time zone, since the writer's zone is unknown.

  A pid is reused only after its owner exits, so only a live pid whose process
  started more than two seconds after the recorded time is a reused pid and
  counts as dead. A recorded time later than the start, such as when the
  owner took the lock, still names the owner. Anything else, a date alone, a
  short number or a partial date, cannot rule the owner out and the lock stays
  a blocker.
- Only `ps` exiting 1 with no output and no error text means "no such pid".
  Any other `ps` failure counts as alive.
- The `pid` token is trusted as a local pid. A pid from another container or
  host that shares the filesystem is looked up here, will not be found, and
  reads as dead; do not sweep a repository whose locks were written elsewhere.
- Before the unlock and again before the remove, `clean` asks again, and reads
  the process table afresh. If the owner is alive by then, or a process other
  than an idle shell works in the directory, or the table cannot be read, the
  step fails, and the steps that depend on it are skipped. So does a remove
  when a git operation such as a rebase was begun in the worktree since, when a
  detached worktree's HEAD is no longer the commit it was judged at or was at
  new commits in between, or when the HEAD of a worktree that was on a branch
  has moved at all. A row dropped at the re-sweep touches nothing;
  a step that fails at the unlock leaves the lock in place. `staleLock` is part
  of a worktree row's fingerprint, so a lock taken after the plan was written
  drops the row too.
- If the remove fails after the unlock succeeded, the lock stays cleared: its
  owner is dead, so it guarded nothing. The failed step's receipt error says
  so.
- Separately, any process whose working directory is inside the worktree blocks
  it as `live-process`, lock or not. A shell (`sh`, `bash`, `zsh`, `fish`) is
  idle only when it has no child processes; it is then listed in
  `evidence.idleShells` and does not block. A shell with a child, or whose
  children are unknown, counts as a live process.
- Each process in `evidence.liveProcesses` and `evidence.idleShells` has its
  `pid`, its `command` (the name `lsof` reports, cut to 15 characters on
  macOS), and where they could be read its `args`, the command line cut to
  120 characters, and its `app`, the app or terminal it runs in. The app is
  the macOS app bundle that holds the process's program, unless the program
  is the app's own; else the nearest process up its parent chain whose
  program is an app bundle or a terminal or multiplexer such as `tmux` or
  `kitty`. Only the program's path counts, not an argument that names a
  bundle. The note names a process by `args` when its name says little by
  itself (a version string, an interpreter such as `node` or `python3`, or a
  shell), and adds the app:

  ```
  Running in the worktree: claude --resume (pid 58265, in iTerm), vim (pid 58301, in tmux); stop them or wait for them to finish.
  ```

  Where the process table cannot be read, a process is named by `command`
  alone, as `2.1.337 (pid 58265)`. A shell the table does not list has
  unknown children, so it counts as a live process, and a shell in a
  worktree whose table cannot be read at all, or lists no process, holds the
  worktree back as `process-probe-failed` with what `ps` said.

Both questions go to a `ProcessProbe` (`alive(pid, startedAt?)` and
`holders(path, { fresh? })`), passed as `probe` in the options of `sweep`,
`check` and `run`. The default, `defaultProcessProbe()`, runs
`ps -o lstart=`, `lsof -d cwd`, and, once a directory has a process in it,
`ps -A -ww -o pid=,ppid=,args=` (through
[`@osdlc/process-table`](../process-table/README.md); on macOS also
`ps -o comm=` for the program paths of those processes and their parents),
all through `@osdlc/command-seam`, and needs `ps` and `lsof` on `PATH`. `alive` first asks
`process.kill(pid, 0)`, so a gone pid costs no `ps`, and runs `ps` under
`TZ=UTC` and `LC_ALL=C` so the start time is one instant (a DST fall-back
cannot shift it). It reads the
process table once per probe and reuses it for every worktree: `sweep` makes
one probe per repository, and `run` uses one probe for its re-sweep and
reads the table afresh for each pre-unlock and pre-remove check. Where the
table cannot be read the worktree is held back as `process-probe-failed`. A
process whose working directory was removed, which Linux's `lsof` lists as
`<path> (deleted)`, still counts as working in `<path>` while nothing is at
`<path>` again; a gone path is matched through the links above it. A
host or test supplies its own probe.
Nothing is ever killed.

When the provider's CLI is missing or signed out, or a lookup fails, the
sweep keeps going on what git alone can tell it: see
[When a lookup fails](#when-a-lookup-fails).

Every branch delete names the full sha the sweep judged. `update-ref -d` and
the pinned `--force-with-lease` push both refuse when the branch has moved
since, so a commit pushed while you read the plan survives it. Just before a
local delete, `clean` also refuses a branch that a worktree has checked out or
that a rebase or bisect in progress uses, as `git branch -D` does.

## When a lookup fails

A sweep asks three things of the outside world: `git fetch` for the remote's
current state, `git ls-remote` for its branches, and `gh` or `glab` for pull
requests. Any of them can fail: the network is down, the repository was
renamed or deleted, the signed-in account cannot see it, a rate limit.

The rule is that a failed lookup costs only what it would have told you. The
rows that did not need it are judged as usual, the rows that did are judged
without it, and the repository carries a `note` saying what was missing. Only
a failed fetch costs the whole repository.

| What failed | What you get |
| --- | --- |
| `gh api` / `glab api` (the PR listing) | Every row is judged on git evidence. Remote branches with no known PR, and local branches [picked by age](#pick-by-age), need `--allow confirm-open-pr` to delete. One note on the repository. |
| The PR lookup by tip commit (`gh api …/commits/<sha>/pulls`) | The row is judged as if no PR held its tip, with a note that says it was not looked up, and no other row is looked up by commit. One note on the repository, with the reason and the count. Not asked when the listing failed. |
| `gh` / `glab` not installed, or `auth status` fails (signed out, or no network: `gh` does not tell them apart) | The provider is never asked, so this is treated like a failed listing: every row is judged on git evidence, remote branches with no known PR and local branches picked by age need `--allow confirm-open-pr` to delete, and a note on the repository says why. Pass `--provider none` if the remote has no pull requests, so there is nothing to check. A local sweep, with no remote branch to gate, says it once for the whole sweep, in the line under the report, and `clean` says it once on stderr. |
| `gh` / `glab` does not answer: 15 seconds for `--version` or `auth status`, 60 for any other call | It is stopped. The first reads as not signed in, or cannot reach the host; the second as a listing that failed, whose reason says it timed out. |
| `git ls-remote`, after a fetch that worked | Remote branches are read from the refs that fetch just wrote. A note on the repository and on each remote row. |
| `git ls-remote --tags`, for a submodule whose tags alone hold unpushed commits | The tags count as not pushed, so the worktree is `review` with `abandon-unmerged`. |
| `git ls-remote`, in `clean`'s re-check of an `--offline` plan | The run is refused before anything runs. The refs on disk are what the re-check is there to replace, and `clean` does not delete on a remote it cannot ask. |
| `git fetch` (of the repository alone, not of its submodules) | The repository is an error with no rows. Every row would otherwise be judged against an older default branch than the one you asked for. The error names the remotes, and the cause when it is `auth`, `timeout` or `network`. |

### A fetch that waits on a credential

Nothing `repo-cleaner` runs may prompt. Every git call it makes runs with:

| Variable | What it stops |
| --- | --- |
| `GIT_TERMINAL_PROMPT=0` | git asking for a username or password on the terminal |
| `GCM_INTERACTIVE=never` | Git Credential Manager opening a prompt |
| `SSH_ASKPASS_REQUIRE=force`, `SSH_ASKPASS=false` | ssh (OpenSSH 8.4 and later) asking for a key's passphrase, a password, or whether to trust a new host key: it asks `false`, which answers nothing |

So a remote that needs a credential git or ssh cannot get without asking
fails at once, with `auth`. Your `core.sshCommand`, `GIT_SSH_COMMAND`,
`GIT_ASKPASS` and `core.askPass` are left alone, and so is ssh when
`SSH_ASKPASS` is already set: each may be a script that answers.

A credential helper can still block, waiting on a prompt nobody sees, so each
repository's fetch has a time limit: three minutes, or `--fetch-timeout <s>`.
Past it the fetch is stopped and that repository fails with `timeout`. Each
`git ls-remote` has the same limit. Either way, the rest of the sweep is judged
as usual.

```console
$ repo-cleaner status --all --fetch-timeout 60 ~/work
~/work/api  (default main, origin, not fetched)
  error: fetch of origin failed (timeout): no answer in 60s, so it was stopped; a credential helper may be waiting on a prompt, or the fetch needs a longer time limit.

~/work/web  (default main, origin, not fetched)
  error: fetch of origin failed (auth): could not read Username for 'https://github.com': terminal prompts disabled

~/work/cli  (default main, origin)
  branch  feat/flags  delete   fully merged into origin/main
          git update-ref -d refs/heads/feat/flags 9c1e27aa…

1 to delete, 0 to review, across 3 repositories (2 unreadable).
```

Which credential helper to use is yours to choose. With `gh` signed in,
`gh auth setup-git` makes it the helper for GitHub.

Only git itself is stopped at the time limit. The sweep runs git
synchronously, and only an asynchronous run can stop a whole process group,
so a credential helper, `git-remote-https` or `ssh` that git started can
outlive it until it gives up. A later fetch of the same repository can then
find a ref still locked.

### Example: a repository `gh` cannot see

The remote names a repository that was deleted, or that your account cannot
read. In 0.18 and earlier the repository came back as an error, and none of
it was judged:

```console
$ repo-cleaner status --all --offline
~/work/app  (acme/app, default main, origin, not fetched)
  error: GitHub has no such pull request, issue or repository, or you cannot see it.

0 to delete, 0 to review, across 1 repository (1 unreadable).
```

Now the merged branch is still found, and the note says what was missing:

```console
$ repo-cleaner status --all --offline
~/work/app  (acme/app, default main, origin, not fetched)
  note: Listing PRs with `gh api` failed (GitHub has no such pull request, issue or repository, or you cannot see it.); judged on git evidence alone.
  branch  feat/login         delete   fully merged into origin/main
          git update-ref -d refs/heads/feat/login 44d2db93…
  remote  origin/feat/login  delete   fully merged into origin/main; needs --allow confirm-open-pr
          git push --force-with-lease=refs/heads/feat/login:44d2db93… origin :refs/heads/feat/login

2 to delete, 0 to review, across 1 repository.
```

When the remote may have no pull requests at all, the note also suggests
`--provider none`: for a host `auto` could only guess was GitHub, or a local
path swept with `--provider github`. Under `auto`, a local path gets no
provider in the first place.

### Why the remote branch needs `confirm-open-pr`

Deleting the head branch of an open pull request closes that pull request.
When the listing works, `repo-cleaner` knows which branches have one. When it
failed, or could not run because `gh` is missing or signed out, it cannot
tell, so it does not delete a remote branch on its own say:

```console
$ repo-cleaner clean --all --offline --yes
repo-cleaner clean: ~/work/app: Listing PRs with `gh api` failed (GitHub has no such pull request, …); judged on git evidence alone.
skipped  remote:origin/feat/login — not-allowed (needs confirm-open-pr)
ok       branch:feat/login — git update-ref -d refs/heads/feat/login 44d2db93… (ref does not resolve)

deleted: 1 local branch
skipped 1, not deleted: 1 not-allowed (--allow confirm-open-pr)
status: complete
```

The local branch went; the remote branch stayed. To go on, pick one:

- Fix the lookup (install `gh`, sign in, check the remote URL) and run again.
- Pass `--provider none` if this remote has no pull requests at all, so there
  is none to lose.
- Check for open pull requests yourself, then pass `--allow confirm-open-pr`.

The same happens when `gh` is not installed or not signed in. Nothing was
asked, so nothing can rule out an open pull request:

```console
$ repo-cleaner status --all --offline
~/work/app  (acme/app, default main, origin, not fetched)
  note: Could not check for open PRs: `gh` is not installed, so deleting a remote branch needs confirm-open-pr. Install `gh`, or pass `--allow confirm-open-pr` once you have checked.
  branch  feat/login         delete   fully merged into origin/main
          git update-ref -d refs/heads/feat/login 255acd56…
  remote  origin/feat/login  delete   fully merged into origin/main; needs --allow confirm-open-pr
          git push --force-with-lease=refs/heads/feat/login:255acd56… origin :refs/heads/feat/login

2 to delete, 0 to review, across 1 repository.
```

`--provider none` is how you say the remote has no pull requests: then there
is no lookup, no note and no gate.

### `--offline` reads what is already on disk

`--offline` does not fetch, and reads remote branches from the
remote-tracking refs (`refs/remotes/<remote>/`) instead of asking the remote
with `git ls-remote`. So judging works with no network and with a remote that
no longer exists. In 0.18 and earlier it still called `git ls-remote`, and a
remote that could not be read failed the whole repository:

```console
$ repo-cleaner --remote --offline --provider none            # 0.18 and earlier
~/work/api  (default main, origin, not fetched)
  error: git ls-remote: The remote '/srv/git/api.git' does not exist or is not a git repository. …
```

```console
$ repo-cleaner status --all --offline --provider none        # now
~/work/api  (default main, origin, not fetched)
  branch  feat/login         delete   fully merged into origin/main
          git update-ref -d refs/heads/feat/login 255acd56…
  remote  origin/feat/login  delete   fully merged into origin/main
          git push --force-with-lease=refs/heads/feat/login:255acd56… origin :refs/heads/feat/login

2 to delete, 0 to review, across 1 repository.
```

`--offline` still asks `gh` or `glab` about pull requests. Add
`--provider none` to judge with no network at all.

The refs on disk can be stale. A remote-tracking ref stays until the next
`git fetch --prune`, so a branch the host deleted after its pull request
merged still shows in the report, and a branch someone pushed to since shows
its old tip. That is fine for a report, but `clean` deletes on the remote, so
before it does, its re-check asks the remote itself with `git ls-remote`. A
branch the remote no longer has is skipped as gone, and one whose tip moved
is skipped too:

```console
$ repo-cleaner clean --remote --offline --provider none --yes
skipped  remote:origin/feat/search — gone (no longer in the sweep)
ok       remote:origin/feat/cart — git push … origin :refs/heads/feat/cart (ls-remote lists nothing)

deleted: 1 remote branch
skipped 1, not deleted: 1 gone
status: complete
```

The preview does the same, so `--dry-run` shows what the run will do. If the
re-check's `git ls-remote` fails, nothing runs, `--dry-run` included.
A remote branch you `--spare` (see [Pick and spare](#pick-and-spare)) that is
gone from the remote refuses the run instead, because you spared it for what
it held. `git fetch --prune` drops the stale tracking refs, so the report
stops showing them.

### In the library

The same information is on the result, for a host to show or act on:

- `RepoSweep.notes`: one sentence for each lookup the repository was judged
  without. Empty when everything answered.
- `RepoInfo.provider.listError`: the provider's own reason, when its listing
  failed. `RepoInfo.notAsked`: the host and the CLI, when `auto` asked no
  provider because the CLI is not signed in there.
- `Preview.notes` (`check`) and `RunOptions.onNotes` (`run`): the same notes
  from their re-checks. A re-check that sweeps again can meet a failure the
  first sweep did not. `check` given the sweep (`CheckOptions.sweep`) reports
  that sweep's notes, plus those of each repository it sweeps again because
  the sweep read its remote branches from disk.
- `Step.gone` on a receipt step, and `RunSummary.gone`: a remote branch
  someone deleted between the re-check and the run's push, counted apart from
  what the run deleted.

```ts
import { sweep } from '@osdlc/repo-cleaner'

const result = sweep(['.'], { remotes: [''], offline: true, provider: 'github' })
for (const repo of result.repos) {
  if (repo.error !== null) {
    console.log(`${repo.path}: could not be swept: ${repo.error}`)
    continue
  }
  for (const note of repo.notes) console.log(`note: ${note}`)
  console.log(`listError: ${repo.repo?.provider?.listError ?? '(none)'}`)
  for (const row of repo.rows) console.log(row.id, row.verdict, row.risks.join(', ') || '-')
}
```

```text
note: Listing PRs with `gh api` failed (GitHub has no such pull request, …); judged on git evidence alone.
listError: GitHub has no such pull request, issue or repository, or you cannot see it.
worktree:/Users/me/work/app keep -
branch:feat/login delete -
branch:main keep -
remote:origin/feat/login delete confirm-open-pr
remote:origin/main keep -
```

The local branch needs no grant: deleting it closes no pull request. The
remote branch carries `confirm-open-pr`, so `check` drops it unless that risk
is allowed.

A `PrProvider` you write reports a failure by returning `null` or by
throwing; either becomes `listError` and a note. Return an empty list only
when the provider answered and there are no pull requests.

The decision behind this is
[D-UVUH](docs/planning/decisions/D-UVUH-failed-lookups.md).

## Plan and clean

```bash
repo-cleaner clean                                   # look, show the steps, ask, delete
repo-cleaner clean --worktrees --yes                 # no question
repo-cleaner plan -o plan.json                       # save the plan to review or edit
repo-cleaner clean --plan plan.json --pick branch:feat/x
repo-cleaner plan | repo-cleaner clean --plan - --yes
```

A plan holds every row with a fingerprint of the evidence behind its verdict,
and the sweep options it was made with. The rows judged `delete` run, and
the rows picked; the blocked and structural rows are there so a pick of one
is skipped with its reason. `clean`
either sweeps and plans in memory, or reads a plan with `--plan`. A plan of an
older version is refused, not translated: sweep again.

Before it deletes anything, `clean` sweeps again, with the plan's options, and
drops a row that is gone (`gone`), that can no longer be deleted (`blocked`,
`keep`, or `held` for a branch whose worktree this run does not remove), that
was not picked and was not `delete` both in the plan and now (`needs-pick`),
whose evidence moved (`changed`), or that carries a risk you did not `--allow` (`not-allowed`). The
re-check reads only the kinds the selected rows are in, so running a plan of
local rows does not compare every remote branch again, and it fetches when the
plan's sweep did, so it judges against the same, current default branch.
It looks pull requests up again too, with the plan's provider, and an answer
that differs counts only where a verdict rests on it: a branch git alone proves
merged runs whether or not its pull request was found, but one that has an
open pull request now is dropped, picked or not. A row the plan
judged on a merged pull request is not deleted on git evidence alone: when the
re-check cannot look the pull request up (`gh` missing, signed out or
offline), the row is dropped, and its detail says so: `PR #7, which the plan
judged it on, could not be looked up again (`gh` is not installed)`.

On yes it runs only the steps it showed: spared remote tips first, then with
`--archive` the archives, then worktrees, local branches and remote branches,
in that order. Branch
deletes are compare-and-swap and every step is verified.

A step that fails is marked `failed`, and the steps that depend on it are
marked `skipped`, with the failed step named in the receipt's `error`. Every
other step runs, so one worktree that cannot be removed no longer leaves the
rest undone.

| Failed step | Skipped | Why |
| --- | --- | --- |
| `verify-remote` (a spared tip moved or is gone) | every later step: the run stops | the plan's premise no longer holds |
| `archive` | every other step in the same repository | nothing is deleted that was not saved |
| `unlock-worktree` | that row's `remove-worktree` or `prune-worktrees` | it is still locked |
| `remove-worktree`, `prune-worktrees` | the `delete-branch` of the branch that worktree held, and a repository-wide prune | the branch was deletable only because its worktree was going; the prune counted on the removal |
| `delete-branch` | the same branch's `delete-remote` in the same repository | the remote copy may be the one the plan relied on |
| any | nothing in another repository, and no unrelated row | independent |

A step skipped for a skipped step names the failed step at the root. The run
still ends `failed` (exit `11`) when any step failed. Every run ends with what
it did:

```text
deleted: 1 worktree, 3 local branches, 2 remote branches, 1 stale worktree pruned
freed: 1.3 GB (1 worktree)
skipped 2, not deleted: 1 needs-pick (name with --pick), 1 duplicate
status: complete
```

A run with a failure adds a line such as `9 steps ran, 1 failed, 2 skipped`; a
run stopped by a spared tip says how many rows did not run instead.

`freed` is the disk space of the worktrees the run removed, each read with
`du -sk` just before its removal and kept on its `remove-worktree` step as
`freedBytes` in the receipt. A failed removal frees nothing, and a pruned
worktree's directory was already gone, so neither counts. A size `du` could
not read (it failed, or ran past 60 s) is `freedBytes: null`, and the line
says `freed: at least 4.2 GB (2 worktrees, 1 not measured)`. `--format json`
carries the totals as `summary.freedBytes` and `summary.unmeasured`. A dry run
measures nothing.

A sweep judges a repository's remote branches in one of its checkouts (see
[Looking](#looking)). Two clones it cannot match by name, such as two clones
of one local path, and any two clones with `--offline`, list the same remote
branches; `clean` deletes each once and drops the other clone's row as
`duplicate`, or as `spared` when the branch is spared through the other clone.
Remotes are compared by the push URL git uses, with `url.*.insteadOf` applied,
or by the current name the plan has for them.

A receipt records every step and is rewritten after each one. With
`--plan plan.json` it goes beside the plan, as
`plan.receipt-<timestamp>.json`. `--receipt <file>` puts it anywhere. A run
that swept, or read its plan from stdin, writes a receipt only when
`--receipt` names one; the printed steps are its record.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Looked or saved; or `clean` ran, was declined, or had nothing to do |
| `1` | Failed against the state it found: an unreadable plan, a row not in it, a spared branch that moved |
| `2` | Cannot run as typed: no phase named, an unknown flag, a malformed row, a refused combination, `clean` with nobody to ask and no `--yes` |
| `10` | Nothing to sweep: no target named a repository |
| `11` | `clean` had a failed step; the receipt says which, and which steps it skipped. A failed spared-tip check stops the run |

## As a library

```ts
import { check, plan, render, run, sweep } from '@osdlc/repo-cleaner'

const result = sweep(['/Users/me/work/api'], { remotes: [''] })
for (const row of result.repos[0]?.rows ?? []) {
  console.log(row.id, row.verdict, row.why, row.risks)
}

const preview = check(plan(result), {
  select: ['branch:spike/cache'],
  allow: [{ risk: 'abandon-unmerged', row: 'branch:spike/cache' }],
})
process.stdout.write(render.preview(preview))
const receipt = run(preview)
```

| Export | What it does |
| --- | --- |
| `sweep(targets, opts?)` | Resolve the targets and judge every row. Options as on the command line: `only`, `remotes` (a name, `''` for the default remote, `*` for every remote), `fetch`, `offline`, `fetchTimeoutMs` (default `DEFAULT_FETCH_TIMEOUT_MS`, three minutes), `against`, `provider`, `branch`, `mine`, `authors`, `sizes`, `maxDepth`, plus `sizeTimeoutMs`, `cwd`, `cacheDir`, `annotate`, `onProgress`, `onWarn`, and the injectable `git`, `gh`, `glab`, `ssh`, `du` runners and `probe` |
| `plan(sweep)` | Every row, fingerprinted, with the sweep's options |
| `check(plan, approval, opts?)` | Resolve `{ select, pick, spare, allow, pickReviewBefore }` against the plan, sweep again, and return a `Preview`: the steps, the rows dropped and why, the allows no row needed, and `notes`, what the re-check judged without. `pickReviewBefore`, a `Date`, picks every `review` local branch last committed to and last moved before it; the preview's `approval.aged` lists them with those dates. Such a row needs `confirm-open-pr` when its pull requests could not be looked up. Deletes nothing |
| `pickedByAge(plan, before)`, `parseAge(text)` | The plan rows `pickReviewBefore` picks, before `check` drops those it cannot run; a duration such as `30d` in milliseconds |
| `run(preview, opts?)` | Sweep once more and take the preview's steps, writing a `Receipt` (to `receiptPath` after every step, when given). `onNotes` hears what its own re-check judged without. Each worktree it removes is measured with `du` first, into the step's `freedBytes` |
| `inspectWorktree(path, opts?)` | One worktree judged as a sweep judges it, submodules included |
| `candidatesOf(sweep)` | The sweep's deletable or objecting rows as plain data (`CleanCandidate`): id, kind, path, evidence, fingerprint, `requires`, blockers, risks, and the row's `notes` (on a blocked row, one per blocker) |
| `removeCandidate(candidate, opts?)` | Delete one candidate as `run` takes one row: archive first with `archive`, the live-process, unsafe-force and worked-on (`operation-in-progress`, `head-moved`) checks, the removal, its verification. Returns a `CandidateRemoval` (`ok`, `steps`, `error`, `reason`, and `archiveFailed` for a failed archive push, which a host should treat as fatal). `reason` is `error` as a code with its facts, such as `{ code: 'prune-drops-others', others }` or `{ code: 'live-process', path, processes }`; `REMOVAL_CODES` lists every code and `RemovalReason` documents each. With `inRun`, the paths of the repository's other worktrees in the caller's run, a `git worktree prune` for the candidate keeps their records: each is locked for the prune and unlocked after, so it goes only by its own removal. What the prune would drop is read from `git worktree prune --verbose --dry-run` (typed-git's `worktreePrune({ dryRun: true, strict: true })`), run with `LC_ALL=C` and after the locks are taken, so a record `git worktree list` does not show (one whose `gitdir` file is missing) counts too; a prune that would drop any record outside `inRun` is refused, and a worktree no longer registered completes as gone. The dry run must list the candidate itself and every line it prints must be read, or the prune is refused as `prune-unreadable`. With `archived`, an `archiveCandidates` answer, nothing is pushed, and a candidate whose unlanded work it does not hold as it is now is refused. Never throws for a refused or failed delete |
| `prunableWorktrees(git)` | What a `git worktree prune` would drop now, as git says (`git worktree prune --verbose --dry-run`, through typed-git's strict `worktreePrune`): each record's admin id and folder, the checkout its `gitdir` file names (null when that file is missing, so `git worktree list` does not show it), and git's reason. A locked worktree is not in it. Runs with `LC_ALL=C` and reads both streams, as git 2.34 prints its `Removing worktrees/` lines on stdout and 2.35 and later on stderr; throws `PruneListUnreadable`, naming the first, for any other non-blank line on either |
| `archiveCandidates(candidates, opts)` | Push one archive of the unlanded work of one repository's candidates, as `run` does, and check the remote has it. Returns a `CandidateArchive`; throws when it cannot be made. Deletes nothing |
| `archiveProblem(candidate, archived)` | Why a candidate may not be deleted on that archive, or null when it may |
| `mayContribute(candidate)` | True when a candidate holds work an archive could hold; never a worktree whose directory is gone |
| `noRemote(repo)` | The refusal of an archive for a repository with no remote |
| `readPlan`, `writePlan`, `PlanSchema` | Plans on disk |
| `fingerprint`, `sameFingerprint` | The evidence a row rests on and the rule that compares two of them |
| `writeJsonAtomic`, `busyHolders` | The atomic JSON write the receipt uses; the holders of a worktree that are not idle shells |
| `render` | The command line's formats: `text`, `json`, `summary`, `commands`, `preview`, `receipt` |
| `defaultProcessProbe`, `providers` | The defaults a host can wrap or replace |
| `startMs`, `PS_LSTART_ENV` | A process start time as `ps -o lstart` prints it, in epoch milliseconds (NaN for other text), and the environment to run that `ps` under so it prints UTC in English |
| `RepoCleanerError` | Every refusal, with a `code`: `conflict`, `bad-input`, `not-found`, `ambiguous`, `spared-changed`, `bad-plan` |

A row is a `WorktreeRow`, `BranchRow` or `RemoteRow`, told apart by `kind`:

```ts
interface Row {
  kind: 'worktree' | 'branch' | 'remote'
  id: RowId // 'worktree:/p', 'branch:feat/x', 'remote:origin/feat/x'
  name: string // the path, the branch, `<remote>/<branch>`
  verdict: 'delete' | 'review' | 'keep' | 'blocked'
  action: 'remove' | 'prune' | 'delete' | null // null: never deleted
  why: string
  risks: Risk[] // gathered over the row's submodules
  blockers: Blocker[] // non-empty exactly when verdict is 'blocked'
  commands: string[]
  notes: string[] // what is unclear, or what to do about a blocker
  evidence: WorktreeEvidence | BranchEvidence | RemoteEvidence
}
```

`evidence` is typed for each kind: a worktree's `path`, `branch`, `head`,
`dirtyFiles` and `unpushedCommits` (or `readError`, when it could not be read),
lock and process evidence, and `submodules`;
a branch's `sha`, `upstream`, `track`; every kind's `merged`, `pr`,
`uniqueCommits` and landing evidence.

`sweep` never throws for a repository it cannot read: that one comes back
with `error` set, because a fan-out must not end on its first bad entry. A
lookup that only adds evidence (a pull request listing, or `ls-remote` after
the fetch) costs that evidence and not the repository: its rows are judged
without it, and the repository's `notes` say what was missing. It
throws a `RepoCleanerError` for options that contradict each other, as the
command line refuses them, before reading anything. `check` throws for an
approval that contradicts itself, names a row the plan does not have, or
spares a remote branch that moved; nothing has been touched when it does.

### Adding knowledge the library does not have

Every row carries the evidence behind its verdict, and `notes` is a list of
sentences rather than a finished string. That is deliberate: a host that knows
something git does not — an issue tracker, a task corpus — passes `annotate`
to `sweep`, `check` and `run`, and re-ranks the rows or appends its own
sentence, instead of reaching into classification. Because the same hook runs
in every re-check, the rows a run checks are the rows the host planned from.

This works because of how the ladder is ordered. Every verdict the sweep
reaches on its own evidence outranks anything a host could contribute, so a
host rarely has to veto one. It mostly sharpens the rows left at `keep` or
`review`. A worktree the host holds back keeps its branch: the sweep applies
that rule after the hook.

### Taking one candidate at a time

A host that runs its own phases (discover, object, re-check, delete) uses
`candidatesOf` and `removeCandidate` instead of `plan`, `check` and `run`. The
host re-checks a candidate by sweeping again and comparing `fingerprint` with
`sameFingerprint`, the earlier one first, and turns `blockers` and `risks` into its own objections. It
deletes what a branch `requires` (its worktree) first. `removeCandidate` keeps the safety model of
`run`: a risk not in `allow` is refused, and with `archive` the push is made
and verified before the delete, one archive per candidate. To push one archive
per repository, before the host deletes anything, pass its candidates to
`archiveCandidates`, then its answer to each `removeCandidate` as `archived`.

## Providers (prototype)

Pull request evidence comes from a provider. Classification reads the same
fields whichever one answered: number, state, head branch, head commit, target
branch. A provider can also look PRs up by commit (`prsForCommit`), for
[a branch whose name finds none](#finding-a-branchs-pull-request).
`--mine` and `--author` read the author's login too, and `--mine` asks
the provider which account it is signed in as, once per host: `gh api user`
and `gh api user/emails`, or `glab api user` and `glab api user/emails`. A
provider of your own can leave `whoami` out; `--mine` then goes by email.

| Provider | CLI | Listing |
| --- | --- | --- |
| `github` | `gh` | `gh api graphql` for `<host>/<project>`, through `@osdlc/typed-gh`: every open PR (up to 1000), then the newest 300 of any state. gh 2.4.0 and later |
| `gitlab` | `glab` | `glab api projects/<path>/merge_requests`, 100 a page: every opened MR (up to 1000), then the newest 300 of any state |

Open PRs are what gate a delete, so they are read on their own and an old open
one is found however many newer PRs there are. Merged and closed PRs past the
newest 300 are not read; they only prove that work landed, so a branch whose
merged PR is that old falls back to ancestry or a patch match. A listing that
stops at the open-PR cap is incomplete.

The PRs a fork opens live in its parent, so for a fork on GitHub the parent's
PRs whose head repository is the fork are listed too, under the same caps, and
count for the fork's branches. A parent listing that fails or stops at a cap
leaves the listing incomplete, as does a fork whose parent cannot be named.
For an incomplete listing the repository carries a note, and a remote branch
with no PR found needs `confirm-open-pr` to delete, as after a failed listing.

The GitHub provider names the repository the sweep judges (`--repo`), not the
one `gh` would pick from the checkout's remotes, which prefers `upstream` over
`origin`. The `gh api repos/<owner>/<name>` call that reads a repository's
fork status also gives its current name and host, which follow a rename; a
sweep keys duplicate checkouts by them, and a fork's pull requests in its
parent are matched by its current owner as well as the one in the URL. GitLab
does not yet, so its checkouts are keyed by the URL.

`--provider auto` (the default) reads each remote's host, and local rows use
the default remote's provider, with or without `--remote`. In a sweep with no
remote rows, a host other than github.com or gitlab.com is asked only when its
CLI is signed in to that host; if it is not, the host gets no provider: nothing gates a
local branch, so a host that may be no forge at all is left alone. The line
under the report names the host, and what to do if it is a GitHub Enterprise or
a GitLab server. `ssh.github.com` is read as github.com, and
`altssh.gitlab.com` as gitlab.com. Otherwise
`auto` goes by the name: a remote that names no host (a local path or `file://`) gets no provider, since
it can have no pull requests; a host with `gitlab` in its name is GitLab; any
other is GitHub, which is what the tool did before providers existed. Name one with `--provider github|gitlab` for a host the
name does not give away, or `--provider none` to skip pull requests. A plan
records the choice, so `clean` re-checks with the same provider.

GitLab maps onto the same evidence: `opened` and `locked` are `OPEN`, `merged`
is `MERGED`, `closed` is `CLOSED`, `sha` is the head commit and `target_branch`
the base. A merge request from a fork (source project is not the target
project) is dropped, as a cross-repository PR is on GitHub. The project path is
read off the remote URL with its groups (`group/sub/name`), and `glab` is asked
for that host with `--hostname`.

Not done yet:

- Gitea, Forgejo and Bitbucket.
- Mapping a self-hosted host to a provider in config; today it is the host
  name or `--provider`.
- Auth edge cases. A token without API scope, or a rate limit, is a failed
  listing: the rows are judged on git evidence with a note (see
  [When a lookup fails](#when-a-lookup-fails)). `glab` signed in only to a
  different host than the remote's reads as not signed in for that host,
  which gates remote deletes the same way. `gh` is asked about the remote's
  own host too, and a github.com repository is never looked up on another
  host. For a host `gh` does not know, which may be an SSH alias, any login
  counts.
- Squash metadata. GitLab reports `squash_commit_sha`; it is not used, so a
  squashed MR proves landing only by its head commit, as on GitHub.
- GitLab under a sub-path (`https://host/gitlab/group/proj`). The URL does not
  say where the install ends and the project begins, so the whole path is read
  as the project, `glab` is asked for a project that does not exist, and the
  listing fails. The rows are judged on git evidence with a note, and a remote
  branch needs `--allow confirm-open-pr` to delete.

## Runtime dependencies

`git` on `PATH`, and `gh` (or `glab` for GitLab) for pull request evidence.
Without it, deleting a remote branch needs `--allow confirm-open-pr`, or
`--provider none` for a remote with no pull requests (see
[When a lookup fails](#when-a-lookup-fails)). Authentication is the CLI's
own — this package reads no token.

## Running from a checkout

To try a change to repo-cleaner with the `repo-cleaner` already on your PATH, link a
checkout of this package:

```sh
repo-cleaner dev link ~/src/osdlc/packages/ts/repo-cleaner   # every `repo-cleaner` now runs that checkout
repo-cleaner dev status                             # which code runs, and why
repo-cleaner dev off                                # back to the installed copy
```

`REPO_CLEANER_HOME=<checkout> repo-cleaner …` does the same for one run. The checkout runs
from source under Bun, so it needs `bun` on PATH and the checkout's
dependencies installed and built. The installed copy says which checkout it
hands off to on stderr; `REPO_CLEANER_QUIET=1` silences that line.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
