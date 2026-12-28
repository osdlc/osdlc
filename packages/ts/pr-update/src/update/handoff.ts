/**
 * `on_rebase_conflict: handoff`: one repair session is given the rest of a stopped rebase, runs
 * git itself, and is judged by the history it leaves.
 *
 * Nothing the session says is believed. What git was about to replay is read before it starts
 * ({@link planHandoff}), and afterwards the branch must hold exactly those commits, in order,
 * with their authors and messages ({@link checkHandoff}). Each is replayed again with
 * `git merge-tree`: one that replays without a conflict must have the very tree git makes, so the
 * session can only have chosen content in a commit that had a conflict to resolve. What it changed
 * there outside the conflicted files is allowed, since a resolution can need it, and is reported.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import type { AsyncGit } from '@osdlc/typed-git'

import { isScratchBranch } from '../run-trees.ts'

/** What a stopped rebase still has to do, read before the session starts. */
export interface HandoffPlan {
  /** The branch the rebase works on, which only git's own finish may move. */
  branch: string
  /** HEAD at the stop: the base, and the commits already replayed on it. */
  replayedTo: string
  /** The commits left to replay, oldest first: the stopped one, then git's list. */
  commits: string[]
  /** Every ref and the object it names. */
  refs: ReadonlyMap<string, string>
  /**
   * The object of every file staged at the stop, by path. What the run's own resolvers rebuilt is
   * in it, and is not the session's work. A file still in conflict is not.
   */
  staged: ReadonlyMap<string, string>
  /** The files staged as deleted at the stop, by git or by a resolver. */
  removed: ReadonlySet<string>
}

/** What a commit keeps through a rebase, and its parents. */
interface CommitFacts {
  sha: string
  parents: string[]
  author: string
  message: string
}

const FIELD = '\0'
const RECORD = '\x1e'
const FACTS = 'format:%H%x00%P%x00%an <%ae> %at%x00%B%x1e'

/**
 * A message as git's own clean-up leaves it when a stopped commit is continued: no trailing
 * blanks, one blank line at most between paragraphs. Lines that start with `#` stay, since the
 * session runs with `commit.cleanup=scissors` (`HANDOFF_SESSION`).
 */
