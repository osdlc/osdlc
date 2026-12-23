/**
 * Git operations left unfinished: a rebase, `am`, bisect, merge, cherry-pick or
 * revert that stopped half way.
 *
 * git detaches HEAD for a rebase and a bisect, so `git worktree list` shows such
 * a worktree as detached and the branch it is on as free. Neither is true: the
 * branch is moved, or checked out again, when the operation ends, and the git
 * dir holds what it still needs. That can be the only copy of a person's edits
 * (`--autostash`).
 *
 * git has no command that lists this for every worktree, so the state files are
 * read from each git dir, as git's own prompt script does.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Git } from '@osdlc/typed-git'

import { worktreeGitDirs } from './submodules.ts'

/** The first of `names` in `gitDir` with content, trimmed; null for none. */
function readFirst(gitDir: string, names: readonly string[]): string | null {
  for (const name of names) {
    try {
      const text = readFileSync(join(gitDir, name), 'utf-8').trim()
      if (text !== '') return text
    } catch {
      // Absent, or not readable: the next one may be there.
    }
  }
  return null
}

/** The operations unfinished in `gitDir` (a worktree's own), as git names them; empty for none. */
export function operationsIn(gitDir: string): string[] {
  const has = (name: string): boolean => existsSync(join(gitDir, name))
  const out: string[] = []
  // `rebase-apply` is a rebase's (the apply backend) or an `am`'s; `applying` marks the second.
  if (has('rebase-merge') || (has('rebase-apply') && !has('rebase-apply/applying'))) {
    out.push('rebase')
  }
  if (has('rebase-apply/applying')) out.push('am')
  if (has('BISECT_LOG')) out.push('bisect')
  if (has('MERGE_HEAD')) out.push('merge')
  if (has('CHERRY_PICK_HEAD')) out.push('cherry-pick')
  if (has('REVERT_HEAD')) out.push('revert')
  // Between two picks of a series neither head file is there.
  if (has('sequencer') && !out.includes('cherry-pick') && !out.includes('revert')) {
    out.push('cherry-pick or revert')
  }
  return out
}

/**
 * The local branches an unfinished rebase or bisect in `gitDir` will move or
 * check out again: the one being rebased, those `--update-refs` carries along,
 * and the one a bisect started from.
 */
export function branchesBusyIn(gitDir: string): string[] {
  const heads = 'refs/heads/'
  const out = new Set<string>()
  const rebased = readFirst(gitDir, ['rebase-merge/head-name', 'rebase-apply/head-name'])
  if (rebased?.startsWith(heads)) out.add(rebased.slice(heads.length))
  for (const line of readFirst(gitDir, ['rebase-merge/update-refs'])?.split('\n') ?? []) {
    if (line.startsWith(heads)) out.add(line.slice(heads.length).trim())
  }
  // A bisect from a detached HEAD records its sha here, which names no branch.
  const bisected = readFirst(gitDir, ['BISECT_START'])
  if (bisected !== null)
    out.add(bisected.startsWith(heads) ? bisected.slice(heads.length) : bisected)
  return [...out]
}

/**
 * The branches an unfinished rebase or bisect holds in any worktree of the
 * repository at `root`, the main checkout included, each with the path of that
 * worktree. `git branch -D` refuses these; `git update-ref -d`, which a run
 * deletes with, does not.
 */
export function branchesBusy(git: Git, root: string): Map<string, string> {
  const common = git.at(root).soft.gitCommonDir()
  if (common === null) return new Map()
  const gitDirs = [[root, common] as const, ...worktreeGitDirs(common)]
  return new Map(
    gitDirs.flatMap(([path, dir]) => branchesBusyIn(dir).map((name) => [name, path] as const)),
  )
}
