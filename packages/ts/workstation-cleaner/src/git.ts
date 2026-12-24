/**
 * The `git` plugin: repo-cleaner's sweep as candidates, its blockers and
 * risks as objections, `archiveCandidates` in `prepare`, and `removeCandidate`
 * as the delete.
 */

import { existsSync, lstatSync } from 'node:fs'
import { basename, isAbsolute, resolve } from 'node:path'

import { shellJoin } from '@osdlc/command-seam'
import { nodeGuard } from '@osdlc/path-guard/node'
import {
  RISKS,
  archiveCandidates,
  archiveProblem,
  candidatesOf,
  mayContribute,
  noRemote,
  prunableWorktrees,
  removeCandidate,
  sweep,
  type ArchiveOptions,
  type BranchEvidence,
  type CandidateArchive,
  type Blocker,
  type CandidateRemoval,
  type CleanCandidate,
  type LandingEvidence,
  type RemovalReason,
  type Risk,
  type Runners,
  type Step as GitStep,
  type SweepOptions,
  type WorktreeEvidence,
} from '@osdlc/repo-cleaner'
import { Git } from '@osdlc/typed-git'
import { z } from 'zod'

import {
  ExplainedError,
  fromLegend,
  shellQuote,
  SWEEP_AGAIN,
  type Explanation,
  type Legend,
  type TodoItem,
} from './explain.ts'
import { DISCOVER_LIMIT_MS, objector } from './helpers.ts'
import { linkedCheckouts } from './roots.ts'
import { DELETE_LIMIT_MS } from './run.ts'
import {
  FatalRun,
  PLUGIN_API,
  builtIn,
  definePlugin,
  type Candidate,
  type CostDescription,
  type Ctx,
  type DeleteResult,
  type Objection,
  type Plugin,
  type PluginDefinition,
} from './types.ts'

/** Options for {@link gitPlugin} and {@link gitDefinitionWith}, over the runners for `git` and the forge. */
export interface GitPluginOptions extends Runners {
  /** What the sweep judges; the plugin sets `cwd` from the run. */
  sweep?: Pick<
    SweepOptions,
    'only' | 'remotes' | 'fetch' | 'offline' | 'against' | 'provider' | 'branch' | 'cacheDir'
  >
  /**
   * Archive unlanded work to the remote before deleting it: one archive per
   * repository, pushed in `prepare`. A failed archive push stops the run. A
   * caller with its own core sets `ctx.run` to every candidate it will run
   * before the first `prepare` (see `RunCtx.run`).
   */
  archive?: ArchiveOptions | undefined
}

