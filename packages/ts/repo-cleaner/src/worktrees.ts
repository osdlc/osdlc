/**
 * Worktrees: gather them, then decide what each one is.
 *
 * A worktree is a directory with work in it, so it is judged more cautiously
 * than a branch. Anything uncommitted or unpushed stops the verdict cold —
 * losing an hour of someone's work costs more than any amount of clutter.
 */

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'

import { shellJoin } from '@osdlc/command-seam'
import { nodeGuard } from '@osdlc/path-guard/node'
import type { Git } from '@osdlc/typed-git'

import { gapSentence, mergedFact, recordPr } from './branches.ts'
import { operationsIn } from './in-progress.ts'
import { asksByCommit, type FoundPr, type PrFinder } from './prs.ts'
import {
  confirmationNote,
  judgeLanding,
  landingConfirmed,
  landingNotes,
  recordLanding,
  subjectsAllLanded,
  subjectsOf,
  subjectsReason,
  type Landing,
} from './landing.ts'
import {
  busyHolders,
  describeHolder,
  isIdleHolder,
  isOwnPruneHold,
  parseLockOwner,
  type ProcessProbe,
} from './processes.ts'
import {
  inspectSubmodules,
  missingSubmodulesNote,
  missingSubmodulesPhrase,
  newestHeadMoves,
  strayFilesNote,
  readIndexHazards,
  submoduleFacts,
  unpushedPhrase,
  unreadablePhrase,
  worktreeGitDirs,
  type RemoteTags,
  type SubmoduleReport,
} from './submodules.ts'
import {
  fullRefOf,
  landedFor,
  refOf,
  makeRow,
  risksFor,
  type Blocker,
  type BranchUse,
  type PRInfo,
  type RepoInfo,
  type Risk,
  type RowFields,
  type WorktreeEvidence,
  type WorktreeRow,
} from './types.ts'
import { porcelainPath } from './porcelain.ts'
import { isDir, mayExist, plural, readErrorText } from './util.ts'

/** What {@link workPhrase} words. */
export interface HeldWork {
  /** Modified, staged and untracked files in the worktree itself. */
  dirtyFiles: number
  /** The same, summed over its submodules. */
  submoduleDirtyFiles: number
  /** The submodules those are in. */
  dirtySubmodules: readonly string[]
  /** Commits ahead of `against`. */
  ahead: number
  /** Set when `ahead` is not known: what did not resolve, `against` or `HEAD`. */
  unresolved?: string | undefined
  against: string
  /** `unpushedPhrase` of the submodules with work no remote has, or `''`. */
  submoduleWork: string
}

/**
 * The reason of a worktree that holds work: `1 dirty file, 2 commits ahead of
 * origin/main`. A count of zero is left out.
 */
export function workPhrase(w: HeldWork): string {
  const files = (n: number) => plural(n, 'dirty file', 'dirty files')
  const parts: string[] = []
  if (w.dirtyFiles > 0) parts.push(files(w.dirtyFiles))
  if (w.submoduleDirtyFiles > 0) {
    const where = `${w.dirtySubmodules.length === 1 ? 'submodule' : 'submodules'} ${w.dirtySubmodules.join(', ')}`
    parts.push(
      w.dirtyFiles > 0
        ? `${w.submoduleDirtyFiles} in ${where}`
        : `${files(w.submoduleDirtyFiles)} in ${where}`,
    )
  }
  if (w.unresolved !== undefined) {
    parts.push(`commits ahead of ${w.against} not known: ${w.unresolved} does not resolve`)
  } else if (w.ahead > 0) {
    parts.push(`${plural(w.ahead, 'commit', 'commits')} ahead of ${w.against}`)
  }
  const said = parts.join(', ')
  if (w.submoduleWork === '') return said
  const work = `unpushed work in ${w.submoduleWork}`
  return said === '' ? work : `${said}; ${work}`
}

/** How many items {@link listed} names before it counts the rest. */
const LISTED_MAX = 5

/** The first {@link LISTED_MAX} of `items` joined with `sep`, and how many more there are. */
function listed(items: readonly string[], sep = ', '): string {
  const shown = items.slice(0, LISTED_MAX).join(sep)
  return items.length > LISTED_MAX ? `${shown}${sep}and ${items.length - LISTED_MAX} more` : shown
}

/** `text` as a code span, fenced with two backticks when it holds one. */
function codeSpan(text: string): string {
  return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``
}

/**
 * `head` as a commit, or null when git names none: no HEAD, or the all-zero
 * id `git worktree list` gives a worktree whose branch was deleted.
 */
const knownHead = (head: string | null): string | null =>
  head === null || /^0+$/.test(head) ? null : head

/**
 * Whether a local branch, a tag or a remote-tracking branch holds `head`;
 * null when there is no `head`, or git cannot say (its commit is missing, say).
 */
function headOnRef(git: Git, head: string | null): boolean | null {
  const sha = knownHead(head)
  if (sha === null) return null
  const held = git.try.forEachRef(['refs/heads/', 'refs/tags/', 'refs/remotes/'], {
    format: '%(refname)',
    contains: sha,
  })
  return held.ok ? held.value.length > 0 : null
}

/** The command line, not run, that removes the worktree at `path`. */
export function worktreeRemoveCommand(
  root: string,
  path: string,
  opts: { force?: boolean } = {},
): string {
  return shellJoin([
    'git',
    '-C',
    root,
    'worktree',
    'remove',
    ...(opts.force === true ? ['--force'] : []),
    path,
  ])
}

/** The command line, not run, that unlocks the worktree at `path`. */
export function worktreeUnlockCommand(root: string, path: string): string {
  return shellJoin(['git', '-C', root, 'worktree', 'unlock', path])
}

/** The command line, not run, that drops registrations of worktrees whose directories are gone. */
export function worktreePruneCommand(root: string): string {
  return shellJoin(['git', '-C', root, 'worktree', 'prune'])
}

/**
 * Whether removing this worktree takes `git worktree remove --force`: its
 * submodules make plain remove refuse, it has modified or untracked files
 * (which only `discard-changes` lets go), or its branch is gone. The force
 * skips git's own cleanliness check, so a run checks again itself first.
 */
export function removeIsForced(e: WorktreeEvidence): boolean {
  return (
    e.forcedForSubmodules === true ||
    (e.dirtyFiles ?? 0) > 0 ||
    (e.submoduleDirtyFiles ?? 0) > 0 ||
    (e.branch !== null && e.branchExists === false)
  )
}

