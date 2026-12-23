/**
 * Git settings a person can have, and states a checkout can be in, that must
 * not change what a verb answers. Real git, in throwaway repositories. The
 * Rust twin's cases are in `tests/user_config.rs`.
 */

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'

import { makeGitFixture, type GitFixture } from '../src/testing.ts'

const open: GitFixture[] = []

function repo(opts: Parameters<typeof makeGitFixture>[0] = {}): GitFixture {
  const fx = makeGitFixture(opts)
  open.push(fx)
  return fx
}

afterEach(() => {
  for (const fx of open.splice(0)) fx.cleanup()
})

const posix = process.platform !== 'win32'

describe('settings that must not change an answer', () => {
  test.runIf(posix)('log.showSignature adds no signature check to the log verbs', () => {
    const fx = repo()
    fx.commit('first', { 'a.md': 'a\n' })
    // A commit with a made-up signature, and a stand-in for gpg: git prints
    // what it says on stderr before the commit.
    const gpg = join(fx.dir, 'gpg.sh')
    writeFileSync(gpg, '#!/bin/sh\necho checked >&2\nexit 1\n')
    chmodSync(gpg, 0o755)
    fx.git.configSet('gpg.program', gpg)
    const tree = fx.git.resolveRef('HEAD^{tree}')
    const input =
      `tree ${tree}\nauthor A <a@example.invalid> 1577836800 +0000\n` +
      'committer A <a@example.invalid> 1577836800 +0000\n' +
      'gpgsig -----BEGIN PGP SIGNATURE-----\n \n made up\n -----END PGP SIGNATURE-----\n' +
      '\nsigned\n'
    const sha = fx.git
      .rawChecked(['hash-object', '-t', 'commit', '-w', '--stdin'], { input })
      .stdout.trim()
    fx.git.resetHard(sha)
    fx.git.configSet('log.showSignature', 'true')
    // The setting does change a plain `git log`.
    expect(fx.git.rawChecked(['log', '-1', '--format=%s']).stdout).not.toBe('signed\n')

    expect(fx.git.logSubject('HEAD')).toBe('signed')
    expect(fx.git.log({ format: '%H' })).toBe(`${sha}\n`)
    expect(fx.git.logLines({ format: '%H' })).toEqual([sha])
    expect(fx.git.logOneline()).toEqual([`${fx.git.shortSha('HEAD')} signed`])
    expect(fx.git.reflog()[0]?.sha).toBe(sha)
  })

  test('a change staged outside the cwd counts under diff.relative', () => {
    const fx = repo()
    fx.commit('first', { 'sub/in.md': 'in\n', 'top.md': 'top\n' })
    fx.git.configSet('diff.relative', 'true')
    writeFileSync(join(fx.dir, 'top.md'), 'top2\n')
    fx.git.add(['top.md'])
    const below = fx.git.at(join(fx.dir, 'sub'))
    expect(below.hasStagedChanges()).toBe(true)
    // `revertOnly` commits the whole index, so it must see that change.
    expect(() => below.revertOnly('HEAD', 'undo')).toThrow(/staged/)
  })

  test('branches are one per name under column.ui', () => {
    const fx = repo()
    fx.commit('first', { 'a.md': 'a\n' })
    for (const name of ['topic', 'zed']) fx.git.rawChecked(['branch', name])
    fx.git.configSet('column.ui', 'always')
    expect(fx.git.branches()).toEqual(['main', 'topic', 'zed'])
    expect(fx.git.branchExists('topic')).toBe(true)
  })
})