/** What each of the git plugin's codes, holds and failures means, for a person. */
export const GIT_LEGEND: Legend = {
  'locked-worktree': {
    title: 'Worktree is locked',
    means:
      'It was locked with git worktree lock, so git will not remove it. A lock usually means a person or a tool still needs it. It is refused while locked.',
    todo: [
      { text: 'Unlock it once nothing needs it', flag: 'git worktree unlock <path>' },
      SWEEP_AGAIN,
    ],
  },
  'live-process': {
    title: 'A program runs in the worktree',
    means: 'A program is working in the worktree folder. It is refused while one runs.',
    todo: [{ text: 'Stop the programs listed, or wait for them to finish' }, SWEEP_AGAIN],
  },
  'process-probe-failed': {
    title: 'Running programs not known',
    means:
      'Whether a program runs in the worktree could not be checked, for example because lsof failed or timed out. Nobody can say it is unused, so it is refused.',
    todo: [{ text: 'Check that lsof runs on this machine' }, SWEEP_AGAIN],
  },
  'hidden-index-flags': {
    title: 'Files hidden from git status',
    means:
      'Some files are marked skip-worktree or assume-unchanged, so git status may hide edits to them. Whether the worktree is clean cannot be told, so it is refused.',
    todo: [
      {
        text: 'Clear the flags and look at the files',
        flag: 'git update-index --no-skip-worktree --no-assume-unchanged <path>',
      },
      SWEEP_AGAIN,
    ],
  },
  'nested-repository': {
    title: 'Holds another repository',
    means:
      'A folder in the worktree is a git repository of its own, with history this worktree does not track. Removing the worktree would delete it, so it is refused.',
    todo: [
      {
        text: 'Move the nested repositories out of the worktree, or only the .git of one that holds tracked files',
      },
      SWEEP_AGAIN,
    ],
  },
  'submodule-unreadable': {
    title: 'Submodule could not be read',
    means:
      'The state of a submodule could not be read, so it may hold work no remote has. The worktree is refused.',
    todo: [{ text: 'Check the submodules by hand', flag: 'git submodule status' }, SWEEP_AGAIN],
  },
  'worktree-unreadable': {
    title: 'Worktree could not be read',
    means:
      'The worktree could not be read, for example because its index is damaged, so what it holds is not known. It is refused.',
    todo: [{ text: 'Check the worktree by hand', flag: 'git status' }, SWEEP_AGAIN],
  },
  'branch-in-other-worktree': {
    title: 'Branch checked out elsewhere',
    means:
      'Its branch is also checked out in another worktree. Removing this one with its branch would pull the branch from under the other, so it is refused.',
    todo: [{ text: 'Deal with the other worktree first' }, SWEEP_AGAIN],
  },
  'no-remote': {
    title: 'No remote for the archive',
    means:
      'With --archive, work is pushed to the repository’s remote before it is deleted. This repository has no remote, so its work cannot be archived and the row is refused.',
    todo: [
      { text: 'Add a remote to the repository', flag: 'git remote add origin <url>' },
      { text: 'Or run clean without --archive' },
    ],
  },
  'abandon-unmerged': {
    title: 'Commits no remote has',
    means:
      'Deleting it drops commits that are not on the default branch or on a remote, so they cannot be fetched again. It needs your permission.',
    todo: [
      { text: 'Push or merge the commits first, then sweep again' },
      { text: 'Or push them to an archive branch on the remote first', flag: '--archive' },
    ],
  },
  'discard-changes': {
    title: 'Files not committed',
    means:
      'The worktree has modified, staged or untracked files. Deleting it deletes them, and they cannot be got back. It needs your permission.',
    todo: [
      { text: 'Commit and push them, or copy them out, then sweep again' },
      { text: 'Or push them to an archive branch on the remote first', flag: '--archive' },
    ],
  },
  'discard-archived': {
    title: 'Work held by the archive',
    means:
      'With --archive, work the archive pushed to the remote is deleted here. It can still be fetched from the archive branch.',
  },
  'confirm-open-pr': {
    title: 'Open pull request',
    means:
      'Its branch has an open pull request, or pull requests could not be checked. The work may still be under review, and deleting a pull request’s remote branch closes it. It needs your permission.',
    todo: [{ text: 'Merge or close the pull request first, then sweep again' }],
  },
  'held:blocked': {
    title: 'Refused',
    means: 'Something refuses removing it; its objections say what. Picking it does not remove it.',
    todo: [{ text: 'Act on each objection' }, SWEEP_AGAIN],
  },
  'held:work': {
    title: 'Holds work no remote has',
    means:
      'It has files not committed, or commits no remote has. It is held for review and runs only when you pick it and allow the loss.',
  },
  'held:squashed-unconfirmed': {
    title: 'Looks squash-merged, not confirmed',
    means:
      'Its changes look merged into the default branch as one squashed commit, but git could not confirm the content matches, so its commits may be on no remote. It is held for review and runs only when you pick it and allow abandon-unmerged.',
  },
  'held:rebased-unconfirmed': {
    title: 'Looks rebased onto the default branch, not confirmed',
    means:
      'Each of its commits looks to have a matching commit on the default branch, as a rebase merge or cherry-pick leaves, but git could not confirm the content matches, so its commits may be on no remote. It is held for review and runs only when you pick it and allow abandon-unmerged.',
  },
  'held:gone': {
    title: 'Gone, but its record keeps work',
    means:
      'The worktree folder is gone, but git still keeps its record, and that record holds commits or submodule work no branch or remote has. Pruning the record loses them. It is held for review.',
  },
  'held:review': {
    title: 'No clear sign it is done',
    means:
      'The sweep found no clear sign the work is finished, such as a merge or a merged pull request. It is held for review and runs only when you pick it.',
  },
  'held:open-pr': {
    title: 'Open pull request',
    means:
      'Its branch has an open pull request, so it is kept. It runs only when you pick it and allow confirm-open-pr.',
  },
  'fail:archive': {
    title: 'Archive push failed',
    means:
      'The work could not be pushed to an archive branch on the remote, so the run stopped before deleting anything more.',
    todo: [{ text: 'Check the remote and your access to it, then run clean again' }],
  },
  'fail:archive-incomplete': {
    title: 'Archive does not hold it',
    means:
      'The archive pushed in this run does not hold this row’s work as it is now, for example because it changed after it was archived. It was not deleted.',
    todo: [SWEEP_AGAIN],
  },
  'fail:symlink': {
    title: 'Worktree is now a link',
    means:
      'Its folder was replaced by a symbolic link. git worktree remove would follow it and empty the folder it leads to, so it was not removed.',
    todo: [{ text: 'Check the link and where it leads' }, SWEEP_AGAIN],
  },
  'fail:not-prepared': {
    title: 'Not archived first',
    means:
      'With --archive, each row is archived before it is deleted. This one was not, so it was not deleted. This is a bug.',
  },
  'fail:refused': {
    title: 'The removal was refused',
    means:
      'Right before removing it, repo-cleaner checked it again and refused, or git failed. The message says why. Nothing was removed for it.',
    todo: [{ text: 'Read the message and fix its cause' }, SWEEP_AGAIN],
  },
  'fail:not-runnable': {
    title: 'No longer one to remove',
    means:
      'Right before removing it, repo-cleaner judged it is not one to remove now: something blocks it, or there is nothing to do. Nothing was removed.',
    todo: [SWEEP_AGAIN],
  },
  'fail:caller-inside': {
    title: 'The clean runs inside it',
    means:
      'The clean was started from inside this worktree, and a worktree is never removed from under the program in it. Nothing was removed.',
    todo: [{ text: 'Run the clean from another folder' }],
  },
  'fail:risks-unreadable': {
    title: 'What it risks could not be read',
    means:
      'Right before removing it, git could not read what removing it would lose, so it was not removed.',
    todo: [SWEEP_AGAIN],
  },
  'fail:needs-allow': {
    title: 'Now needs your permission',
    means:
      'Right before removing it, it carried a risk this clean did not allow, such as commits no remote has or files not committed. Nothing was removed.',
    todo: [SWEEP_AGAIN],
  },
  'fail:not-archived': {
    title: 'Not in the archive',
    means:
      'With --archive, its work must be in the archive this run pushed before it is deleted, and it is not. It was not deleted.',
    todo: [SWEEP_AGAIN],
  },
  'fail:changed-since-archived': {
    title: 'Changed after it was archived',
    means:
      'It changed after its work was pushed to the archive, so the archive does not hold it as it is now. It was not deleted.',
    todo: [SWEEP_AGAIN],
  },
  'fail:lock-no-owner': {
    title: 'Its lock names no owner',
    means:
      'The worktree is locked, and the lock does not say which program holds it, so the lock was kept and the worktree stays.',
    todo: [{ text: 'Unlock it once nothing needs it', flag: 'git worktree unlock <path>' }],
  },
  'fail:lock-owner-alive': {
    title: 'The program that locked it runs',
    means:
      'The program named in its lock is running again, so the lock was kept and the worktree stays.',
    todo: [{ text: 'Wait for that program to finish, then sweep again' }],
  },
  'fail:process-unknown': {
    title: 'Running programs not known',
    means:
      'Right before removing it, whether a program works in it could not be checked, for example because lsof failed. It was not removed.',
    todo: [{ text: 'Check that lsof runs on this machine' }, SWEEP_AGAIN],
  },
  'fail:live-process': {
    title: 'A program now runs in it',
    means: 'Right before removing it, a program was working in the folder. It was not removed.',
    todo: [{ text: 'Stop the programs listed, or wait for them to finish' }, SWEEP_AGAIN],
  },
  'fail:unsafe-force': {
    title: 'Would now lose files',
    means:
      'It now holds files, submodule work or another repository that the plan did not show or that were not allowed. It was not removed.',
    todo: [SWEEP_AGAIN],
  },
  'fail:operation-in-progress': {
    title: 'A git operation is in progress in it',
    means:
      'A rebase, bisect or the like was begun in the worktree after it was judged. Its git folder may hold the only copy of work put aside for it. It was not removed.',
    todo: [{ text: 'Finish or abort it; git status there says how' }, SWEEP_AGAIN],
  },
  'fail:head-moved': {
    title: 'Its commit changed',
    means:
      'The worktree is on no branch, and it was at another commit since it was judged, so removing it could lose new commits. It was not removed.',
    todo: [{ text: 'Make a branch there for commits to keep' }, SWEEP_AGAIN],
  },
  'fail:prune-drops-others': {
    title: 'Other broken worktrees would go too',
    means:
      'Its folder is missing or has no .git, so git drops its record only with git worktree prune, and that drops every such worktree of the repository at once. It stopped rather than drop the others with it. Nothing was removed.',
    todo: [
      { text: 'Tick them all together and clean again' },
      {
        text: 'Or prune them all yourself, then sweep again',
        flag: 'git -C <repo> worktree prune',
      },
    ],
  },
  'fail:prune-unreadable': {
    title: "Git's answer was not understood",
    means:
      'Its folder has no .git, so git drops its record only with git worktree prune, which drops every broken worktree of the repository. Asked first what the prune would drop, git did not list this worktree, or printed a line that could not be read, so it stopped. Nothing was removed.',
    todo: [
      {
        text: 'See what a prune would drop, then prune yourself if that is all right',
        flag: 'git -C <repo> worktree prune --dry-run --verbose',
      },
      SWEEP_AGAIN,
    ],
  },
  'fail:checked-out-elsewhere': {
    title: 'Branch checked out in a worktree',
    means:
      'The branch is checked out in a worktree now, or an unfinished rebase or bisect there will come back to it, so it was not deleted.',
    todo: [{ text: 'Remove or switch that worktree first' }, SWEEP_AGAIN],
  },
  'fail:push-rejected': {
    title: 'The remote refused',
    means: 'The remote refused deleting the branch there. The message says why.',
    todo: [{ text: 'Check the branch on the remote' }, SWEEP_AGAIN],
  },
  'fail:git-failed': {
    title: 'Git failed',
    means:
      'A git command failed, or what it did could not be confirmed afterwards. The message says which. What git did before it failed stays done.',
    todo: [{ text: 'Read the message and fix its cause' }, SWEEP_AGAIN],
  },
  'fail:not-discovered': {
    title: 'Not found in this run',
    means:
      'The git plugin did not find it in this run, so it does not know how to remove it. Nothing was removed.',
    todo: [SWEEP_AGAIN],
  },
}