/**
 * The commands that carry out `action` on the worktree whose evidence is `e`:
 * an unlock first for a stale lock. A prune of a worktree whose directory is
 * gone removes that worktree's record alone (`git worktree remove` takes a
 * missing directory); one whose directory is left without its `.git` needs
 * the repository-wide `git worktree prune`, which `git worktree remove`
 * refuses to stand in for.
 */
export function worktreeCommands(
  root: string,
  e: WorktreeEvidence,
  action: 'remove' | 'prune',
): string[] {
  // `git worktree remove` and `prune` both skip a locked worktree, so a stale
  // lock is cleared first.
  const unlock = e.staleLock === true ? [worktreeUnlockCommand(root, e.path)] : []
  return [
    ...unlock,
    action === 'remove'
      ? worktreeRemoveCommand(root, e.path, { force: removeIsForced(e) })
      : e.directoryLeft === true
        ? worktreePruneCommand(root)
        : worktreeRemoveCommand(root, e.path),
  ]
}

/** Cap on `evidence.hiddenIndexPaths`; `evidence.hiddenIndexFlags` is the full count. */
const HIDDEN_PATHS_SHOWN = 10

/**
 * The blockers on one worktree, each with the sentence telling a person what
 * to do about it. Writes the evidence for each into `evidence`.
 */
function readBlockers(opts: {
  path: string
  branch: string
  onDisk: boolean
  locked: boolean
  lockReason: string | null
  otherWorktrees: string[]
  evidence: WorktreeEvidence
  git: Git
  probe: ProcessProbe
  submodules: SubmoduleReport
}): [Blocker, string][] {
  const { path, branch, onDisk, locked, lockReason, otherWorktrees, evidence, git, probe } = opts
  const { submodules } = opts
  const out: [Blocker, string][] = []

  if (locked) {
    evidence.lockReason = lockReason
    // A lock whose owner is dead holds nothing. A lock that names no owner, or
    // one that cannot be ruled out, stays a blocker.
    const owner = parseLockOwner(lockReason)
    // A lock this process took to keep the worktree through a prune, and
    // could not take off, holds nothing either.
    if (
      owner !== null &&
      (isOwnPruneHold(lockReason) || !probe.alive(owner.pid, owner.startedAt))
    ) {
      evidence.staleLock = true
      evidence.lockOwner = { pid: owner.pid, startedAt: owner.startedAt ?? null }
    } else {
      out.push([
        'locked-worktree',
        `Locked${lockReason ? ` (${lockReason})` : ''}; run \`git worktree unlock ${path}\` once it is no longer needed.`,
      ])
    }
  }

  if (onDisk) {
    // A process working in the directory blocks removal, lock or not. Shells
    // with nothing running under them only sit there, so they are listed and
    // let the removal through.
    try {
      const live = probe.holders(path).sort((a, b) => a.pid - b.pid)
      const shells = live.filter(isIdleHolder)
      const busy = busyHolders(live)
      if (shells.length > 0) evidence.idleShells = shells
      if (busy.length > 0) {
        evidence.liveProcesses = busy
        out.push([
          'live-process',
          `Running in the worktree: ${busy.map(describeHolder).join(', ')}; stop them or wait for them to finish.`,
        ])
      }
    } catch (err) {
      // No process table to read (a host without `lsof`, a timeout): nobody
      // can say the directory is idle, so the worktree is held back.
      const message = err instanceof Error ? err.message : String(err)
      evidence.processProbeError = message
      out.push([
        'process-probe-failed',
        `Could not tell whether a process is running in the worktree (${message}); check by hand, or fix the probe and sweep again.`,
      ])
    }

    // Status hides edits to flagged files, so "clean" cannot be trusted, and a
    // nested repository has its own history. A submodule's count too: `--force`
    // removes its files with the rest.
    let own: ReturnType<typeof readIndexHazards> = { hiddenIndexPaths: [], nestedRepositories: [] }
    if (submodules.error === null) {
      try {
        own = readIndexHazards(git.at(path), path)
      } catch (err) {
        evidence.readError = readErrorText(err)
        delete evidence.dirtyFiles
        delete evidence.unpushedCommits
      }
    }
    const inSubmodules = (pick: (s: SubmoduleReport['submodules'][number]) => string[]) =>
      submodules.submodules.flatMap((s) => pick(s).map((p) => `${s.path}/${p}`))
    const hidden = [...own.hiddenIndexPaths, ...inSubmodules((s) => s.hiddenIndexPaths)]
    if (hidden.length > 0) {
      evidence.hiddenIndexFlags = hidden.length
      evidence.hiddenIndexPaths = hidden.slice(0, HIDDEN_PATHS_SHOWN)
      out.push([
        'hidden-index-flags',
        `${hidden.length} file(s) are marked skip-worktree or assume-unchanged, so status may hide edits; clear the flags with \`git update-index --no-skip-worktree --no-assume-unchanged <path>\` and check again.`,
      ])
    }

    const nested = [...own.nestedRepositories, ...inSubmodules((s) => s.nestedRepositories)]
    if (nested.length > 0) {
      evidence.nestedRepositories = nested
      out.push([
        'nested-repository',
        `Nested repositories (${nested.join(', ')}) have their own history; move them out, or only the \`.git\` of one that holds tracked files, before removing the worktree.`,
      ])
    }
  }

  if (submodules.unreadable.length > 0) {
    out.push([
      'submodule-unreadable',
      `Could not read ${unreadablePhrase(submodules.unreadable)}; check them by hand, then sweep again.`,
    ])
  } else if (evidence.readError !== undefined) {
    // Not on top of a submodule that says it: that alone makes `git status` fail.
    out.push([
      'worktree-unreadable',
      `Could not read the worktree (${evidence.readError}); repair it, or make it readable, then sweep again.`,
    ])
  }

  if (otherWorktrees.length > 0) {
    evidence.otherWorktrees = otherWorktrees
    out.push([
      'branch-in-other-worktree',
      `Branch \`${branch}\` is also checked out at ${otherWorktrees.join(', ')}; deleting the branch along with this worktree would pull it from under the other.`,
    ])
  }
  return out
}

/**
 * Every worktree of `repo`, and the set of branches they hold.
 *
 * The branch set is returned because a local branch checked out in a worktree
 * must not be judged on its own: the worktree is what a person would act on.
 */
