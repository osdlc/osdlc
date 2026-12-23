/**
 * The full reference `--help --extended` prints: what every option means,
 * the words the report uses, which combinations are refused, and what each
 * exit code means. The README says the same in its own layout; keep the two
 * in step.
 */

const TARGETS = `Targets
  A target is what to sweep:
    a checkout            that repository; a linked worktree sweeps the repository it belongs to
    a directory           every checkout found under it, three levels deep at most;
                          --max-depth changes that
    a remote URL          its remote branches only, through a clone kept in the cache
                          directory (https://, ssh://, file://, or user@host:path)
  No target sweeps the directory you are in, read the same way; in a subdirectory
  the checkout around it tracks, where the search finds no checkout, that checkout.`

const SWEEP = `What to look at (status, plan and clean)
  --local                 Worktrees and local branches. The default when no scope
                          flag is given. Nothing fetched, unless --fetch; pull
                          requests looked up, unless --provider none: three
                          gh calls for a small repository, more for a busy one,
                          and one for each undecided row, up to 50.
  --remote                Branches on the default remote: origin, else the remote the
                          default branch tracks, else the only remote. Fetches it
                          first and looks up pull requests.
  --remote=<name>         Branches on this remote; --remote='*' is every remote.
                          Repeatable, and adds to a bare --remote. Each is fetched,
                          and its branches judged against its own default branch.
  --all                   --local and --remote. With other remotes, write them out:
                          --local --remote=upstream.
  --worktrees             Only worktrees, of the local rows.
  --branches              Only local branches, of the local rows.
  --mine                  With remote rows: only your own remote branches. Yours is
                          one whose pull request your signed-in gh or glab account
                          opened, or whose tip you authored or committed, by email
                          (git config user.email, or one the forge lists for the
                          account). Local rows, each remote's default branch, and a
                          branch whose owner cannot be told (a note says why) are
                          not filtered; the totals count the branches left out.
  --author <login|email>  With remote rows: only this person's remote branches, as
                          --mine does for yours. An email holds an @. Repeatable;
                          with --mine, theirs and yours.
  --max-depth <n>         How many levels below a directory target a checkout may
                          sit and still be found. Default 3, a whole number, 1 or
                          more. A search that stops short says how many directories
                          it left unopened.
  Scope flags add up: --worktrees --remote is worktrees and the default remote's
  branches.

How sure
  --fetch                 Fetch the default remote before judging local rows.
  --offline               No fetch; judge against the remote-tracking refs already
                          on disk. Tips can be stale; clean asks the
                          remote before deleting on it. Pull requests are still
                          looked up; add --provider none for no network at all.
  --fetch-timeout <s>     How long one repository's fetch, or one ls-remote, may
                          take, in seconds. Default 180, a whole number, 1 or more.
                          Past it git is stopped and that repository fails with
                          timeout. Nothing prompts: a remote that needs a credential
                          git or ssh cannot get without asking fails at once with
                          auth.
  --against <remote>      Judge every row against this remote's default branch, as
                          a fork against its parent. Without it, a remote's branches
                          are judged against its own default branch, and local rows
                          against the default remote's.
  --provider <name>       Where pull requests come from, for remote and local rows.
                          auto (by each remote's host), github, gitlab, or none to
                          judge on git evidence alone.
  --branch <name|HEAD>    Only the rows of one branch: its worktree, its local branch,
                          and its remote branches. HEAD is the branch checked out at
                          the target. Never a default branch.

What is shown
  --no-progress           No progress on stderr. On a terminal it is one line that
                          updates in place; elsewhere, a plain line as the sweep
                          starts each repository and each step in it.`

const STATUS = `repo-cleaner status [target...]
  Deletes nothing. Lists each row with its verdict, why, the risks it carries,
  and the command that would delete it.
  --sizes                 Read each worktree's size on disk (du), list rows largest
                          first within each verdict, and total the bytes the delete
                          and review rows would free. Slower: it reads every file
                          under every worktree. status only; plan and clean refuse it.
  --all-rows              Also show keep rows. By default only delete, review and
                          blocked rows are listed. Only with --format text.
  --format text           The report. The default.
  --format summary        Counts per repository: total, merged, delete, prune,
                          review, blocked, keep.
  --format commands       Only the commands of delete rows that carry no risk.
  --format json           Everything, evidence included, for scripts.`

