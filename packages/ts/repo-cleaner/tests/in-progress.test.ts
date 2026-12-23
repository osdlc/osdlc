import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { gitClient } from '../src/git-client.ts'
import { branchesBusy, branchesBusyIn, operationsIn } from '../src/in-progress.ts'
import { commitFile, git, newRepo, sh } from './helpers.ts'

/** The git dir of the checkout at `dir`. */
const gitDir = (dir: string): string => sh(dir, ['rev-parse', '--absolute-git-dir'])

/** `topic` and `main` both change `f.txt`, so replaying one on the other stops on a conflict. */
function conflicting(prefix: string): string {
  const root = newRepo(prefix)
  commitFile(root, 'f.txt', 'one\n', 'start f')
  sh(root, ['switch', '-q', '-c', 'topic'])
  commitFile(root, 'f.txt', 'topic\n', 'topic changes f')
  sh(root, ['switch', '-q', 'main'])
  commitFile(root, 'f.txt', 'main\n', 'main changes f')
  return root
}

describe('operations in progress', () => {
  test('a checkout with none reports none', () => {
    const root = conflicting('busy-none')
    expect(operationsIn(gitDir(root))).toEqual([])
    expect(branchesBusy(gitClient(root, undefined), root)).toEqual(new Map())
  })

  test.each(['--merge', '--apply'])(
    'a rebase stopped on a conflict (%s) holds its branch',
    (how) => {
      const root = conflicting('busy-rebase')
      const wt = join(root, '..', `${root.split('/').at(-1)}-wt`)
      sh(root, ['worktree', 'add', '-q', wt, 'topic'])
      git(['rebase', how, 'main'], wt)
      expect(operationsIn(gitDir(wt))).toEqual(['rebase'])
      expect(branchesBusyIn(gitDir(wt))).toEqual(['topic'])
      // git itself lists the worktree as detached, on no branch.
      expect(
        gitClient(root, undefined)
          .worktrees()
          .find((w) => w.path === realpathSync(wt))?.branch,
      ).toBeFalsy()
      expect(branchesBusy(gitClient(root, undefined), root)).toEqual(
        new Map([['topic', realpathSync(wt)]]),
      )
    },
  )

  test('a rebase in the main checkout holds its branch', () => {
    const root = conflicting('busy-main')
    sh(root, ['switch', '-q', 'topic'])
    git(['rebase', 'main'], root)
    expect(branchesBusy(gitClient(root, undefined), root)).toEqual(new Map([['topic', root]]))
  })

  test('a rebase with --update-refs holds the branches it carries along', () => {
    const root = conflicting('busy-stack')
    sh(root, ['switch', '-q', '-c', 'stacked', 'topic'])
    commitFile(root, 'g.txt', 'g\n', 'more on topic')
    git(['rebase', '--update-refs', 'main'], root)
    expect(branchesBusyIn(gitDir(root)).sort()).toEqual(['stacked', 'topic'])
  })

  test('a bisect holds the branch it started from', () => {
    const root = conflicting('busy-bisect')
    commitFile(root, 'g.txt', 'g\n', 'more')
    sh(root, ['bisect', 'start', 'HEAD', 'HEAD~2'])
    expect(operationsIn(gitDir(root))).toEqual(['bisect'])
    expect(branchesBusy(gitClient(root, undefined), root)).toEqual(new Map([['main', root]]))
  })

  test('a merge, a cherry-pick and an am are named, and hold no other branch', () => {
    const merging = conflicting('busy-merge')
    git(['merge', 'topic'], merging)
    expect(operationsIn(gitDir(merging))).toEqual(['merge'])

    const picking = conflicting('busy-pick')
    git(['cherry-pick', 'topic'], picking)
    expect(operationsIn(gitDir(picking))).toEqual(['cherry-pick'])

    const applying = conflicting('busy-am')
    sh(applying, ['format-patch', '-q', '-1', 'topic', '-o', gitDir(applying)])
    git(['am', join(gitDir(applying), '0001-topic-changes-f.patch')], applying)
    expect(existsSync(join(gitDir(applying), 'rebase-apply'))).toBe(true)
    expect(operationsIn(gitDir(applying))).toEqual(['am'])
    expect(branchesBusy(gitClient(applying, undefined), applying)).toEqual(new Map())
  })
})