export function gatherWorktrees(
  repo: RepoInfo,
  prs: PrFinder,
  cwd: string,
  git: Git,
  only: { branch?: string | undefined; path?: string | undefined },
  probe: ProcessProbe,
  /** Which tags a submodule's remotes have; undefined when the network may not be used. */
  remoteTags: RemoteTags | undefined,
  tick?: (done: number, total: number) => void,
): [WorktreeRow[], Set<string>] {
  const all = git.at(repo.root).worktrees()
  const pathsByBranch = new Map<string, string[]>()
  for (const entry of all) {
    if (entry.branch) {
      pathsByBranch.set(entry.branch, [...(pathsByBranch.get(entry.branch) ?? []), entry.path])
    }
  }
  // A path matches however git spelled it: as listed, resolved, or through symlinks.
  const samePath = (listed: string, wanted: string): boolean =>
    listed === wanted ||
    resolve(listed) === wanted ||
    (existsSync(listed) && realpathSync(listed) === wanted)
  const entries = all.filter(
    (entry) =>
      (only.branch === undefined || entry.branch === only.branch) &&
      (only.path === undefined || samePath(entry.path, only.path)),
  )
  // Read once, and only when a worktree is gone: its git dir may still hold
  // submodule history that the prune would delete.
  let gitDirs: Map<string, string> | undefined
  const gitDirOf = (path: string): string | null => {
    if (gitDirs === undefined) {
      const common = git.at(repo.root).soft.gitCommonDir()
      gitDirs = common === null ? new Map() : worktreeGitDirs(common)
    }
    return gitDirs.get(resolve(path)) ?? null
  }

  const items: WorktreeRow[] = []
  for (const [i, entry] of entries.entries()) {
    tick?.(i, entries.length)
    const branch = entry.branch ?? ''
    items.push(
      classifyWorktree({
        path: entry.path,
        branch,
        head: entry.head,
        isBare: entry.bare,
        isDetached: entry.detached,
        isPrimary: entry.path === repo.root,
        locked: entry.locked,
        lockReason: entry.lockReason,
        otherWorktrees: (pathsByBranch.get(branch) ?? []).filter((p) => p !== entry.path),
        repo,
        prs,
        cwd,
        git,
        probe,
        remoteTags,
        gitDirOf,
      }),
    )
  }
  return [items, new Set(pathsByBranch.keys())]
}

/**
 * A worktree, judged. When nothing settled it, unless an open PR of its
 * branch's upstream, and a PR could, the PR that holds its HEAD commit is
 * asked for, and the worktree is judged again with it.
 */
function classifyWorktree(opts: Parameters<typeof judgeWorktree>[0]): WorktreeRow {
  const row = judgeWorktree(opts)
  const { prs, head, branch } = opts
  // A full subject match is a `delete`, but not proof: an open PR keeps the
  // worktree, and a merged one shows that the work landed.
  const unsettled =
    row.verdict === 'review' ||
    row.verdict === 'keep' ||
    (row.verdict === 'delete' && subjectsAllLanded(row.evidence.subjectsLanded ?? null))
  if (!unsettled || head === null) return row
  if (!prCouldSettle(row.evidence)) return row
  const named = branch ? prs.byBranch(branch) : undefined
  if (!asksByCommit(named, head)) return row
  const found = prs.byCommit(head, branch, named)
  if (found !== undefined) return judgeWorktree({ ...opts, found })
  const missed = prs.missed(head)
  if (missed === null) return row
  return { ...row, notes: [...row.notes.filter((n) => n !== NO_PR), missed] }
}

/** The note of a worktree for which no PR was found. */
const NO_PR = 'No associated PR.'

/**
 * Whether a PR could change a worktree's verdict: it is on disk, and holds no
 * uncommitted file and no submodule work, which a PR never accounts for. Nor
 * does one settle a worktree whose HEAD is on the default branch already: the
 * PR that brought the commit there says nothing of this worktree, which may
 * have just been made from it.
 */
function prCouldSettle(evidence: WorktreeEvidence): boolean {
  return (
    evidence.onDisk === true &&
    evidence.merged !== true &&
    evidence.dirtyFiles === 0 &&
    (evidence.submodules ?? []).every(
      (s) => s.dirtyFiles === 0 && s.unpushedCommits === 0 && s.stashes === 0,
    )
  )
}

