/**
 * `on_rebase_conflict: handoff`: one repair session is given the rest of a stopped rebase, runs
 * git itself, and is judged by the history it leaves.
 *
 * Nothing the session says is believed. What git was about to replay is read before it starts
 * ({@link planHandoff}), and afterwards the branch must hold exactly those commits, in order,
 * with their authors and messages ({@link checkHandoff}). Each is replayed again with
 * `git merge-tree`: one that replays without a conflict must have the very tree git makes, so the
 * session can only have chosen content where there was a conflict to resolve.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import type { Git } from '@osdlc/typed-git'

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
 * A message as git's own clean-up leaves it when a stopped commit is continued: no comment lines,
 * no trailing blanks, one blank line at most between paragraphs.
 */
function cleaned(message: string): string {
  return message
    .split('\n')
    .filter((line) => !line.startsWith('#'))
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function factsOf(git: Git, which: { range: string } | { rev: string }): CommitFacts[] {
  const out = git.log({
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

const refsOf = (git: Git): Map<string, string> =>
  new Map(
    git
      .forEachRef('refs', { format: '%(objectname) %(refname)' })
      .map((line) => [line.slice(line.indexOf(' ') + 1), line.slice(0, line.indexOf(' '))]),
  )

const short = (sha: string): string => sha.slice(0, 12)

/** `commit` replayed onto `onto`, as the rebase does it. Needs git 2.40. */
const replay = (git: Git, onto: string, commit: CommitFacts) =>
  git.mergeTree(onto, commit.sha, { mergeBase: commit.parents[0] })

/**
 * What is left of the rebase stopped in `worktree`, or why it cannot be handed over: a list with
 * a step other than a plain pick, or a git that cannot replay a commit for the check afterwards.
 */
export function planHandoff(
  git: Git,
  worktree: string,
  branch: string,
): HandoffPlan | { problem: string } {
  const replayedTo = git.resolveRef('HEAD')
  const stopped = git.resolveRef('REBASE_HEAD')
  if (replayedTo === null || stopped === null) {
    return { problem: 'git does not say which commit the rebase stopped at' }
  }
  const commits = [stopped]
  const list = resolve(worktree, git.gitPath('rebase-merge/git-rebase-todo'))
  for (const line of existsSync(list) ? readFileSync(list, 'utf8').split('\n') : []) {
    if (line.trim() === '' || line.startsWith('#')) continue
    const sha = /^(?:pick|p) ([0-9a-f]+)\b/.exec(line)?.[1]
    const commit = sha === undefined ? null : git.resolveRef(sha)
    if (commit === null) return { problem: `the rebase has a step that is not a pick: ${line}` }
    commits.push(commit)
  }
  const first = factsOf(git, { rev: stopped })[0]
  if (first?.parents.length !== 1) return { problem: `${short(stopped)} has no single parent` }
  try {
    replay(git, replayedTo, first)
  } catch (e) {
    const line = (e as Error).message.split('\n')[0]
    return { problem: `git cannot replay a commit to check the result (needs 2.40): ${line}` }
  }
  return { branch, replayedTo, commits, refs: refsOf(git) }
}

/**
 * Whether the session finished the rebase as {@link HandoffPlan} asks, and at how many commits it
 * met a conflict, or the first thing wrong. `leftMarkers` says which of a commit's `paths` still
 * hold conflict markers.
 */
export function checkHandoff(
  git: Git,
  plan: HandoffPlan,
  maxStops: number,
  leftMarkers: (rev: string, paths: string[]) => string[],
): { ok: true; stops: number } | { ok: false; why: string } {
  const bad = (why: string): { ok: false; why: string } => ({ ok: false, why })

  const state = git.repoState()
  if (state.rebasing) return bad('did not finish the rebase')
  if (git.currentBranch() !== plan.branch) return bad('left the branch it was given')
  const refs = refsOf(git)
  const own = `refs/heads/${plan.branch}`
  const changed = [...new Set([...plan.refs.keys(), ...refs.keys()])].filter(
    (ref) => ref !== own && plan.refs.get(ref) !== refs.get(ref),
  )
  if (changed.length > 0) return bad(`created, moved or deleted refs: ${changed.join(', ')}`)

  if (!git.isAncestor(plan.replayedTo, 'HEAD')) {
    return bad('changed the base or the commits already replayed')
  }
  const made = factsOf(git, { range: `${plan.replayedTo}..HEAD` })
  if (made.length !== plan.commits.length) {
    return bad(`left ${made.length} commit(s) where the rebase had ${plan.commits.length}`)
  }

  let stops = 0
  let parent = plan.replayedTo
  for (const [i, sha] of plan.commits.entries()) {
    const was = factsOf(git, { rev: sha })[0]
    const now = made[i]
    if (was === undefined || now === undefined) return bad(`lost ${short(sha)}`)
    const name = `${short(sha)} ("${was.message.split('\n')[0]}")`
    if (now.parents.length !== 1 || now.parents[0] !== parent) {
      return bad('left a history that is not one line of commits')
    }
    if (now.message !== was.message) return bad(`reworded, reordered or replaced ${name}`)
    if (now.author !== was.author) return bad(`changed the author of ${name}`)
    if (was.parents.length !== 1) return bad(`replayed ${name}, which has no single parent`)
    const expected = replay(git, parent, was)
    if (expected.status === 'clean') {
      if (git.revParse(`${now.sha}^{tree}`) !== expected.tree) {
        return bad(`changed ${name}, which had no conflict`)
      }
    } else {
      stops += 1
      if (stops > maxStops) return bad(`met more than ${maxStops} stop(s)`)
      const marked = leftMarkers(now.sha, expected.conflicts)
      if (marked.length > 0) {
        return bad(`left conflict markers in ${marked.join(', ')} at ${name}`)
      }
      const check = git.raw(['diff', '--check', parent, now.sha, '--', ...expected.conflicts])
      if (check.exitCode !== 0) {
        return bad(`left \`git diff --check\` errors at ${name}: ${check.stdout.split('\n')[0]}`)
      }
    }
    parent = now.sha
  }
  return { ok: true, stops }
}
