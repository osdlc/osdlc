import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { runChecked, spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { fakeRunner } from '@osdlc/command-seam/testing'
import { fakeGitHub, prRow, type GhPrJson, type RowOverrides } from '@osdlc/typed-gh/testing'
import { afterEach } from 'vitest'

import { openRepo, type Repo } from '../src/git/repo.ts'

const git = spawnRunner('git')
const dirs: string[] = []

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** A throwaway repository on branch `main`, removed after the test. */
export interface TestRepo {
  dir: string
  git(...argv: string[]): string
  write(files: Record<string, string | Buffer>): void
  /** Writes `files`, stages everything and commits; returns the commit. */
  commit(message: string, files?: Record<string, string | Buffer>): string
  remove(...paths: string[]): void
  /**
   * The repository, with a `gh` whose GitHub holds `prs` (typed-gh's
   * `fakeGitHub`, which takes this checkout for a clone of its repository).
   * `gh` answers the calls it does not, such as `pr diff 6`, by their argv.
   */
  open(gh?: Record<string, { stdout: string }>, prs?: GhPrJson[]): Repo
}

export function testRepo(): TestRepo {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'code-stats-test-')))
  dirs.push(dir)
  const run = (...argv: string[]) =>
    runChecked(git, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...argv], {
      cwd: dir,
      env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).stdout.trim()
  run('init', '-q', '-b', 'main')
  const write = (files: Record<string, string | Buffer>) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), content)
    }
  }
  return {
    dir,
    git: run,
    write,
    commit(message, files = {}) {
      write(files)
      run('add', '-A')
      run('commit', '-q', '--allow-empty', '-m', message)
      return run('rev-parse', 'HEAD')
    },
    remove(...paths) {
      for (const p of paths) rmSync(join(dir, p))
    },
    open(gh = {}, prs = []) {
      const porcelain = fakeRunner(gh).runner
      return openRepo(dir, {
        gh: fakeGitHub({ prs }, (argv) => porcelain.run(argv, { cwd: dir })).runner,
      })
    },
  }
}

/** A conversation comment on the PR {@link prGh} holds. */
export interface FakeComment {
  id: number
  body: string
  html_url: string
}

/**
 * A `gh` whose GitHub holds one PR, made by `prRow` from `pr`. `pr edit
 * --body` replaces its body; `edits` holds each body written. `comments`
 * are the PR's conversation comments: `pr comment` adds one and a `PATCH`
 * of one rewrites it. `writes` holds each comment write, as `post` or
 * `patch <id>`.
 */
export function prGh(
  pr: RowOverrides<GhPrJson>,
  comments: FakeComment[] = [],
): { runner: CommandRunner; edits: string[]; comments: FakeComment[]; writes: string[] } {
  const edits: string[] = []
  const writes: string[] = []
  const number = pr.number ?? 1
  const url = (id: number) =>
    `https://github.com/octo-org/hello-world/pull/${number}#issuecomment-${id}`
  const runner: CommandRunner = {
    binary: 'gh',
    run(argv) {
      if (argv[0] === 'pr' && argv[1] === 'edit') {
        edits.push(argv[argv.indexOf('--body') + 1] ?? '')
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      if (argv[0] === 'pr' && argv[1] === 'comment') {
        const id = 100 + comments.length
        comments.push({ id, body: argv[argv.indexOf('--body') + 1] ?? '', html_url: url(id) })
        writes.push('post')
        return { exitCode: 0, stdout: `${url(id)}\n`, stderr: '' }
      }
      const listed = `repos/octo-org/hello-world/issues/${number}/comments`
      if (argv.join(' ') === `api --paginate ${listed}`) {
        return { exitCode: 0, stdout: JSON.stringify(comments), stderr: '' }
      }
      const patch = /^repos\/octo-org\/hello-world\/issues\/comments\/(\d+)$/.exec(argv[3] ?? '')
      if (argv[0] === 'api' && argv[2] === 'PATCH' && patch !== null) {
        const found = comments.find((c) => c.id === Number(patch[1]))
        if (found === undefined) return { exitCode: 1, stdout: '', stderr: 'HTTP 404: Not Found' }
        found.body = (argv[argv.indexOf('-f') + 1] ?? '').replace(/^body=/, '')
        writes.push(`patch ${found.id}`)
        return { exitCode: 0, stdout: '{}', stderr: '' }
      }
      const body = edits.at(-1) ?? pr.body
      const github = fakeGitHub({ prs: [prRow({ ...pr, body })] })
      return (
        github.answer(argv) ?? {
          exitCode: 1,
          stdout: '',
          stderr: `no answer for gh ${argv.join(' ')}`,
        }
      )
    },
  }
  return { runner, edits, comments, writes }
}