function judgeWorktree(opts: {
  path: string
  branch: string
  /** The worktree's HEAD commit; null when git reported none. */
  head: string | null
  isBare: boolean
  isDetached: boolean
  isPrimary: boolean
  locked: boolean
  lockReason: string | null
  /** Other worktrees with the same branch checked out. */
  otherWorktrees: string[]
  repo: RepoInfo
  prs: PrFinder
  /** The PR found by HEAD's commit, after a first pass did not settle the row. */
  found?: FoundPr | undefined
  cwd: string
  git: Git
  /** Answers lock-owner and working-directory questions. One per sweep: it caches the process table. */
  probe: ProcessProbe
  remoteTags: RemoteTags | undefined
  /** The private git dir of a linked worktree, by path. */
  gitDirOf: (path: string) => string | null
}): WorktreeRow {
  const { path, branch, head, isBare, isDetached, isPrimary, repo, prs, cwd, git } = opts
  const against = landedFor(repo)
  const landedOn = refOf(against)
  const landedRef = fullRefOf(against)
  const evidence: WorktreeEvidence = {
    path,
    branch: branch || null,
    head,
    bare: isBare,
    detached: isDetached,
    primary: isPrimary,
  }
  const found = opts.found ?? (branch ? prs.byBranch(branch) : undefined)
  /** How the PR was found, when not by name: a note on every row that has one. */
  let foundNote: string | null = null
  const row = (r: RowFields<WorktreeRow>): WorktreeRow => {
    // Here, not in each branch: the notes go with whatever verdict the row gets.
    const missing = evidence.missingSubmodules
    const notes = [
      ...(r.notes ?? []),
      ...(missing ? [missingSubmodulesNote(missing)] : []),
      ...(foundNote === null ? [] : [foundNote]),
    ]
    return makeRow<WorktreeRow>({ kind: 'worktree', name: path, evidence, ...r, notes })
  }
  const pinned = (why: string): WorktreeRow => row({ verdict: 'keep', action: null, why })

  if (isPrimary) return pinned('primary worktree (repo root)')

  // The caller is standing in this worktree. Proposing its removal would
  // propose removing the ground the caller is on.
  // A relative or empty `cwd` is anchored at the process cwd without folding
  // `..`, so a `..` that follows a symlink is still judged by where it really is.
  const absCwd = isAbsolute(cwd) ? cwd : `${process.cwd()}${sep}${cwd}`
  if (nodeGuard.contains(path, absCwd)) {
    return pinned("current session's worktree")
  }

  // A directory whose `.git` is gone is no longer a checkout: git lists it as
  // prunable and `git status` inside it fails. Treat it as gone; the prune
  // that drops its registration leaves the directory alone. One that may not be
  // entered is not gone: git cannot read it, and it is held back for that.
  const dirPresent = isDir(path)
  const onDisk = mayExist(join(path, '.git'))
  evidence.onDisk = onDisk
  evidence.directoryLeft = dirPresent && !onDisk

  // The worktree's git dir from the map read once per repository; a gone
  // worktree has no checkout to ask, and its git dir may still hold
  // submodule history that removing it would delete.
  const gitDir = opts.gitDirOf(path)
  // Before the reads below, so that a HEAD that moves during them shows later.
  if (onDisk) evidence.headReflog = readHeadReflog(git, gitDir)
  const submodules = inspectSubmodules(git, path, { gitDir, remoteTags: opts.remoteTags })
  const submoduleDirty = submodules.dirty.reduce((n, s) => n + s.dirtyFiles, 0)
  if (submodules.submodules.length > 0) {
    evidence.submodules = submoduleFacts(submodules)
    evidence.submoduleDirtyFiles = submoduleDirty
  }
  // Plain `worktree remove` refuses a worktree with submodules whatever their
  // state, so the remove is forced. The force also skips git's own check for
  // modified and untracked files, which the sweep makes below and `run`
  // makes again just before it removes.
  if (onDisk && submodules.forceRequired) evidence.forcedForSubmodules = true

  let dirtyFiles = 0
  /** The worktree's own status lines that count as dirty, for the notes. */
  let dirtyLines: string[] = []
  let unpushed: string[] = []
  /** What did not resolve when the commits ahead could not be counted. */
  let unresolved: string | undefined
  if (submodules.error !== null) {
    // Not counted as 0, which would say that it is clean: what it holds is not
    // known, and `readBlockers` holds it back.
    evidence.readError = submodules.error
  } else if (onDisk) {
    dirtyFiles = submodules.worktreeDirtyFiles
    dirtyLines = submodules.worktreeDirtyLines
    if (submodules.missing.length > 0) evidence.missingSubmodules = submodules.missing

    let compareAgainst = landedOn
    /** `compareAgainst` as git is asked for it. */
    let compareRef = landedRef
    if (branch) {
      // `try`: a branch with no upstream exits 128, which is an ordinary state
      // here, not a failure.
      const upstream = git.at(path).try.revParse('--abbrev-ref', `${branch}@{upstream}`)
      if (upstream.ok && upstream.value) compareAgainst = compareRef = upstream.value
    }
    // `try`: `compareAgainst` is a guess — the fallback `origin/main` need not
    // exist locally (a remote never fetched). A range that does not resolve
    // leaves the count unknown, which is not none.
    const range = git.at(path).try.logLines({ range: `${compareRef}..HEAD`, format: '%h %s' })
    if (range.ok) unpushed = range.value
    else {
      evidence.aheadUnknown = true
      // A deleted branch leaves HEAD unborn while the base resolves.
      unresolved = git.at(path).resolveRef(compareRef) === null ? compareAgainst : 'HEAD'
    }
    evidence.compareAgainst = compareAgainst
  }
  if (submodules.error === null) {
    evidence.dirtyFiles = dirtyFiles
    evidence.unpushedCommits = unpushed.length
  }

  const branchExists = !!branch && git.at(repo.root).resolveRef(`refs/heads/${branch}`) !== null
  evidence.branchExists = branchExists

  const pr = found?.pr
  const { landed, gap, note } = recordPr(evidence, found, head ?? '', repo)
  foundNote = note
  if (unpushed.length > 0) evidence.uniqueCommits = unpushed.length
  // A merged PR at HEAD lands every commit, even ones the fallback
  // `compareAgainst` (a squash merge, a deleted upstream) counts as ahead.
  // A rebase merge, cherry-pick or squash merge leaves HEAD off the default
  // branch; the patches say whether the work is there anyway. Judged from HEAD,
  // so a dirty tree is still caught by the dirty-file check below.
  const patch: Landing | null =
    landed || !onDisk || head === null
      ? null
      : judgeLanding({ root: repo.root, ref: landedRef }, head, pr, gap, git)
  if (patch !== null) recordLanding(evidence, patch)
  const patchLanded = patch !== null && patch.check !== null
  const subjects = subjectsOf(patch)
  const subjectsLanded = subjectsAllLanded(subjects)
  let unlanded =
    (unpushed.length > 0 || evidence.aheadUnknown === true) && !landed && !landingConfirmed(patch)
  if (onDisk && head !== null) {
    evidence.landedAgainst = landedOn
    // `soft`: a missing default ref reads as not merged.
    evidence.merged = mergedFact({
      landed,
      patchLanded,
      ancestor: git.at(repo.root).soft.isAncestor(head, landedRef),
    })
  }
  const dirty = dirtyFiles > 0 || submoduleDirty > 0
  // A submodule's git dir lives in the worktree's own git dir, so removing
  // the worktree, or pruning it once its directory is gone, deletes the
  // submodule's commits and stashes with it. The same risk as the worktree's
  // own unpushed commits covers them.
  const submoduleWork = submodules.unpushed.length > 0
  const submoduleWorkText = submoduleWork ? unpushedPhrase(submodules.unpushed) : ''

  // Work that a remote branch holds is not lost with the worktree. Only a
  // clean worktree on a used branch or with a detached HEAD: a dirty one has
  // files no remote holds; a fresh branch is left alone (see `branchUse`), and
  // a fresh detached HEAD too, further down (see `DETACHED_IDLE_DAYS`).
  let remoteNote: string | null = null
  const settled = landed || patchLanded || evidence.merged === true
  const onBranch = !!branch && branchExists
  if (onDisk && !settled && !dirty && !submoduleWork && head !== null && (onBranch || isDetached)) {
    const holders = remoteBranchesHolding(repo, git, head)
    if (holders.length > 0) {
      if (onBranch) evidence.branchUsed = branchUse(git.at(repo.root), branch, repo.mainBranch)
      if (isDetached || evidence.branchUsed != null) {
        const recoverable = holders.filter((h) =>
          repo.fetchedRemotes.includes(remoteOf(h, repo.allRemotes) ?? ''),
        )
        if (recoverable.length > 0) {
          evidence.recoverableFrom = recoverable
          unlanded = false
        } else {
          remoteNote = `HEAD is on ${holders.join(', ')}, but this sweep did not fetch, so those remote-tracking refs may be stale; \`--fetch\` would check them.`
        }
      }
    }
  }
  // A gone worktree's HEAD is kept by its admin dir alone, which the prune
  // deletes: on a branch that still exists the branch holds it, else only
  // another ref can. One no ref holds, or one that cannot be read, is lost.
  let headLost = false
  if (!onDisk && !onBranch) {
    evidence.headOnRef = headOnRef(git.at(repo.root), head)
    headLost = evidence.headOnRef !== true
  }
  const only = readGitDirOnly(git.at(repo.root), { gitDir, head, isDetached, evidence })
  const riskFlags = {
    'abandon-unmerged': unlanded || submoduleWork || headLost || only !== null,
    'discard-changes': dirty,
    'confirm-open-pr': pr?.state === 'OPEN',
  }
  const risks = risksFor(riskFlags)

  const blockers = readBlockers({ ...opts, onDisk, evidence, submodules })
  const removes = worktreeCommands(repo.root, evidence, 'remove')
  const pruneOnly = worktreeCommands(repo.root, evidence, 'prune')
  // Said in the reason of a row whose remove is forced for its submodules.
  // With none checked out, the force is for a missing submodule directory.
  const forced =
    evidence.forcedForSubmodules !== true
      ? ''
      : submodules.missing.length > 0 && !submodules.submodules.some((s) => s.populated)
        ? `; ${missingSubmodulesPhrase(submodules.missing)}, so the remove is forced`
        : '; its submodules are clean and pushed, so the remove is forced'
  if (blockers.length > 0) {
    const kinds = blockers.map(([kind]) => kind)
    return row({
      verdict: 'blocked',
      action: null,
      why: `blocked: ${kinds.join(', ')}`,
      blockers: kinds,
      notes: blockers.map(([, advice]) => advice),
    })
  }

  if (!onDisk && headLost) {
    // A deleted branch leaves git naming no commit: no restore command can name it.
    const sha = knownHead(head)
    const short = sha === null ? null : sha.slice(0, 12)
    const held =
      evidence.headOnRef === false
        ? `its HEAD ${short} is on no branch, tag or remote branch`
        : sha === null
          ? `its last commit is not known${branch && !branchExists ? ` (branch \`${branch}\` no longer exists)` : ''}`
          : `no ref could be shown to hold its HEAD ${short}`
    const inSubmodules = submoduleWork
      ? `; its git dir keeps work no remote has in ${submoduleWorkText}`
      : ''
    return row({
      verdict: 'review',
      action: 'prune',
      why: `directory gone, but ${held}${inSubmodules}`,
      commands: pruneOnly,
      risks,
      notes: [
        sha === null
          ? `Worktree ${path} is gone, and ${held}: pruning it may leave its last commits unreachable.`
          : `Worktree ${path} is gone, and ${held}: pruning it leaves ${sha} unreachable.`,
        ...(submoduleWork
          ? [`Its git dir also keeps ${submoduleWorkText}; pruning it deletes them.`]
          : []),
        sha === null
          ? `To keep them, find the commit first: ${gitDir === null ? '' : `it may be the second id on the last line of \`${join(gitDir, 'logs', 'HEAD')}\`, and `}\`${shellJoin(['git', '-C', repo.root, 'fsck', '--lost-found'])}\` may list it as a dangling commit. Then make a branch at it (\`git branch <name> <commit>\`), or allow abandon-unmerged to prune it anyway.`
          : `Make a branch at it (\`git branch <name> ${sha}\`), or allow abandon-unmerged to prune it anyway.`,
        ...(only?.notes ?? []),
      ],
    })
  }

  if (!onDisk && submoduleWork) {
    return row({
      verdict: 'review',
      action: 'prune',
      why: `directory gone, but its git dir keeps work no remote has in ${submoduleWorkText}`,
      commands: pruneOnly,
      risks,
      notes: [
        `Worktree ${path} is gone, but its git dir keeps ${submoduleWorkText}; pruning it deletes them.`,
        'Push the work from that git dir, or allow abandon-unmerged to prune it anyway.',
        ...(only?.notes ?? []),
      ],
    })
  }

  if (!onDisk && only !== null) {
    return row({
      verdict: 'review',
      action: 'prune',
      why: `directory gone, but ${only.why}`,
      commands: pruneOnly,
      risks,
      notes: [`Worktree ${path} is gone, but its git dir is not.`, ...only.notes],
    })
  }

  if (!onDisk) {
    return row({
      verdict: 'delete',
      action: 'prune',
      why: dirPresent
        ? 'directory is no longer a checkout (no .git); prune the stale record, the directory stays'
        : 'worktree directory no longer on disk; prune the stale record',
      commands: pruneOnly,
    })
  }

  const held: HeldWork = {
    dirtyFiles,
    submoduleDirtyFiles: submoduleDirty,
    dirtySubmodules: submodules.dirty.map((s) => s.path),
    ahead: unpushed.length,
    unresolved,
    against: evidence.compareAgainst ?? landedOn,
    submoduleWork: submoduleWorkText,
  }

  // What a worktree holding work has, said the same way whatever its verdict.
  const heldNotes = [
    `Branch: ${branch || '(detached)'}.`,
    ...(dirtyLines.length > 0
      ? [`Uncommitted: ${listed(dirtyLines.map((line) => codeSpan(porcelainPath(line))))}.`]
      : []),
    ...(unlanded && unpushed.length > 0
      ? [`Ahead of ${held.against}: ${listed(unpushed, '; ')}.`]
      : []),
    ...submodules.dirty.filter((s) => !s.populated).map(strayFilesNote),
    ...(submoduleWork
      ? [
          `Removing it also deletes the work in ${submoduleWorkText}, whose git dirs live in the worktree's own.`,
        ]
      : []),
    ...(patchLanded && unlanded
      ? [
          `Its commits are patch-equivalent to commits on ${landedOn} (${patch.check}), but ${confirmationNote(patch)}.`,
        ]
      : []),
    ...landingNotes(patch, landedOn),
    ...(remoteNote !== null ? [remoteNote] : []),
    ...(only?.notes ?? []),
    ...(unresolved === undefined
      ? []
      : [
          unresolved === 'HEAD'
            ? 'Its HEAD does not resolve, so its commits could not be counted.'
            : `${unresolved} does not resolve, so its commits could not be counted; \`--fetch\` may make it resolve.`,
        ]),
  ]
  const work = dirty || unlanded || submoduleWork
  /** The row of a worktree kept for its open PR; `notes` say what it holds, if anything. */
  const keepForOpenPr = (open: PRInfo, notes: string[] = []): WorktreeRow =>
    row({
      verdict: 'keep',
      action: 'remove',
      why: work ? `open PR #${open.number}; holds ${workPhrase(held)}` : `open PR #${open.number}`,
      commands: removes,
      risks,
      notes,
    })

  // An open PR keeps its worktree whatever it holds, as it keeps its branch:
  // the work is in flight, not left behind. Its risks still name what removing
  // it would lose, so a pick has to allow each.
  if (pr?.state === 'OPEN' && work) {
    const tip = knownHead(head)
    return keepForOpenPr(pr, [
      `Worktree ${path} has open PR #${pr.number}, and holds ${workPhrase(held)}.`,
      ...(pr.headOid !== null && tip !== null && pr.headOid !== tip
        ? [
            `PR #${pr.number}'s head is ${pr.headOid.slice(0, 12)}, not this HEAD ${tip.slice(0, 12)}, so the PR may not hold its latest commits.`,
          ]
        : []),
      ...heldNotes,
    ])
  }

  // A full subject match is not landed work: a clean worktree with unpushed
  // commits is a delete below, with abandon-unmerged, before any other delete
  // can give it a reason that leaves the commits out. A detached one first
  // waits `DETACHED_IDLE_DAYS`.
  const bySubjects = unlanded && subjectsLanded
  if (dirty || (unlanded && !bySubjects) || submoduleWork) {
    return row({
      verdict: 'review',
      action: 'remove',
      why: workPhrase(held),
      commands: removes,
      risks,
      notes: [
        `Worktree ${path} has uncommitted work or unpushed commits.`,
        ...heldNotes,
        'Decide whether to preserve, push, or discard.',
      ],
    })
  }

  // Before every delete rule: none of them looks at what the git dir holds.
  if (only !== null) {
    if (pr?.state === 'OPEN') return keepForOpenPr(pr, only.notes)
    return row({
      verdict: 'review',
      action: 'remove',
      why: `clean, but ${only.why}`,
      commands: removes,
      risks,
      notes: [
        `Worktree \`${path}\` is clean.`,
        ...(branch ? [`Branch: \`${branch}\`.`] : []),
        ...only.notes,
      ],
    })
  }

  const deletes = (
    why: string,
    { notes = [], rowRisks = risks }: { notes?: string[]; rowRisks?: Risk[] } = {},
  ): WorktreeRow =>
    row({ verdict: 'delete', action: 'remove', why, commands: removes, risks: rowRisks, notes })
  // A subject match alone never shows that the work landed.
  const subjectRisks = risksFor({ ...riskFlags, 'abandon-unmerged': true })
  const deletesBySubjects = (): WorktreeRow =>
    deletes(`clean; ${subjectsReason(subjects!, landedOn)}${forced}`, { rowRisks: subjectRisks })

  // A clean detached HEAD that the default branch or a fetched remote branch
  // holds, that a PR merged, or whose patches landed, loses no commit, and one whose commits all
  // match by subject probably loses none. Tools leave such worktrees as
  // read-only snapshots, but `git worktree add ../x origin/main` makes one too,
  // for work about to start; so its HEAD must also have sat still for a while.
  let detachedNote: string | null = null
  if (isDetached) {
    const on = evidence.merged === true ? landedOn : evidence.recoverableFrom?.join(', ')
    const bySubject = (): DetachedSafe => ({
      why: subjectsReason(subjects!, landedOn),
      at: `Detached with every commit matched by subject on ${landedOn}`,
      rowRisks: subjectRisks,
    })
    const safe: DetachedSafe | null = bySubjects
      ? bySubject()
      : pr && landed
        ? { why: `PR #${pr.number} merged`, at: `Detached at the head of merged PR #${pr.number}` }
        : patchLanded
          ? {
              why: `patch-equivalent to commits on ${landedOn} (${patch.check}); ${confirmationNote(patch)}`,
              at: `Detached with its patches on ${landedOn}`,
            }
          : on !== undefined
            ? { why: `detached at a commit on ${on}`, at: `Detached at a commit on ${on}` }
            : subjectsLanded
              ? bySubject()
              : null
    if (safe !== null) {
      const moved = headMovedAt(gitDir)
      evidence.headMovedAt = moved === null ? null : moved.toISOString()
      const idle =
        moved === null ? null : Math.max(0, Math.floor((Date.now() - moved.getTime()) / DAY_MS))
      if (idle !== null && idle >= DETACHED_IDLE_DAYS) {
        return deletes(`clean; ${safe.why}, and HEAD has not moved for ${idle} days${forced}`, {
          notes: ignoredNotes(git.at(path)),
          ...(safe.rowRisks && { rowRisks: safe.rowRisks }),
        })
      }
      const { at } = safe
      detachedNote =
        moved === null
          ? `${at}, but when its HEAD last moved could not be read, so nothing says it was not just made to start work in.`
          : moved.getTime() > Date.now() + DAY_MS
            ? `${at}, but its HEAD is dated ${moved.toISOString()}, in the future, so how long it has sat still is not known.`
            : `${at}, but its HEAD moved ${plural(idle!, 'day', 'days')} ago; a worktree made to start work in looks the same until it has sat still for ${DETACHED_IDLE_DAYS} days.`
    }
  }
  if (bySubjects && !isDetached) return deletesBySubjects()

  if (pr && landed && !isDetached) return deletes(`clean; PR #${pr.number} merged${forced}`)
  if (patchLanded && !isDetached) {
    return deletes(
      `clean; patch-equivalent to commits on ${landedOn} (${patch.check}); ${confirmationNote(patch, held.against)}${forced}`,
    )
  }
  if (branch && !branchExists) {
    return deletes(`branch \`${branch}\` no longer exists${forced}`)
  }
  if (pr && pr.state === 'OPEN') return keepForOpenPr(pr)

  // Merged by ancestry alone: a worktree just made from the default branch is
  // merged that way too, so ancestry needs a sign the branch was worked on.
  if (evidence.merged === true && branch && head !== null) {
    const used = branchUse(git.at(repo.root), branch, repo.mainBranch)
    evidence.branchUsed = used
    if (used !== null) {
      return deletes(`clean; merged into ${landedOn}, and ${USE_REASON[used]}${forced}`)
    }
  }
  if (!isDetached && evidence.recoverableFrom !== undefined) {
    return deletes(
      `clean; HEAD is on ${evidence.recoverableFrom.join(', ')}, and the branch was worked on (${USE_REASON[evidence.branchUsed!]})${forced}`,
    )
  }

  if (subjectsLanded && !isDetached) return deletesBySubjects()

  const notes = [`Worktree \`${path}\` is clean.`]
  if (branch) notes.push(`Branch: \`${branch}\`.`)
  notes.push(pr ? `PR #${pr.number} is ${pr.state}.` : NO_PR)
  if (pr && gap) notes.push(gapSentence(pr, gap, repo))
  notes.push(...landingNotes(patch, landedOn))
  if (remoteNote !== null) notes.push(remoteNote)
  if (detachedNote !== null) notes.push(detachedNote)
  return row({
    verdict: 'review',
    action: 'remove',
    why: 'clean but no clear disposability signal',
    commands: removes,
    notes,
    risks,
  })
}