function cleaned(message: string): string {
  return message
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Whether git replayed the text `was`, of a message or an author, as `now`. Bytes that are not
 * valid UTF-8 are read here as U+FFFD, and git takes them for Latin-1 when it commits them again.
 */
function sameText(was: string, now: string | undefined): boolean {
  if (now === undefined || was === now || !was.includes('\ufffd')) return was === now
  const parts = was.split(/\ufffd+/).map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
  return new RegExp(`^${parts.join('[\\u0080-\\u00ff\\ufffd]+')}$`).test(now)
}

async function factsOf(
  git: AsyncGit,
  which: { range: string } | { rev: string },
): Promise<CommitFacts[]> {
  const out = await git.log({
    ...which,
    ...('rev' in which ? { maxCount: 1 } : { reverse: true }),
    format: FACTS,
  })
  return out
    .split(RECORD)
    .map((record) => record.replace(/^\n/, '').split(FIELD))
    .filter((fields) => fields.length === 4)
    .map(([sha = '', parents = '', author = '', message = '']) => ({
      sha,
      parents: parents.split(' ').filter((p) => p !== ''),
      author,
      message: cleaned(message),
    }))
}

const refsOf = async (git: AsyncGit): Promise<Map<string, string>> =>
  new Map(
    (await git.forEachRef('refs', { format: '%(objectname) %(refname)' })).map((line) => [
      line.slice(line.indexOf(' ') + 1),
      line.slice(0, line.indexOf(' ')),
    ]),
  )

const short = (sha: string): string => sha.slice(0, 12)

const treeOf = async (git: AsyncGit, rev: string): Promise<string> =>
  (await git.rawChecked(['rev-parse', '--verify', `${rev}^{tree}`])).stdout.trim()

const filesBetween = (git: AsyncGit, from: string, to: string): Promise<string[]> =>
  git.diffNameOnly({ rangeArgs: [from, to], noRenames: true })

/** The object of each file in the index by path, less those in conflict. */
const stagedFiles = async (git: AsyncGit): Promise<Map<string, string>> =>
  new Map(
    (await git.rawChecked(['ls-files', '--stage', '-z'])).stdout
      .split('\0')
      .map((line) => /^\d+ ([0-9a-f]+) 0\t(.+)$/s.exec(line))
      .filter((m) => m !== null)
      .map((m) => [m[2]!, m[1]!]),
  )

/** One error of `git diff --check`: the file, and what is wrong with the line's own text. */
interface WhitespaceError {
  path: string
  what: string
}

/**
 * What `git diff --check` reports for `paths` between two commits or trees, without the line
 * numbers: a line that moved is the same error. The paths go in batches, since Windows limits the
 * length of a command line.
 *
 * @throws when git cannot tell, so that this is never taken for no errors.
 */
async function whitespaceErrors(
  git: AsyncGit,
  from: string,
  to: string,
  paths: string[],
): Promise<WhitespaceError[]> {
  const errors: WhitespaceError[] = []
  for (let i = 0; i < paths.length; i += 100) {
    const batch = paths.slice(i, i + 100)
    const res = await git.raw(['--literal-pathspecs', 'diff', '--check', from, to, '--', ...batch])
    // 2 when it found some.
    if (res.exitCode !== 0 && res.exitCode !== 2) {
      throw new Error(`git diff --check: ${res.stderr.trim() || `exit code ${res.exitCode}`}`)
    }
    for (const line of res.stdout.split('\n')) {
      // `<path>:<line>: <what>`, then the added line itself, but for a blank line at the end.
      const last = errors.at(-1)
      const found = /^(.*?):\d+: (.*)$/.exec(line)
      if (line.startsWith('+') && last !== undefined) last.what += `: ${line.slice(1)}`
      else if (found !== null) errors.push({ path: found[1]!, what: found[2]! })
    }
  }
  return errors
}

/**
 * The errors of `found` in lines that `commit` does not have in any file it touched. By the line
 * and not the file: the base may have renamed the file, or deleted it and with it lines the commit
 * only kept.
 */
async function notFrom(
  git: AsyncGit,
  commit: CommitFacts,
  found: WhitespaceError[],
): Promise<WhitespaceError[]> {
  if (found.length === 0) return []
  const nothing = await git.rawChecked(['hash-object', '-t', 'tree', '--stdin'], { input: '' })
  const touched = await filesBetween(git, commit.parents[0]!, commit.sha)
  const its = await whitespaceErrors(git, nothing.stdout.trim(), commit.sha, touched)
  const known = new Set(its.map((e) => e.what))
  return found.filter((e) => !known.has(e.what))
}

/**
 * `commit` replayed onto `onto`, as the rebase does it. Merge attributes are read from `onto`, as
 * the rebase had it checked out, not from the worktree, where the session could have left a
 * `.gitattributes` that turns a clean replay into a conflict. git 2.41 is the first that can.
 */
const replay = (git: AsyncGit, onto: string, commit: CommitFacts) =>
  git.mergeTree(onto, commit.sha, {
    mergeBase: commit.parents[0],
    env: { GIT_ATTR_SOURCE: onto },
  })

/** Whether `base` already holds the change of `commit`, so that replaying it there does nothing. */
async function heldBy(git: AsyncGit, base: string, commit: CommitFacts): Promise<boolean> {
  const there = await replay(git, base, commit)
  return there.status === 'clean' && there.tree === (await treeOf(git, base))
}

/**
 * What is left of the rebase stopped in `worktree`, or why it cannot be handed over: a list with
 * a step other than a plain pick, or a git that cannot replay a commit for the check afterwards.
 */
export async function planHandoff(
  git: AsyncGit,
  worktree: string,
  branch: string,
): Promise<HandoffPlan | { problem: string }> {
  const replayedTo = await git.resolveRef('HEAD')
  const stopped = await git.resolveRef('REBASE_HEAD')
  if (replayedTo === null || stopped === null) {
    return { problem: 'git does not say which commit the rebase stopped at' }
  }
  const commits = [stopped]
  const list = resolve(worktree, await git.gitPath('rebase-merge/git-rebase-todo'))
  // Empty at a stop on the last commit, but there. Only git's other backend (`apply`) has none.
  if (!existsSync(list)) return { problem: 'git does not say which commits are left to replay' }
  for (const line of readFileSync(list, 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue
    const sha = /^(?:pick|p) ([0-9a-f]+)\b/.exec(line)?.[1]
    const commit = sha === undefined ? null : await git.resolveRef(sha)
    if (commit === null) return { problem: `the rebase has a step that is not a pick: ${line}` }
    commits.push(commit)
  }
  const first = (await factsOf(git, { rev: stopped }))[0]
  if (first?.parents.length !== 1) return { problem: `${short(stopped)} has no single parent` }
  try {
    // An older git ignores the variable `replay` sets, but refuses the option it stands for.
    await git.rawChecked([`--attr-source=${replayedTo}`, 'rev-parse', 'HEAD'])
    await replay(git, replayedTo, first)
  } catch (e) {
    const line = (e as Error).message.split('\n')[0]
    return { problem: `git cannot replay a commit to check the result (needs 2.41): ${line}` }
  }
  const removed = (
    await git.rawChecked([
      'diff',
      '--cached',
      '--name-only',
      '--no-renames',
      '--diff-filter=D',
      '-z',
      'HEAD',
    ])
  ).stdout.split('\0')
  return {
    branch,
    replayedTo,
    commits,
    refs: await refsOf(git),
    staged: await stagedFiles(git),
    removed: new Set(removed.filter((p) => p !== '')),
  }
}

/**
 * Whether the session finished the rebase as {@link HandoffPlan} asks, and at how many commits it
 * met a conflict, or the first thing wrong. `beside` names the files it changed in those commits
 * outside the conflicted ones. What the commit itself or a resolver wrote is not held against it.
 * `leftMarkers` says which of a commit's `paths` hold conflict markers.
 */
export async function checkHandoff(
  git: AsyncGit,
  plan: HandoffPlan,
  maxStops: number,
  leftMarkers: (rev: string, paths: string[]) => Promise<string[]>,
): Promise<{ ok: true; stops: number; beside: string[] } | { ok: false; why: string }> {
  const bad = (why: string): { ok: false; why: string } => ({ ok: false, why })

  const state = await git.repoState()
  if (state.rebasing) return bad('did not finish the rebase')
  if ((await git.currentBranch()) !== plan.branch) return bad('left the branch it was given')
  const refs = await refsOf(git)
  const own = `refs/heads/${plan.branch}`
  // Another run in this repository makes and drops scratch branches of its own meanwhile.
  const changed = [...new Set([...plan.refs.keys(), ...refs.keys()])].filter(
    (ref) =>
      ref !== own &&
      !isScratchBranch(ref.replace(/^refs\/heads\//, '')) &&
      plan.refs.get(ref) !== refs.get(ref),
  )
  if (changed.length > 0) {
    return bad(
      `created, moved or deleted refs: ${changed.join(', ')} (or another git command in this repository did meanwhile, such as a fetch; then run again)`,
    )
  }

  if (!(await git.isAncestor(plan.replayedTo, 'HEAD'))) {
    return bad('changed the base or the commits already replayed')
  }
  const made = await factsOf(git, { range: `${plan.replayedTo}..HEAD` })
  const count = `left ${made.length} commit(s) where the rebase had ${plan.commits.length}`

  let stops = 0
  let next = 0
  const beside = new Set<string>()
  /** Every file the session chose content for so far. */
  const written = new Set<string>()
  let parent = plan.replayedTo
  for (const sha of plan.commits) {
    const was = (await factsOf(git, { rev: sha }))[0]
    if (was === undefined) return bad(`lost ${short(sha)}`)
    if (was.parents.length !== 1) return bad(`replayed ${short(sha)}, which has no single parent`)
    const expected = await replay(git, parent, was)
    const name = `${short(sha)} ("${was.message.split('\n')[0]}")`
    const now = made[next]
    // git itself drops a commit whose change is already there, unless it was empty before. When it
    // touches a file the session wrote, the base must have held the change before the session:
    // otherwise the session may have squashed it into an earlier commit.
    if (expected.status === 'clean' && expected.tree === (await treeOf(git, parent))) {
      const files = await filesBetween(git, was.parents[0]!, sha)
      if (files.length > 0) {
        if (!files.some((p) => written.has(p)) || (await heldBy(git, plan.replayedTo, was)))
          continue
        if (!sameText(was.message, now?.message)) {
          return bad(`has no commit for ${name}, whose change is in a file it resolved earlier`)
        }
      }
    }
    next += 1
    if (now === undefined) return bad(count)
    if (now.parents.length !== 1 || now.parents[0] !== parent) {
      return bad('left a history that is not one line of commits')
    }
    if (!sameText(was.message, now.message)) return bad(`reworded, reordered or replaced ${name}`)
    if (!sameText(was.author, now.author)) return bad(`changed the author of ${name}`)
    if (expected.status === 'clean') {
      if ((await treeOf(git, now.sha)) !== expected.tree) {
        return bad(`changed ${name}, which had no conflict`)
      }
    } else {
      stops += 1
      if (stops > maxStops) return bad(`met more than ${maxStops} stop(s)`)
      // On a conflict `expected.tree` holds git's half-merged files. What differs outside the
      // conflicted ones is the session's, but for what a resolver had staged at the first stop.
      const differs = await filesBetween(git, expected.tree, now.sha)
      const first = sha === plan.commits[0]
      const own = async (paths: string[]): Promise<string[]> => {
        if (!first) return paths
        const kept: string[] = []
        for (const p of paths) {
          const object = await git.resolveRef(`${now.sha}:${p}`)
          if (object === null ? !plan.removed.has(p) : plan.staged.get(p) !== object) kept.push(p)
        }
        return kept
      }
      const conflicted = await own(expected.conflicts)
      const others = await own(differs.filter((p) => !expected.conflicts.includes(p)))
      for (const p of others) beside.add(p)
      for (const p of [...conflicted, ...others]) written.add(p)
      const marked = await leftMarkers(now.sha, conflicted)
      for (const p of await leftMarkers(now.sha, others)) {
        if (!(await leftMarkers(expected.tree, [p])).includes(p)) marked.push(p)
      }
      if (marked.length > 0) {
        return bad(`left conflict markers in ${marked.join(', ')} at ${name}`)
      }
      const errors = [
        ...(await notFrom(git, was, await whitespaceErrors(git, parent, now.sha, conflicted))),
        ...(await whitespaceErrors(git, expected.tree, now.sha, others)),
      ]
      if (errors.length > 0) {
        return bad(
          `left \`git diff --check\` errors at ${name}: ${errors[0]!.path}: ${errors[0]!.what}`,
        )
      }
    }
    parent = now.sha
  }
  if (next !== made.length) return bad(count)
  return { ok: true, stops, beside: [...beside] }
}