const PLAN = `repo-cleaner plan [target...]
  Sweeps and saves every row, each with a fingerprint of the evidence behind its
  verdict, so it can be reviewed now and run later with clean --plan.
  -o, --out <file>        Where the plan goes; - (the default) is stdout.`

const CLEAN = `repo-cleaner clean [target...]
  Sweeps (or reads --plan), checks every row again, shows the steps, asks, then
  deletes, compare-and-swap, verifying each step. A failed step skips only the
  steps that depend on it. Every row judged delete runs, and each row picked.
  Ends with what it deleted and the disk space the removed worktrees freed, each
  measured with du just before its removal (freed: 4.2 GB (2 worktrees)); a size
  du could not read makes it "at least". A dry run measures nothing.
  --pick <row>            Also run this row: a review row, or a kept row with an
                          action (an open pull request), never runs otherwise. A
                          picked row still needs --allow for its risks. A blocked
                          row is skipped. Repeatable.
  --pick-review-older-than <duration>
                          Also run every review local branch whose last commit and
                          newest reflog entry are older than this, measured from
                          now: 12h, 30d, 6w (at most 100 years). Risks still need
                          --allow, --spare leaves a row out, and --archive
                          archives each first; without it, git gc may drop the
                          commits. A branch whose pull requests could not be
                          checked needs --allow confirm-open-pr. Worktrees and
                          remote branches are never picked by age.
  --spare <row|glob>      Leave this row, or every row the glob matches, alone. A
                          glob matches row names, a remote branch's name without
                          its remote, and a worktree's branch; * stays within a /, ** does not. A
                          remote branch spared by name is still checked: if its tip
                          moved or it is gone since the plan, the run stops before
                          deleting anything. Sparing a worktree also spares its
                          branch. Repeatable.
  --allow <risk>          Accept this risk for every row that carries it, however
                          the row was chosen.
  --allow <risk>=<row>    Accept it for that one row only.
  -i, --interactive       Choose the rows from a checklist: delete rows ticked,
                          review rows not, keep and blocked rows shown but not
                          selectable. A ticked row's risks are asked for by name.
                          Needs a terminal.
  --archive               Push unlanded work to an archive branch on the default
                          remote before deleting; then --allow discard-archived
                          stands for abandon-unmerged and discard-changes.
  --archive-exclude <glob>  With --archive, leave these files out of a snapshot.
  --plan <file|->         Clean a saved plan instead of looking now (- reads stdin).
                          Rows whose evidence changed since the plan are dropped.
  -y, --yes               Do not ask. Without it, and with no terminal to ask on,
                          clean refuses.
  --dry-run               Check and show the steps, then stop.
  --receipt <file>        Write a record of every step, rewritten after each one.
                          Default: next to a --plan file; none otherwise.
  --format text|json      How the steps and the outcome are shown.`

const CACHE = `repo-cleaner cache [list | remove <url>... | remove --all]
  Lists or removes the clones kept for remote URL targets. A removed clone is
  cloned again by the next sweep of its URL; a plan that names it cannot run.`

const WORDS = `Rows
  One thing that could be deleted, named <kind>:<name>:
    worktree:<path>         a linked worktree: removed with git worktree remove, or,
                            when its directory is already gone, its record pruned
    branch:<name>           a local branch, deleted with git update-ref -d <sha>
    remote:<remote>/<name>  a branch on a remote, deleted by a push with a lease
  A bare name or path works when only one row has it.

Verdicts
  delete    Its work is on the default branch, or it is otherwise safe to lose.
            clean deletes it, once its risks are allowed.
  review    The signals are mixed, or it holds work. Deleted only when picked and
            its risks are allowed.
  blocked   Something rules removal out: a lock, a running process, a submodule
            that cannot be read, hidden index flags, a nested repository, a branch
            checked out twice. Never deleted; fix the cause and sweep again.
  keep      Structural (the default branch, the current checkout, the primary
            worktree, a branch a rebase or bisect in progress uses): never deleted. Or in use (an open pull request): deleted
            only when picked and confirm-open-pr is allowed.
  prune     Shown for a delete row whose worktree directory is already gone: only
            the stale record goes.

Risks (approve each by name with --allow)
  abandon-unmerged   Commits that are not on the default branch, or a worktree's
                     (or its submodules') commits and stashes that no remote has.
  discard-changes    Uncommitted or untracked files in the worktree or any of its
                     submodules.
  discard-archived   With --archive, stands for abandon-unmerged and discard-changes on
                     a row whose work the archive holds. Files the snapshot leaves out
                     (secret-shaped, --archive-exclude, over 10 MiB) keep discard-changes;
                     a worktree's submodule work keeps both risks.
  confirm-open-pr    The branch has an open pull request, or open pull requests could
                     not be checked (the CLI is missing or signed out, or the listing
                     failed); deleting the remote branch closes it. In the second
                     case, needed for remote branches and those picked by age.
  A worktree's submodules are part of it: one --allow on the worktree row covers
  the same risk in every submodule.`

