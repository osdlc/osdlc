/** A bare authority and a worker repository that knows it as `authority`. */

import { join } from 'node:path'

import { spawnRunner, type CommandResult, type CommandRunner } from '@osdlc/command-seam'
import { type Git } from '@osdlc/typed-git'
import { makeBareAndWorker, makeGitFixture } from '@osdlc/typed-git/testing'

export interface Pair {
  root: string
  authority: string
  worker: string
  authorityGit: Git
  workerGit: Git
  /** A fresh repository under `root` with one commit, to fetch into. */
  reader(name: string): string
  cleanup(): void
}

export function makePair(): Pair {
  const pair = makeBareAndWorker({ remoteName: 'authority' })
  pair.worker.commit('init', { '.gitkeep': '' })
  return {
    root: pair.parent,
    authority: pair.bare.dir,
    worker: pair.worker.dir,
    authorityGit: pair.bare.git,
    workerGit: pair.worker.git,
    reader(name) {
      const fx = makeGitFixture({ dir: join(pair.parent, name) })
      fx.commit('init', { '.gitkeep': '' })
      return fx.dir
    },
    cleanup: pair.cleanup,
  }
}

export const REF = 'refs/locks/build-cache'

/** Real git, except that every call of `verb` that `when` picks gives `result`. */
export function failing(
  verb: string,
  result: Partial<CommandResult> = {},
  when: (argv: readonly string[]) => boolean = () => true,
): CommandRunner {
  const real = spawnRunner('git', { absolutePathOnly: true })
  return {
    binary: 'git',
    run: (argv, opts) =>
      argv[0] === verb && when(argv)
        ? { exitCode: 128, stdout: '', stderr: 'fatal: broken', ...result }
        : real.run(argv, opts),
  }
}

/** The value `fn` throws; fails the test when it returns normally. */
export function thrownBy(fn: () => unknown): unknown {
  try {
    fn()
  } catch (e) {
    return e
  }
  throw new Error('expected a throw')
}

export function samplePayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { holder: 'worker-a', token: '7f1c', state: 'held', ...over }
}