/** {@link GIT_LEGEND}'s entry for `key`, with this row's facts. */
const tell = (key: string, why?: string, todo?: readonly TodoItem[]): Explanation =>
  fromLegend(GIT_LEGEND, key, why, todo)!

/** {@link GIT_LEGEND}'s entry for `key`, with this row's facts and `todo` in place of the legend's. */
const tellOnly = (
  key: string,
  why: string | undefined,
  todo: readonly TodoItem[],
): Explanation => ({
  ...tell(key, why),
  todo: [...todo],
})

/** A failed archive push: it stops the run, as a {@link FatalRun}, and says why for a person. */
class FatalArchive extends FatalRun {
  readonly explain: Explanation = tell('fail:archive')
}

/** `text` ending in a full stop. */
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`)

/** `row`'s facts as one text: its reason, then its notes. */
const factsOf = (row: CleanCandidate): string => [sentence(row.why), ...(row.notes ?? [])].join(' ')

/**
 * The explanation of `row`'s blocker `b`: the note repo-cleaner wrote for it
 * as `why` (on a blocked row, one per blocker in order), and the command to
 * run with the row's own path where there is one.
 */
function blockerExplain(row: CleanCandidate, b: Blocker, index: number): Explanation {
  const e = row.evidence as WorktreeEvidence
  const note =
    row.verdict === 'blocked' && row.notes?.length === row.blockers.length
      ? row.notes[index]
      : undefined
  const why = note ?? `${row.why} (${b})`
  if (b === 'locked-worktree') {
    return tellOnly(b, why, [
      {
        text: 'Unlock it once nothing needs it',
        flag: shellJoin(['git', '-C', row.repo, 'worktree', 'unlock', row.path]),
      },
      SWEEP_AGAIN,
    ])
  }
  if (b === 'hidden-index-flags' && e.hiddenIndexPaths !== undefined) {
    return tell(b, `${why} Flagged: ${e.hiddenIndexPaths.join(', ')}.`)
  }
  return tell(b, why)
}

/**
 * The patch check that passed for `row` when merge-tree did not confirm its
 * content and that is all the work it holds; null when it holds other work
 * (files not committed, a submodule's commits, commits not counted) or no
 * patch check passed.
 */
function unconfirmedLanding(row: CleanCandidate): LandingEvidence['landingCheck'] | null {
  const e = row.evidence as LandingEvidence & Partial<WorktreeEvidence>
  if (e.landing !== 'patch-equivalent' || e.landingContentConfirmed !== false) return null
  if (e.landingCheck === undefined || row.risks.includes('discard-changes')) return null
  if (e.aheadUnknown === true || (e.submodules ?? []).some((m) => m.unpushedCommits > 0)) {
    return null
  }
  return e.landingCheck
}

/** The step that shows what `row` changes since it left the branch it looks landed on. */
function compareStep(row: CleanCandidate): TodoItem {
  const e = row.evidence as LandingEvidence & Partial<BranchEvidence & WorktreeEvidence>
  const tip = e.sha ?? e.head ?? null
  if (e.landedAgainst === undefined || tip === null) {
    return { text: 'Check its changes against the default branch' }
  }
  return {
    text: `Check that ${e.landedAgainst} has the changes it shows`,
    flag: shellJoin(['git', '-C', row.repo, 'diff', `${e.landedAgainst}...${tip}`]),
  }
}

/**
 * Why the git plugin holds `row`, whose id is `id`: refused, holding work,
 * looking landed with its content not confirmed, gone with work in its
 * record, kept for an open pull request, or with no clear sign it is done.
 * One that is not refused says how to pick it, with each risk to allow.
 */
function heldBecauseOf(row: CleanCandidate, id: string, lost: boolean): Explanation {
  const facts = factsOf(row)
  if (row.verdict === 'blocked') return tell('held:blocked', facts)
  const allow = row.risks.map((r) => ` --allow ${shellQuote(r)}`).join('')
  const pick: TodoItem = {
    text:
      row.risks.length === 0
        ? 'Pick it, if you are sure'
        : 'Pick it and allow what it risks, if you are sure',
    flag: `--pick ${shellQuote(id)}${allow}`,
  }
  const onDisk = (row.evidence as WorktreeEvidence).onDisk
  const gone = row.kind === 'worktree' && onDisk === false
  const landing = !gone && lost ? unconfirmedLanding(row) : null
  if (landing !== null) {
    const key = landing === 'per-commit' ? 'held:rebased-unconfirmed' : 'held:squashed-unconfirmed'
    return tell(key, facts, [compareStep(row), pick])
  }
  const key = gone
    ? 'held:gone'
    : lost
      ? 'held:work'
      : row.verdict === 'keep' && row.risks.includes('confirm-open-pr')
        ? 'held:open-pr'
        : 'held:review'
  return tell(key, facts, [pick])
}

/**
 * A worktree's id is its row id, which names a path; a branch's carries its
 * repository, since two repositories can have branches of one name.
 */
function candidateId(c: CleanCandidate): string {
  return c.kind === 'worktree' ? c.id : `${c.kind}:${c.repo}:${c.path}`
}

/** The risks whose work no remote holds: commits not landed, and files not committed. */
const LOSES_WORK: readonly Risk[] = ['abandon-unmerged', 'discard-changes']

/** A row that is a ref, a local or remote branch, rather than a folder. */
const isBranch = (row: Pick<CleanCandidate, 'kind'>): boolean => row.kind !== 'worktree'

/**
 * What deleting `row` costs: `lost` when one of its risks drops work no
 * remote holds, except a branch whose tip another ref holds (`tipHeld` true):
 * deleting its name loses no commit. Every other row says nothing; see the
 * README for what that does not promise. A blocked row is never deleted, and
 * says nothing.
 */
export const costOf = (
  row: Pick<CleanCandidate, 'kind' | 'risks'>,
  tipHeld: boolean | null = null,
): CostDescription | undefined =>
  row.risks.some((r) => LOSES_WORK.includes(r)) && !(isBranch(row) && tipHeld === true)
    ? 'lost'
    : undefined

/**
 * Whether a remote-tracking branch, or a local branch, other than branch
 * `row` itself holds its tip, as the refs stood at the last fetch; null when
 * git cannot say.
 */
function tipHeld(row: CleanCandidate, runner: GitPluginOptions['git']): boolean | null {
  const name = row.kind === 'branch' ? `refs/heads/${row.path}` : `refs/remotes/${row.path}`
  const held = new Git(row.repo, { runner }).try.forEachRef(['refs/remotes/', 'refs/heads/'], {
    format: '%(refname)',
    contains: (row.evidence as BranchEvidence).sha,
  })
  return held.ok ? held.value.some((ref) => ref !== name) : null
}

/** The sentence that names an archive pushed: its ref and the commit it lists. */
const listsLine = (record: NonNullable<CandidateArchive['record']>): string =>
  `${record.ref} lists ${record.sha}`

/** The name `--spare` knows a row by: a branch's name, or the branch a worktree has checked out. */
function nameOf(row: CleanCandidate): string | null {
  if (row.kind === 'branch') return row.path
  return row.kind === 'worktree' ? ((row.evidence as WorktreeEvidence).branch ?? null) : null
}

/** `opts` with its objects and lists copied; the runners are the caller's own. */
function copyOf(opts: GitPluginOptions): GitPluginOptions {
  const { sweep, archive } = opts
  return {
    ...opts,
    ...(sweep && {
      sweep: {
        ...sweep,
        only: sweep.only && [...sweep.only],
        remotes: sweep.remotes && [...sweep.remotes],
      },
    }),
    ...(archive && { archive: { ...archive, exclude: archive.exclude && [...archive.exclude] } }),
  }
}

/** Each {@link RemovalReason} code's legend key. */
const REFUSAL_KEYS: Record<RemovalReason['code'], string> = {
  'not-runnable': 'fail:not-runnable',
  'caller-inside': 'fail:caller-inside',
  'risks-unreadable': 'fail:risks-unreadable',
  'needs-allow': 'fail:needs-allow',
  'no-remote': 'no-remote',
  'not-archived': 'fail:not-archived',
  'changed-since-archived': 'fail:changed-since-archived',
  'archive-failed': 'fail:archive',
  'lock-no-owner': 'fail:lock-no-owner',
  'lock-owner-alive': 'fail:lock-owner-alive',
  'process-unknown': 'fail:process-unknown',
  'live-process': 'fail:live-process',
  'unsafe-force': 'fail:unsafe-force',
  'operation-in-progress': 'fail:operation-in-progress',
  'head-moved': 'fail:head-moved',
  'prune-drops-others': 'fail:prune-drops-others',
  'prune-unreadable': 'fail:prune-unreadable',
  'checked-out-elsewhere': 'fail:checked-out-elsewhere',
  'push-rejected': 'fail:push-rejected',
  failed: 'fail:git-failed',
}

/** The legend key of a removal that did not complete for `reason`. */
export const refusalKey = (reason: RemovalReason | null): string =>
  reason === null ? 'fail:git-failed' : REFUSAL_KEYS[reason.code]

/** `names` as one list: `a`, `a and b`, `a, b and c`. */
const listed = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`