/**
 * The remote-tracking branches whose history holds `head`, as
 * `<remote>/<name>`, on the default remote and every remote the sweep judges.
 * Each remote's default branch is left out: ancestry of it has its own rule.
 * Empty when there is no remote or the lookup fails.
 */
function remoteBranchesHolding(repo: RepoInfo, git: Git, head: string): string[] {
  const defaults = new Map(repo.remotes.map((r) => [r.name, r.defaultBranch]))
  if (repo.remote !== null) defaults.set(repo.remote, repo.mainBranch)
  if (defaults.size === 0) return []
  // One walk of history for every remote, not one per remote.
  const prefixes = [...defaults.keys()].map((r) => `refs/remotes/${r}/`)
  const rows = git.at(repo.root).try.forEachRef(prefixes, { format: '%(refname)', contains: head })
  if (!rows.ok) return []
  const out: string[] = []
  for (const ref of rows.value) {
    const name = ref.slice('refs/remotes/'.length)
    const remote = remoteOf(name, repo.allRemotes)
    const defaultBranch = remote === null ? undefined : defaults.get(remote)
    if (defaultBranch === undefined) continue
    if (name === `${remote}/HEAD` || name === `${remote}/${defaultBranch}`) continue
    if (!out.includes(name)) out.push(name)
  }
  return out.sort()
}