describe('states that must not be misread', () => {
  test('a detached HEAD is not a branch', () => {
    const fx = repo()
    fx.git.checkout(fx.commit('first', { 'a.md': 'a\n' }))
    expect(fx.git.currentBranch()).toBeNull()
    expect(fx.git.branches()).toEqual(['main'])
  })

  test.runIf(posix).each(['pre-merge-commit', 'commit-msg'])(
    'a clean merge the %s hook refuses is a failure, not a conflict',
    (name) => {
      const fx = repo()
      const lines = (first: string, last: string) => `${first}\nb\nc\nd\ne\nf\n${last}\n`
      fx.commit('base', { 'f.md': lines('a', 'g') })
      fx.git.checkout('main', { branch: 'topic' })
      fx.commit('theirs', { 'f.md': lines('a', 'G') })
      fx.git.checkout('main')
      fx.commit('ours', { 'f.md': lines('A', 'g') })
      const hooks = join(fx.dir, 'own-hooks')
      mkdirSync(hooks)
      writeFileSync(join(hooks, name), '#!/bin/sh\necho refused >&2\nexit 1\n')
      chmodSync(join(hooks, name), 0o755)
      fx.git.configSet('core.hooksPath', hooks)

      // Both sides changed `f.md`, so git prints "Auto-merging f.md".
      const got = fx.git.try.merge('topic')
      expect(got).toMatchObject({ ok: false, error: { kind: 'exit', message: 'refused' } })
      expect(fx.git.repoState().merging).toBe(true)
      fx.git.mergeAbort()
    },
  )

  test.each(['merge', 'apply'])(
    'a %s rebase stopped by an untracked file is a failure, not a conflict',
    (backend) => {
      const fx = repo()
      fx.commit('base', { 'f.md': 'base\n', 'k.md': 'k\n' })
      fx.git.checkout('main', { branch: 'topic' })
      // A rebase prints subjects, so one that reads like git's own words.
      fx.commit('one: needs merge', { 'f.md': 'topic\n' })
      fx.commit('two', { 'new.md': 'new\n' })
      fx.git.checkout('main')
      fx.commit('moved', { 'f.md': 'main\n' })
      fx.git.checkout('topic')
      fx.git.configSet('rebase.backend', backend)
      // Without its pin, this hides the apply backend's conflict report.
      fx.git.configSet('merge.verbosity', '0')

      expect(fx.git.rebase('main')).toEqual({ status: 'conflict', conflicts: ['f.md'] })
      // Continued with the path still unmerged, it is a conflict still.
      expect(fx.git.rebaseContinue().status).toBe('conflict')
      // Resolved, but the next commit adds a file that is there untracked.
      writeFileSync(join(fx.dir, 'f.md'), 'both\n')
      fx.git.add(['f.md'])
      // First, an unstaged change to another file: git's words speak of
      // conflicts, and there is none.
      writeFileSync(join(fx.dir, 'k.md'), 'edited\n')
      expect(fx.git.try.rebaseContinue()).toMatchObject({ ok: false, error: { kind: 'exit' } })
      writeFileSync(join(fx.dir, 'k.md'), 'k\n')
      writeFileSync(join(fx.dir, 'new.md'), 'mine\n')
      expect(fx.git.try.rebaseContinue()).toMatchObject({ ok: false, error: { kind: 'exit' } })
      expect(fx.git.lsFilesUnmerged()).toEqual([])
      rmSync(join(fx.dir, 'new.md'))
      fx.git.rebaseAbort()
    },
  )

  test('a conflict is one with the apply backend, and without a readable path', () => {
    const fx = repo()
    fx.commit('base', { 'f.md': 'base\n', 'r.md': 'one\ntwo\nthree\n' })
    fx.git.checkout('main', { branch: 'topic' })
    fx.commit('theirs', { 'f.md': 'topic\n' })
    fx.git.checkout('main')
    fx.commit('ours', { 'f.md': 'main\n' })
    fx.git.checkout('topic')
    const apply = fx.git.rebase('main', { config: [['rebase.backend', 'apply']] })
    expect(apply.status).toBe('conflict')
    fx.git.rebaseAbort()

    // Renamed to two names: git's report names no path this reads.
    for (const [branch, to] of [
      ['left', 'l.md'],
      ['right', 'r2.md'],
    ] as const) {
      fx.git.checkout('main', { branch })
      fx.git.rawChecked(['mv', 'r.md', to])
      fx.git.commit({ message: branch })
    }
    expect(fx.git.merge('left')).toEqual({ status: 'conflict', conflicts: [] })
    expect(fx.git.lsFilesUnmerged()).not.toEqual([])
  })

  // Windows drops a trailing space from a folder's name.
  test.runIf(posix)('a folder name that ends in a space is read whole', () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'typed-git-space-')))
    try {
      const top = join(parent, 'spaced ')
      const { git } = repo({ dir: top })
      expect(git.topLevel()).toBe(top)
      expect(git.gitDir()).toBe(join(top, '.git'))
      expect(git.mainCheckout()).toBe(top)
      const bare = repo({ dir: join(parent, 'bare '), bare: true })
      expect(bare.git.gitDir()).toBe(join(parent, 'bare '))
      expect(bare.git.gitCommonDir()).toBe(join(parent, 'bare '))
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
})