/**
 * Why a worktree of `repo` was not pruned: every prunable worktree of the
 * repository (`all`), those of them this clean does not delete (`unticked`)
 * and those whose record holds commits no branch has (`losing`), the same
 * words for each row of the repository, so the rows read as one cause.
 * `repo` is null when it is not known, as in an older receipt.
 */
export function pruneDropsOthersExplain(
  repo: string | null,
  all: readonly string[],
  unticked: readonly string[] = [],
  losing: readonly string[] = [],
  noPath: readonly string[] = [],
): Explanation {
  const name = (p: string): string => basename(p)
  const n = all.length
  const where = repo === null ? 'This repository' : `This repo (${basename(repo)})`
  const why = [
    `${where} has ${n} registered worktrees whose folders are missing or broken (git calls them prunable): ${listed(all.map(name))}.`,
    'Removing one prunes them all, so it stopped.',
    ...(unticked.length === 0 ? [] : [`Not in this clean: ${listed(unticked.map(name))}.`]),
    ...(losing.length === 0
      ? []
      : [
          `The record of ${listed(losing.map(name))} holds commits no branch has; pruning loses them.`,
        ]),
    ...(noPath.length === 0
      ? []
      : [
          `git knows no folder for ${listed(noPath.map(name))}: its gitdir file is missing, so its checkout may still be in use somewhere, and a prune would cut it off.`,
        ]),
  ].join(' ')
  // A record with no folder is no row to tick, and pruning it may break a checkout in use.
  if (noPath.length > 0) {
    return tellOnly('fail:prune-drops-others', why, [
      {
        text: `First find the checkout of ${listed(noPath.map(name))} and run git worktree repair in it, or remove that record by hand if nothing uses it; then sweep again`,
      },
    ])
  }
  const prune: TodoItem =
    repo === null
      ? { text: 'Or run git worktree prune in the repository, then sweep again' }
      : {
          text: 'Or prune them all yourself, then sweep again',
          flag: shellJoin(['git', '-C', repo, 'worktree', 'prune']),
        }
  const together: TodoItem = { text: `To finish: tick all ${n} together and clean again` }
  return tellOnly('fail:prune-drops-others', why, [together, prune])
}