/**
 * The remote `name` (`origin/feat/x`) is a branch of: the longest remote name
 * it starts with, since git allows `/` in one (`origin/mirror`). Null for none.
 */
export function remoteOf(name: string, remotes: readonly string[]): string | null {
  let found: string | null = null
  for (const r of remotes) {
    if (name.startsWith(`${r}/`) && (found === null || r.length > found.length)) found = r
  }
  return found
}

/** Why a detached worktree's commits are not lost with it, before its wait is looked at. */
interface DetachedSafe {
  /** The reason of a `delete`. */
  why: string
  /** The start of a `review`'s note. */
  at: string
  /** The risks of the `delete`, when not the row's own. */
  rowRisks?: Risk[]
}

/**
 * Days a clean detached worktree's HEAD must have sat still before it is a
 * `delete`: a worktree just made to start work in has a detached HEAD on the
 * default branch too, and removing it would lose its ignored files.
 */
export const DETACHED_IDLE_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000

/** The latest time a `Date` can hold; a later one would throw when printed. */
const LAST_DATE_MS = 8.64e15

/**
 * The lines of `<gitDir>/logs/HEAD`, which `git worktree add` starts; empty
 * when there is no reflog (it expired, or `core.logAllRefUpdates` is off).
 * Null when one is there and cannot be read, as in the reftable format.
 */