const CONFLICTS = `Refused before anything is deleted (exit 2)
  A combination is refused when it contradicts itself, or when one of its options
  would have no effect. Most are refused before anything is swept; a row named
  two ways (a bare name and its id), and an --allow for a row, are checked
  against the plan, after the sweep.
    no phase named: the bare command explains the phases
    a target that is no directory but a remote's name: write --remote=<name>
    --all with --remote=<name>
    the same row in --pick and --spare
    --allow <risk>=<row> for a spared row
    -i with --pick or --pick-review-older-than, or with --plan -
    --pick-review-older-than with a scope that has no local branches
    a picked or spared row of a kind the scope leaves out
    a picked or spared row that is not one of --branch's rows
    --branch with more than one target, or with a remote URL, or a default branch
    --plan with targets, scope flags or sweep options: the plan already fixed them
    --plan - without --yes or --dry-run: stdin carries the plan, so nothing can ask
    --yes with --dry-run
    --receipt with --dry-run
    --fetch with --offline; --fetch with remote rows only
    --offline, --mine or --author without remote rows
    a remote URL target with --worktrees or --branches, with --offline, or mixed
      with checkout targets
    --all-rows with any --format but text
    --sizes with plan or clean: it is a status flag

Refused after the sweep, before deleting (exit 1)
    a picked, spared or allowed row the plan does not have
    a row name that matches rows in more than one repository
    a spared remote branch that moved since the plan, or that the re-check no longer finds
    --pick-review-older-than with a plan that does not record commit dates

A repository that cannot be read is an error row, and the rest are swept
    a remote it does not have, or several remotes and none of them the default
    --against a remote it does not have
    --provider github or gitlab over remotes on different kinds of host

Allowed, because nothing contradicts
    the same row picked twice: it runs once
    --allow <risk> with --allow <risk>=<row>: the broader one covers it
    --allow for a risk no row that runs carries: the preview lists it as unused
    picking a blocked or keep row: it is skipped and shown with the reason
    a --spare glob that matches nothing`

/**
 * The extended help for each command: its own options, then the shared
 * vocabulary. Shown as the command's long description.
 */
export const REFERENCE = {
  status: [TARGETS, SWEEP, STATUS, WORDS, CONFLICTS].join('\n\n'),
  plan: [TARGETS, SWEEP, PLAN, WORDS].join('\n\n'),
  clean: [TARGETS, SWEEP, CLEAN, WORDS, CONFLICTS].join('\n\n'),
  cache: CACHE,
} as const

/** Exit 2 for `status`, `plan` and `cache`; `clean` adds its own causes. */
const USAGE = 'cannot run as typed: an unknown flag, a refused combination; fix the command line'
const NOTHING = 'no target named a repository'

/**
 * What each command's exit codes mean, shown under "exit codes" in
 * `--help --extended`. Codes not listed keep their shared meaning: see
 * `UNIVERSAL_EXITS` in `@osdlc/cli-tool/command`.
 */
export const EXITS = {
  status: { 0: 'looked: the report is on stdout', 2: USAGE, 10: NOTHING },
  plan: {
    0: 'saved the plan',
    1: 'a repository could not be read; the plan holds the rest, or any other failure',
    2: USAGE,
    10: NOTHING,
  },
  clean: {
    0: 'clean ran, was declined, or had nothing to do',
    1: 'failed against the state it found: an unreadable plan, a row not in it, or any other failure',
    2:
      'cannot run as typed: an unknown flag, a malformed row, a refused combination, or no ' +
      'terminal to ask on; fix the command line',
    10: NOTHING,
    11: 'a step failed; the receipt says which, and which steps it skipped',
  },
  cache: {
    1: 'a URL has no clone, or a clone could not be removed, or any other failure',
    2: USAGE,
  },
} as const satisfies Record<string, Readonly<Record<number, string>>>