/** What `steps`, a removal of `row` that completed, did, for a person. */
function doneText(row: CleanCandidate, steps: readonly GitStep[]): string {
  return steps
    .map((step) => {
      switch (step.action) {
        case 'unlock-worktree':
          return 'cleared a stale lock'
        case 'remove-worktree':
          return "removed the worktree folder and git's record of it"
        case 'prune-worktrees':
          if (step.gone === true) return "git's record of it was already gone"
          return (row.evidence as WorktreeEvidence).directoryLeft === true
            ? "pruned git's record of it; the folder, which has no .git, stays"
            : "dropped git's record of it; its folder was already gone"
        case 'delete-branch':
          return `deleted branch ${row.path}`
        case 'delete-remote':
          return step.gone === true ? (step.verification ?? 'already gone') : `deleted ${row.path}`
        default:
          return step.verification ?? step.command
      }
    })
    .join('; ')
}

/**
 * The `git` plugin.
 *
 * @param given - Copied, so changing it afterwards does not change the plugin.
 */
export function gitPlugin(given: GitPluginOptions = {}): Plugin {
  const opts = copyOf(given)
  /** The last discovery's rows, kept for the later phases; `detect` empties them and `discover` makes them afresh. */
  let rows = new Map<string, CleanCandidate>()
  /** The archive this run pushed for each repository, by its root; `detect` and `discover` empty it. */
  const archives = new Map<string, CandidateArchive>()
  const runners = { git: opts.git, gh: opts.gh, glab: opts.glab, probe: opts.probe }
  const own = objector('git')

  /**
   * The explanation of `row`'s risk `r`: its facts, how to pick it when it is
   * held, and, with `--archive`, that what the archive takes is pushed first.
   */
  const riskExplain = (row: CleanCandidate, r: Risk, c: Candidate): Explanation => {
    const facts = row.kind === 'worktree' ? row.why : factsOf(row)
    const archived =
      opts.archive !== undefined &&
      LOSES_WORK.includes(r) &&
      row.remote !== null &&
      mayContribute(row)
        ? ` With --archive, the run first pushes this work to an archive branch on ${row.remote}; files the archive leaves out and work in submodules are not in it.`
        : ''
    const pick: TodoItem[] =
      c.held === true
        ? [{ text: 'Pick it, since it is held for review', flag: `--pick ${shellQuote(c.id)}` }]
        : []
    return tell(r, `${sentence(facts)}${archived}`, pick)
  }
  const isRisk = (code: string): code is Risk => (RISKS as readonly string[]).includes(code)

  /**
   * What a `git worktree prune` in `repo` drops, as git says: each record's
   * checkout, or its admin folder when git knows no checkout for it (`noPath`).
   * Nothing when git cannot tell.
   */
  const prunableOf = (repo: string): { paths: string[]; noPath: string[] } => {
    try {
      const found = prunableWorktrees(new Git(repo, { runner: opts.git }))
      return {
        paths: found.map((w) => resolve(w.path ?? w.admin)),
        noPath: found.filter((w) => w.path === null).map((w) => resolve(w.admin)),
      }
    } catch {
      return { paths: [], noPath: [] }
    }
  }

  /** Whether the local branch `row` names still resolves. */
  const branchResolves = (row: CleanCandidate): boolean =>
    new Git(row.repo, { runner: opts.git }).resolveRef(`refs/heads/${row.path}`) !== null

  /**
   * The explanation of a removal of `row` that did not complete: its reason
   * code's legend entry, with the row's facts and the exact fix where there
   * is one.
   */
  const refusalExplain = (row: CleanCandidate, result: CandidateRemoval, ctx: Ctx): Explanation => {
    const reason = result.reason
    const why = result.error ?? undefined
    if (reason?.code === 'prune-drops-others') {
      // Every record the prune drops, so each refused row of the repository says the same.
      const found = prunableOf(row.repo)
      const all = [
        ...new Set([resolve(row.path), ...reason.others.map((p) => resolve(p)), ...found.paths]),
      ].sort()
      const running = new Set(
        (ctx.run ?? []).flatMap((c) =>
          c.owner === 'git' && c.kind === 'worktree' && c.path !== undefined
            ? [resolve(c.path)]
            : [],
        ),
      )
      const byPath = new Map(
        [...rows.values()].filter((r) => r.kind === 'worktree').map((r) => [resolve(r.path), r]),
      )
      const losing = all.filter((p) => byPath.get(p)?.risks.includes('abandon-unmerged') === true)
      return pruneDropsOthersExplain(
        row.repo,
        all,
        all.filter((p) => !running.has(p)),
        losing,
        found.noPath,
      )
    }
    if (reason?.code === 'lock-no-owner') {
      return tellOnly('fail:lock-no-owner', why, [
        {
          text: 'Unlock it once nothing needs it',
          flag: shellJoin(['git', '-C', row.repo, 'worktree', 'unlock', reason.path]),
        },
        SWEEP_AGAIN,
      ])
    }
    if (reason?.code === 'prune-unreadable') {
      return tellOnly('fail:prune-unreadable', why, [
        {
          text: 'See what a prune would drop, then prune yourself if that is all right',
          flag: shellJoin(['git', '-C', row.repo, 'worktree', 'prune', '--dry-run', '--verbose']),
        },
        SWEEP_AGAIN,
      ])
    }
    return tell(refusalKey(reason), why)
  }

  /**
   * The other worktrees of `row`'s repository in this run, done, to come or
   * failed: a prune for `row` keeps their records, so each goes only by its
   * own delete, after its own `prepare`. One the run left out is not here, so
   * a prune that would drop it is refused.
   */
  const inRun = (row: CleanCandidate, ctx: Ctx): string[] =>
    (ctx.run ?? []).flatMap((c) => {
      const other = rows.get(c.id)
      if (other?.kind !== 'worktree' || other.repo !== row.repo || other.id === row.id) return []
      return [other.path]
    })

  const rowOf = (c: Candidate): CleanCandidate => {
    const row = rows.get(c.id)
    if (row === undefined) {
      const text = `git: ${c.id} was not discovered in this run`
      throw new ExplainedError(text, tell('fail:not-discovered'))
    }
    return row
  }

  /**
   * Archive the unlanded work of what this run deletes in `row`'s repository,
   * once a run when `ctx.run` names it all; else again for each row the last
   * archive does not hold. `pushed` is set when this call pushed one.
   */
  const archiveRepo = (
    row: CleanCandidate,
    ctx: Ctx,
  ): { made: CandidateArchive; pushed: boolean } => {
    const done = archives.get(row.repo)
    const holds = (a: CandidateArchive) => a.stamps.has(row.id) || a.refused.has(row.id)
    if (done !== undefined && (!mayContribute(row) || holds(done))) {
      return { made: done, pushed: false }
    }
    const running = (ctx.run ?? []).flatMap((c) => {
      const r = c.owner === 'git' ? rows.get(c.id) : undefined
      return r?.repo === row.repo ? [r] : []
    })
    let made: CandidateArchive
    try {
      made = archiveCandidates(running.includes(row) ? running : [row, ...running], {
        ...runners,
        cwd: ctx.cwd,
        archive: opts.archive!,
        allow: ctx.allow.filter(isRisk),
      })
    } catch (err) {
      throw new FatalArchive(`archive failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    archives.set(row.repo, made)
    return { made, pushed: made.record !== null }
  }

  /**
   * The git worktree rows this run deletes that hold `c`, a candidate of
   * another plugin: their archive is made before `c` is touched. Compared by
   * real path, since git names a worktree resolved and a plugin may not.
   */
  const worktreesHolding = (c: Candidate, ctx: Ctx): CleanCandidate[] =>
    (ctx.run ?? []).flatMap((q) => {
      const r = q.owner === 'git' ? rows.get(q.id) : undefined
      return r?.kind === 'worktree' &&
        mayContribute(r) &&
        c.path !== undefined &&
        nodeGuard.contains(r.path, c.path)
        ? [r]
        : []
    })

  return builtIn({
    name: 'git',
    legend: GIT_LEGEND,
    // The sweep covers every repository in one call that nothing can stop part way,
    // and `prepare` pushes an archive, which may wait on the remote as long as a delete.
    limits: { discover: DISCOVER_LIMIT_MS, prepare: DELETE_LIMIT_MS },
    // A survey or inspect starts here: what an earlier `discover` found is not this run's.
    detect: () => {
      rows = new Map()
      archives.clear()
      return true
    },
    discover(ctx) {
      // Local rows are judged on git alone unless the caller names a provider:
      // this command has no flag to turn repo-cleaner's pull request lookup
      // off. Remote branches (asked for, or a URL's) keep its default, since
      // an open pull request is what keeps one from being deleted.
      const { remotes = [], only = [], provider } = opts.sweep ?? {}
      const local =
        remotes.length === 0 &&
        !only.includes('remote') &&
        ctx.targets.every((t) => isAbsolute(t) || existsSync(resolve(ctx.cwd, t)))
      const found = candidatesOf(
        sweep(ctx.targets, {
          ...opts.sweep,
          ...runners,
          provider: provider ?? (local ? 'none' : undefined),
          cwd: ctx.cwd,
        }),
      )
      rows = new Map(found.map((row) => [candidateId(row), row]))
      archives.clear()
      return found.map((row): Candidate => {
        const id = candidateId(row)
        // A tip is looked up only for a branch that would otherwise be lost.
        const tip = isBranch(row) && costOf(row) === 'lost' ? tipHeld(row, opts.git) : null
        const cost = costOf(row, tip)
        const common = {
          id,
          kind: row.kind,
          ...(nameOf(row) === null ? {} : { name: nameOf(row)! }),
          owner: 'git',
          why: row.why,
          evidence: row.fingerprint,
          // `lost` also makes the core hold it; the risk's own protest names the loss.
          ...(cost === undefined ? {} : { costDescription: cost }),
          ...(row.requires === undefined ? {} : { requires: row.requires }),
          // The default run skips what is not `delete`.
          ...(row.verdict !== 'delete' ? { held: true } : {}),
          // A `lost` row the core holds too: said here, since its own protest names the loss.
          ...(row.verdict !== 'delete' || cost === 'lost'
            ? { heldBecause: heldBecauseOf(row, id, cost === 'lost') }
            : {}),
        }
        // A branch has no folder of its own: it is a ref in its repository.
        return row.kind === 'worktree'
          ? { ...common, path: row.path }
          : { ...common, ref: row.path, at: row.repo }
      })
    },
    // A worktree whose folder is gone, or left without its `.git`, has no
    // checkout the core could find its repository from: git, which found it in
    // its repository, declares it so its prune is not refused outside-roots.
    // One of a repository a target is in, the core counts already.
    roots(ctx) {
      const gone = [...rows.values()].filter(
        (row) => row.kind === 'worktree' && (row.evidence as WorktreeEvidence).onDisk === false,
      )
      // Nothing to root, as before `discover`: git is not run for every target.
      if (gone.length === 0) return []
      const counted = new Set(linkedCheckouts(ctx.targets))
      return gone.flatMap((row) =>
        counted.has(row.path) ? [] : [{ path: row.path, self: true as const }],
      )
    },
    object(all) {
      return all.flatMap((c): Objection[] => {
        const row = rows.get(c.id)
        if (c.owner !== 'git' || row === undefined) return []
        const unarchivable =
          opts.archive !== undefined && row.remote === null && mayContribute(row)
            ? [own(c, 'refuse', 'no-remote', noRemote(row.repo))]
            : []
        return [
          ...row.blockers.map((b, i) =>
            own(c, 'refuse', b, `${row.why} (${b})`, blockerExplain(row, b, i)),
          ),
          ...unarchivable,
          ...row.risks.map((r) => ({
            ...own(c, 'protest', r, `deleting it risks ${r}`, riskExplain(row, r, c)),
            // It names the loss that makes the row `lost`, so the core adds no discard-user-data.
            ...(LOSES_WORK.includes(r) ? { coversLoss: true } : {}),
          })),
        ]
      })
    },
    prepare(c, ctx) {
      if (opts.archive === undefined) return
      const sentence = (a: { made: CandidateArchive; pushed: boolean }): string[] =>
        a.pushed ? [listsLine(a.made.record!)] : []
      if (c.owner !== 'git') {
        // What another plugin deletes inside a worktree is archived with it first.
        const made = worktreesHolding(c, ctx).flatMap((r) => sentence(archiveRepo(r, ctx)))
        return made.length > 0 ? made.join('; ') : undefined
      }
      const row = rowOf(c)
      // Not in `delete`: what cannot be archived must stop before another plugin acts on it.
      const archived = archiveRepo(row, ctx)
      const problem = archiveProblem(row, archived.made, runners)
      if (problem !== null) {
        throw new ExplainedError(
          [problem, ...sentence(archived)].join('; '),
          tell('fail:archive-incomplete'),
        )
      }
      return archived.pushed ? sentence(archived)[0] : undefined
    },
    delete(c, ctx) {
      const row = rowOf(c)
      // `git worktree remove` follows a link, and would empty the folder it leads to.
      if (c.path !== undefined && lstatSync(c.path, { throwIfNoEntry: false })?.isSymbolicLink()) {
        const text = `git: ${c.path} is now a symlink; its worktree is not removed through it`
        throw new ExplainedError(text, tell('fail:symlink'))
      }
      const archived = archives.get(row.repo)
      if (opts.archive !== undefined && archived === undefined) {
        const text = `git: ${c.id} was not prepared, so its work is not archived`
        throw new ExplainedError(text, tell('fail:not-prepared'))
      }
      // A branch already gone has nothing to delete; git would fail on it.
      if (row.kind === 'branch' && !branchResolves(row)) {
        return { text: `branch ${row.path} was already gone`, outcome: 'already-gone' }
      }
      const result = removeCandidate(row, {
        ...runners,
        cwd: ctx.cwd,
        archived,
        allow: ctx.allow.filter(isRisk),
        ...(row.kind === 'worktree' ? { inRun: inRun(row, ctx) } : {}),
      })
      if (!result.ok) {
        throw new ExplainedError(result.error ?? 'failed', refusalExplain(row, result, ctx))
      }
      const held = archived?.record?.parents.some((p) => p.rows.includes(row.id)) === true
      const measured = result.steps.flatMap((s) =>
        typeof s.freedBytes === 'number' ? [s.freedBytes] : [],
      )
      const gone = result.steps.some((s) => s.gone === true)
      const answer: DeleteResult = {
        text: [...(held ? [listsLine(archived!.record!)] : []), doneText(row, result.steps)].join(
          '; ',
        ),
        // Only git's record went when no folder was removed: no space came back.
        outcome: gone
          ? 'already-gone'
          : row.kind === 'worktree' && !result.steps.some((s) => s.action === 'remove-worktree')
            ? 'freed-nothing'
            : 'removed',
        ...(measured.length === 0 ? {} : { freed: measured.reduce((a, b) => a + b, 0) }),
      }
      return answer
    },
  })
}

/**
 * The `git` plugin as a definition, with no settings of its own.
 *
 * @param opts - Passed to `gitPlugin`. The command line passes `--worktrees`
 *   and `--branches` here as `sweep.only`, so no other plugin's `create` sees
 *   git's kinds. Copied here, so changing it afterwards changes no plugin the
 *   definition builds.
 */
export function gitDefinitionWith(opts: GitPluginOptions = {}): PluginDefinition {
  const own = copyOf(opts)
  return definePlugin({
    name: 'git',
    api: PLUGIN_API,
    settings: z.strictObject({}),
    legend: GIT_LEGEND,
    create: () => gitPlugin(own),
  })
}

/** The `git` plugin's definition, sweeping worktrees and local branches. */
export const gitDefinition = gitDefinitionWith()