function headLog(gitDir: string): string[] | null {
  if (existsSync(join(gitDir, 'reftable'))) return null
  try {
    return readFileSync(join(gitDir, 'logs', 'HEAD'), 'utf-8')
      .split('\n')
      .filter((line) => line !== '')
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
}

/** The {@link newestHeadMoves} of `gitDir`; null when they cannot be read. */
export function readHeadReflog(git: Git, gitDir: string | null): string[] | null {
  try {
    return gitDir === null ? null : newestHeadMoves(git, gitDir)
  } catch {
    return null
  }
}

/**
 * When the worktree's HEAD last moved: the later of the newest time in its
 * reflog and the time its `HEAD` file was written. A reflog entry carries the
 * committer date, which a commit can set to any time, and a reflog expires;
 * git writes the file each time HEAD moves. Null when neither can be read.
 */
function headMovedAt(gitDir: string | null): Date | null {
  if (gitDir === null) return null
  const times: number[] = []
  try {
    times.push(statSync(join(gitDir, 'HEAD')).mtimeMs)
  } catch {
    // The reflog may still say.
  }
  for (const line of headLog(gitDir) ?? []) {
    // `<old> <new> <name> <<email>> <seconds> <zone>[\t<message>]`
    const seconds = /> (\d+) [+-]\d{4}(?:\t|$)/.exec(line)?.[1]
    if (seconds !== undefined) times.push(Number(seconds) * 1000)
  }
  if (times.length === 0) return null
  // Not a spread: a reflog can hold more entries than a call takes arguments.
  const newest = times.reduce((a, b) => Math.max(a, b))
  return new Date(Math.min(newest, LAST_DATE_MS))
}

/**
 * The commits the detached HEAD of `gitDir` has been at that only its reflog
 * holds, with the ones under them; null when that cannot
 * be told. `head` itself is left out, with its history: the row's own rules
 * say whether that is safe to lose.
 *
 * @param git A client in the repository.
 */
export function reflogOnlyCommits(
  git: Git,
  gitDir: string,
  head: string | null,
): { sha: string; subject: string }[] | null {
  const log = headLog(gitDir)
  if (log === null) return null
  const shas = new Set<string>()
  for (const line of log) {
    const ids = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) /.exec(line)
    if (ids === null) return null
    for (const sha of [ids[1]!, ids[2]!]) if (knownHead(sha) !== null) shas.add(sha)
  }
  const tip = knownHead(head)
  if (tip !== null) shas.delete(tip)
  if (shas.size === 0) return []
  // On stdin: a long reflog names more commits than a command line holds. A
  // commit whose object is gone fails the lookup, and so does output cut short.
  const input = [...shas, ...(tip === null ? [] : [`^${tip}`])].map((l) => `${l}\n`).join('')
  try {
    return git
      .rawChecked(
        ['rev-list', '--pretty=oneline', '--stdin', '--not', '--branches', '--tags', '--remotes'],
        { input },
      )
      .stdout.split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [sha, ...subject] = line.split(' ')
        return { sha: sha!, subject: subject.join(' ') }
      })
  } catch {
    return null
  }
}

/** What is lost with a worktree's git dir and is in no file or ref: a reason, and notes. */
interface GitDirOnly {
  /** Follows `clean, but` or `directory gone, but`. */
  why: string
  notes: string[]
}

/**
 * What the worktree's own git dir may hold the only copy of, or null for
 * nothing: an operation git left unfinished, and commits its detached HEAD was
 * moved off. A detached worktree whose git dir or reflog cannot be read is
 * held the same way. Writes `operations` and `reflogOnlyCommits` into
 * `evidence`.
 *
 * @param git The client at the repository's root.
 */
function readGitDirOnly(
  git: Git,
  opts: {
    gitDir: string | null
    head: string | null
    isDetached: boolean
    evidence: WorktreeEvidence
  },
): GitDirOnly | null {
  const { gitDir, head, isDetached, evidence } = opts
  const why: string[] = []
  const notes: string[] = []
  const operations = gitDir === null ? [] : operationsIn(gitDir)
  if (operations.length > 0) {
    evidence.operations = operations
    const phrase = operationsPhrase(operations)
    why.push(phrase)
    notes.push(
      `In this worktree ${phrase}, and its git dir may hold the only copy of work, such as edits \`--autostash\` put aside. Finish or abort it (\`git status\` there says how), then sweep again, or allow abandon-unmerged to remove it anyway.`,
    )
  }
  if (isDetached) {
    const commits = gitDir === null ? null : reflogOnlyCommits(git, gitDir, head)
    if (commits === null) {
      evidence.reflogOnlyCommits = null
      why.push('whether its HEAD reflog alone holds commits could not be told')
      notes.push(
        gitDir === null
          ? 'Its git dir was not found, so an operation in progress, or commits only its HEAD reflog holds, cannot be ruled out.'
          : 'Its HEAD reflog could not be read, or names a commit that is gone, so commits only it holds cannot be ruled out; `git reflog` there lists them.',
      )
    } else if (commits.length > 0) {
      evidence.reflogOnlyCommits = commits.map((c) => c.sha)
      why.push(
        `only its HEAD reflog holds ${plural(commits.length, 'commit', 'commits')} it moved off`,
      )
      const named = commits.map((c) => `${c.sha.slice(0, 12)} ${c.subject}`.trim())
      notes.push(
        `Its HEAD moved off commits that no branch, tag or remote branch holds, and removing it deletes the reflog that does: ${listed(named, '; ')}. Make a branch at any to keep (\`git branch <name> <commit>\`), or allow abandon-unmerged to remove it anyway.`,
      )
    }
  }
  return why.length === 0 ? null : { why: why.join('; '), notes }
}

/** `a rebase is in progress`, for {@link operationsIn}'s names. */
export function operationsPhrase(operations: readonly string[]): string {
  const named = operations.map((o) => (o === 'am' ? 'a git am' : `a ${o}`))
  return `${named.join(' and ')} ${named.length === 1 ? 'is' : 'are'} in progress`
}

/**
 * A note naming the ignored files that go with the worktree `git` is at; none
 * without any. An ignored folder is one entry, so `node_modules` is not walked.
 */
function ignoredNotes(git: Git): string[] {
  const status = git.try.statusReport({ ignored: true, untrackedFiles: 'normal' })
  if (!status.ok) {
    return ['Its ignored files could not be listed; any it has are deleted with it.']
  }
  const ignored = status.value.entries.filter((e) => e.kind === 'ignored')
  if (ignored.length === 0) return []
  return [`Its ignored files are deleted with it: ${listed(ignored.map((e) => codeSpan(e.path)))}.`]
}

const USE_REASON: Record<BranchUse, string> = {
  commits: 'the branch has commits made on it',
  upstream: 'the branch was pushed to its own upstream',
}

/**
 * Reflog entries that put work on a branch: a commit, a cherry-pick, an `am`,
 * or a merge or pull that made a merge commit. A fast-forward merge or pull,
 * a rebase, a reset or a rename only moves a branch, which a fresh branch
 * tracking the default branch does on its first `git pull`.
 */
function isWorkEntry(entry: string): boolean {
  if (/^(commit|cherry-pick|am)\b/.test(entry)) return true
  return /^(merge|pull)\b/.test(entry) && !/Fast-forward/.test(entry)
}

/**
 * The sign that `branch` was worked on, or null for a branch that looks
 * freshly made. `commits`: its reflog records work (see {@link isWorkEntry}). `upstream`: it tracks a branch on a remote, and not
 * the default branch (`mainBranch`) of any remote, so someone pushed it as
 * its own branch. A branch with neither, such as one `git worktree add -b`
 * just made from the default branch, with or without `--track`, reads as
 * null: removing its worktree could lose ignored files from work about to
 * start.
 */
function branchUse(git: Git, branch: string, mainBranch: string): BranchUse | null {
  // `soft`: a branch with no reflog (core.logAllRefUpdates off) has no entries to read.
  if (git.soft.reflog(`refs/heads/${branch}`).some((e) => isWorkEntry(e.message))) {
    return 'commits'
  }
  // From the branch's own config, not the resolved name: a branch tracking a
  // local branch has remote `.`, and one tracking `upstream/main` merges the
  // default branch however its remote is spelled.
  const remote = git.configGet(`branch.${branch}.remote`)
  const merge = git.configGet(`branch.${branch}.merge`)
  if (remote && remote !== '.' && merge && merge !== `refs/heads/${mainBranch}`) return 'upstream'
  return null
}
