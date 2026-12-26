/**
 * A `--repo` target with no checkout on this machine, served from a managed clone, through the
 * CLI. `gh` is `tests/fake-gh.mjs`, put first on PATH and run as the real program, which clones
 * a local bare repository: nothing reaches the network.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  chmodSync,
  cpSync,
  statSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { EXIT, captureContext } from '@osdlc/cli-tool'
import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { osdlcDirs } from '@osdlc/ecosystem'
import { releaseLock } from '@osdlc/file-lock'
import { makeGitFixture } from '@osdlc/typed-git/testing'

import { main, type CliSeams } from '../src/cli.ts'
import { machineFile, prUpdatePaths } from '../src/machine.ts'
import { pruneMirror } from '../src/prune.ts'
import { prUpdateTrustStore } from '../src/trust.ts'
import {
  CLONE_MARKER,
  CLONE_STAMP,
  claimCloneLock,
  cloneLockPath,
  markMirrorDir,
  writeMirrorAnswer,
  type MirrorAnswer,
} from '../src/mirror.ts'
import { CONFIG_INVALID_EXIT } from '@osdlc/config-layers'
import { allToolsInstalled, canDenyAccess, isolatedEnv, literal, worktreePaths } from './support.ts'
import { forwarded } from './support-signal.ts'

vi.mock('@osdlc/command-seam', async (original) =>
  (await import('./support-signal.ts')).mockForwarding(original),
)

const FAKE_GH = fileURLToPath(new URL('./fake-gh.mjs', import.meta.url))

let scratch: string
let project: string
/** The bare repository the fake `gh` clones acme/api from, and that pushes land in. */
let remote: string
let topic: string
let env: Record<string, string>
/** The default clone directory for `env`. */
let repos: string
let ghLog: string

/** Run git in `dir`, and fail the test when it fails. */
function git(dir: string, ...argv: string[]): string {
  const res = spawnRunner('git').run(argv, { cwd: dir })
  if (res.exitCode !== 0) throw new Error(`git ${argv.join(' ')}: ${res.stderr}`)
  return res.stdout.trim()
}

beforeEach(() => {
  scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'pr-update-clone-')))
  const root = makeGitFixture({ dir: join(scratch, 'dev', 'widgets') })
  root.commit('init', { 'a.txt': 'a' })
  root.git.remoteAdd('origin', 'https://github.com/o/r.git')
  project = root.dir

  // acme/api, whose `topic` is one commit behind `main`, as a bare repository on "github.com".
  const work = makeGitFixture({ dir: join(scratch, 'work') })
  work.commit('base', { 'a.txt': 'a' })
  work.git.rawChecked(['checkout', '-q', '-b', 'topic'])
  topic = work.commit('topic work', { 't.txt': 't' })
  work.git.rawChecked(['checkout', '-q', 'main'])
  work.commit('main moves', { 'm.txt': 'm' })
  const ghRoot = join(scratch, 'gh')
  remote = join(ghRoot, 'github.com', 'acme', 'api.git')
  mkdirSync(dirname(remote), { recursive: true, mode: 0o755 })
  git(scratch, 'clone', '-q', '--bare', work.dir, remote)
  writeFileSync(
    join(ghRoot, 'prs.json'),
    JSON.stringify({
      'acme/api': [
        {
          number: 7,
          state: 'OPEN',
          title: 'topic',
          url: 'https://github.com/acme/api/pull/7',
          baseRefName: 'main',
          headRefName: 'topic',
          headRefOid: topic,
          isDraft: false,
          isCrossRepository: false,
          labels: [],
          reviews: [],
        },
      ],
    }),
  )

  // The fake gh, first on PATH, as `gh` and, for Windows, `gh.cmd`.
  const bin = join(scratch, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec node "${FAKE_GH}" "$@"\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  writeFileSync(join(bin, 'gh.cmd'), `@node "${FAKE_GH}" %*\r\n`)
  ghLog = join(scratch, 'gh.log')
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
  // So the Windows lookup spells the fake gh's extension one way (`ghHelper`).
  vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD')
  vi.stubEnv('FAKE_GH_ROOT', ghRoot)
  vi.stubEnv('FAKE_GH_LOG', ghLog)

  env = isolatedEnv(join(scratch, 'env'))
  repos = prUpdatePaths(osdlcDirs({ env })).repos
})
afterEach(() => {
  forwarded.signal = undefined
  vi.unstubAllEnvs()
  rmSync(scratch, { recursive: true, force: true })
})

async function runWith(
  seams: CliSeams,
  extraEnv: Record<string, string>,
  ...argv: string[]
): Promise<{ code: number; out: string; err: string }> {
  const ctx = captureContext({ cwd: project, env: { ...env, ...extraEnv } })
  const code = await main(argv, ctx, { which: allToolsInstalled, ...seams })
  return { code, out: ctx.io.out, err: ctx.io.err }
}

/** No terminal, as under CI: the default for these tests. */
const noTerminal: CliSeams = { terminal: { canPrompt: () => false } }
const run = (...argv: string[]) => runWith(noTerminal, {}, ...argv)

/** The `gh` calls the run made. */
function ghCalls(): { argv: string[]; host: string; hooksPath: string | null }[] {
  if (!existsSync(ghLog)) return []
  return readFileSync(ghLog, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { argv: string[]; host: string; hooksPath: string | null })
}

const cloneOf = (dir: string) => join(dir, 'github.com', 'acme', 'api.git')

/**
 * The helper a clone gets: the fake gh by its absolute path. On Windows that is `gh.cmd` as
 * `PATHEXT` spells it, `gh.CMD` (`PATHEXT` is set in `beforeEach`), with `/`, single-quoted
 * when it holds a character the shell reads (a short name's `~`, say).
 */
const ghHelper = () => {
  if (process.platform !== 'win32') return `!${join(scratch, 'bin', 'gh')} auth git-credential`
  const path = join(scratch, 'bin', 'gh.CMD').replaceAll('\\', '/')
  return `!${/^[\w@%+=:,./-]+$/.test(path) ? path : `'${path}'`} auth git-credential`
}

/** A terminal that answers with `lines`, and records what was asked. */
function answering(...lines: string[]): { seams: CliSeams; asked: () => string } {
  const file = join(scratch, `answers-${Math.random().toString(36).slice(2)}`)
  writeFileSync(file, lines.map((l) => `${l}\n`).join(''))
  const fd = openSync(file, 'r')
  let asked = ''
  afterEach(() => closeSync(fd))
  return {
    seams: { terminal: { canPrompt: () => true, fd, write: (t) => (asked += t) } },
    asked: () => asked,
  }
}

/** The machine file of `env`. */
const machinePath = () => machineFile({ env }).path()

/** Write the machine file of `env`. */
function writeMachine(text: string): void {
  mkdirSync(dirname(machinePath()), { recursive: true, mode: 0o755 })
  writeFileSync(machinePath(), text)
}

const readMachine = () => (existsSync(machinePath()) ? readFileSync(machinePath(), 'utf8') : null)

const clonesMade = () => ghCalls().filter((c) => c.argv[1] === 'clone')

describe("a managed clone's credential helper", () => {
  test('never runs a gh planted in the worktree a push runs in, with . on PATH', async () => {
    const dir = join(scratch, 'clones')
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')
    expect(r.code).toBe(EXIT.ok)
    // A worktree of the clone holding an executable `gh`, as a PR could commit one.
    const tree = join(scratch, 'tree')
    git(cloneOf(dir), 'worktree', 'add', '-q', '--detach', tree, 'origin/topic')
    const planted = join(scratch, 'planted-ran')
    writeFileSync(join(tree, 'gh'), `#!/bin/sh\n: > '${planted}'\n`)
    chmodSync(join(tree, 'gh'), 0o755)
    // On Windows a `gh.cmd` or `gh.bat` there is found through `PATHEXT` too.
    for (const ext of ['.cmd', '.bat']) {
      writeFileSync(join(tree, `gh${ext}`), `@echo off\r\ntype nul > "${planted}"\r\n`)
    }
    // The credential git asks for when it pushes over https, from that worktree.
    const res = spawnRunner('git').run(['credential', 'fill'], {
      cwd: tree,
      env: { PATH: `.${delimiter}${process.env.PATH ?? ''}`, GIT_TERMINAL_PROMPT: '0' },
      input: 'protocol=https\nhost=github.com\n\n',
    })
    expect(res.stdout).toContain('password=fake')
    expect(existsSync(planted)).toBe(false)
    expect(ghCalls().map((c) => c.argv.slice(0, 3))).toContainEqual([
      'auth',
      'git-credential',
      'get',
    ])
  })
})

describe('the PATH of git in a run worktree', () => {
  test('a push over ssh never runs an ssh the PR commits, with . on PATH', async () => {
    // The PR commits an executable `ssh`, so the run worktree holds one.
    const ran = (name: string) => join(scratch, `${name}-ran`)
    const pr = join(scratch, 'pr')
    git(scratch, 'clone', '-q', '-b', 'topic', remote, pr)
    writeFileSync(join(pr, 'ssh'), `#!/bin/sh\n: > '${ran('planted')}'\nexit 1\n`)
    // On Windows a `ssh.cmd` or `ssh.bat` there is found through `PATHEXT` too.
    for (const ext of ['.cmd', '.bat']) {
      writeFileSync(
        join(pr, `ssh${ext}`),
        `@echo off\r\ntype nul > "${ran('planted')}"\r\nexit /b 1\r\n`,
      )
    }
    git(pr, 'add', '--chmod=+x', 'ssh', 'ssh.cmd', 'ssh.bat')
    git(pr, 'commit', '-q', '-m', 'ssh')
    git(pr, 'push', '-q', 'origin', 'topic')
    const head = git(pr, 'rev-parse', 'HEAD')
    const prs = join(scratch, 'gh', 'prs.json')
    writeFileSync(prs, readFileSync(prs, 'utf8').replace(topic, head))
    // An `ssh` on an absolute entry, after `.`: the one a push may run. It fails the push, so
    // nothing reaches the network.
    const bin = join(scratch, 'bin')
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\n: > '${ran('absolute')}'\nexit 1\n`)
    chmodSync(join(bin, 'ssh'), 0o755)
    vi.stubEnv('PATH', `.${delimiter}${process.env.PATH ?? ''}`)
    // Either would name the ssh to run, and so the person's own.
    vi.stubEnv('GIT_SSH_COMMAND', undefined)
    vi.stubEnv('GIT_SSH', undefined)
    // The clone pushes over ssh, as one gh makes with `git_protocol: ssh` does.
    vi.stubEnv('FAKE_GH_PUSH_URL', 'git@ssh.invalid:acme/api.git')

    const dir = join(scratch, 'clones')
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')
    expect(r.code, r.out + r.err).not.toBe(EXIT.ok)
    expect(existsSync(ran('planted'))).toBe(false)
    // Windows' git may find its own `ssh` first; elsewhere the push ran the absolute one.
    if (process.platform !== 'win32') expect(existsSync(ran('absolute'))).toBe(true)
  })
})

describe('update --apply with a target that has no checkout', () => {
  test('--mirror-dir clones it with gh, updates the PR from the clone and pushes to its origin', async () => {
    const dir = join(scratch, 'clones')
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    // One line says the target is served from the clone, naming the roots searched.
    expect(r.err).toContain(
      `github.com/acme/api: no checkout under ${join(scratch, 'dev')} (set the roots in `,
    )
    expect(r.err).toContain(`; using the clone ${cloneOf(dir)}`)
    expect(r.err).not.toContain('mirror enable')
    const out = JSON.parse(r.out)
    expect(out.repos[0]).toMatchObject({
      repo: 'acme/api',
      measurable: true,
      checkout: { path: cloneOf(dir), source: 'clone' },
    })
    expect(out.results).toMatchObject([{ repo: 'acme/api', number: 7, status: 'updated' }])
    // The push reached the repository gh cloned from.
    expect(git(remote, 'rev-parse', 'topic')).not.toBe(topic)

    // gh was asked for owner/name on its host, with no upstream remote, as a bare clone, and
    // the git it runs has no hooks.
    expect(clonesMade()).toEqual([
      {
        host: 'github.com',
        hooksPath: '/dev/null',
        argv: [
          'repo',
          'clone',
          'acme/api',
          expect.stringMatching(/[\\/]\.tmp-api\.git-\d+-[A-Za-z0-9]{6}[\\/]api\.git$/),
          '--no-upstream',
          '--',
          '--bare',
        ],
      },
    ])
    // The clone keeps the remote-tracking layout and no branches of its own.
    const c = cloneOf(dir)
    expect(git(c, 'for-each-ref', '--format=%(refname)', 'refs/heads/')).toBe('')
    expect(git(c, 'config', '--get', 'remote.origin.fetch')).toBe(
      '+refs/heads/*:refs/remotes/origin/*',
    )
    expect(git(c, 'config', '--get', 'core.longpaths')).toBe('true')
    // An empty helper first, as `gh auth setup-git` writes, so no other helper runs before gh's.
    const helpers = spawnRunner('git').run(
      ['config', '--local', '--get-all', 'credential.https://github.com.helper'],
      { cwd: c },
    )
    // gh by its absolute path, so a `gh` in the directory a push runs in is never the one run.
    expect(helpers.stdout).toBe(`\n${ghHelper()}\n`)
    expect(existsSync(join(c, CLONE_STAMP))).toBe(true)
    expect(existsSync(join(dir, '.pr-update-mirror'))).toBe(true)
    // The lock beside the clone is released, and no temporary directory is left.
    expect(readdirSync(dirname(c))).toEqual(['api.git'])
    // The run worktree is out of the clone's records, and out of the cache.
    expect(git(c, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1)
    // Nothing was asked and nothing written to the machine file: the flag is consent for one run.
    expect(readMachine()).toBeNull()
  })

  test('PR_UPDATE_MIRROR_DIR is consent; the next run uses the clone it made, and says so', async () => {
    const dir = join(scratch, 'from-env')
    const first = await runWith(
      noTerminal,
      { PR_UPDATE_MIRROR_DIR: dir },
      'update',
      '--repo',
      'acme/api',
      '--apply',
    )
    expect(first.code).toBe(EXIT.ok)
    expect(existsSync(cloneOf(dir))).toBe(true)
    const second = await runWith(
      noTerminal,
      { PR_UPDATE_MIRROR_DIR: dir },
      'update',
      '--repo',
      'acme/api',
      '--apply',
      '--json',
    )
    expect(second.code).toBe(EXIT.ok)
    expect(second.err).toContain(`; using the clone ${cloneOf(dir)}`)
    expect(clonesMade()).toHaveLength(1)
  })

  test('a relative PR_UPDATE_MIRROR_DIR is a usage error', async () => {
    const r = await runWith(
      noTerminal,
      { PR_UPDATE_MIRROR_DIR: 'clones' },
      'update',
      '--repo',
      'acme/api',
      '--apply',
    )
    expect(r.code).toBe(EXIT.usage)
    expect(r.err).toContain('PR_UPDATE_MIRROR_DIR must be an absolute path')
  })

  test('a relative --mirror-dir is a usage error', async () => {
    const r = await run('survey', '--repo', 'acme/api', '--mirror-dir', 'clones')
    expect(r.code).toBe(EXIT.usage)
    expect(r.err).toContain('--mirror-dir must be an absolute path')
  })

  test('with no terminal and nothing set, it exits 2 naming the flag, the variable and mirror enable, and writes nothing', async () => {
    const r = await run('update', '--repo', 'acme/api', '--apply')
    expect(r.code).toBe(EXIT.usage)
    expect(r.err).toContain('github.com/acme/api has no checkout on this machine')
    expect(r.err).toContain('--mirror-dir <dir>')
    expect(r.err).toContain('PR_UPDATE_MIRROR_DIR')
    expect(r.err).toContain('pr-update mirror enable')
    expect(clonesMade()).toEqual([])
    expect(existsSync(repos)).toBe(false)
    expect(readMachine()).toBeNull()
  })

  test('checkout: mirror in the machine file clones into repos/ in the cache directory', async () => {
    writeMachine('checkout: mirror\n')
    const r = await run('update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(JSON.parse(r.out).repos[0].checkout, r.err).toEqual({
      path: cloneOf(repos),
      source: 'clone',
    })
  })

  test('checkout: mirror with mirror_dir under ~/ clones there', async () => {
    writeMachine('checkout: mirror\nmirror_dir: ~/clones\n')
    const r = await run('update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(JSON.parse(r.out).repos[0].checkout.path, r.err).toBe(cloneOf(join(env.HOME!, 'clones')))
  })

  test('checkout: local skips it without asking; --mirror-dir beats it for one run', async () => {
    writeMachine('checkout: local\n')
    const { seams, asked } = answering('1')
    const skipped = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(skipped.code).toBe(EXIT.ok)
    expect(asked()).toBe('')
    expect(clonesMade()).toEqual([])
    expect(JSON.parse(skipped.out).skipped).toMatchObject([
      { repo: 'acme/api', number: 7, reason: expect.stringContaining('checkout: local') },
    ])
    expect(skipped.err).toContain('checkout: local')

    const dir = join(scratch, 'clones')
    const cloned = await run(
      'update',
      '--repo',
      'acme/api',
      '--apply',
      '--mirror-dir',
      dir,
      '--json',
    )
    expect(cloned.code).toBe(EXIT.ok)
    expect(JSON.parse(cloned.out).results).toMatchObject([{ number: 7, status: 'updated' }])
    expect(readMachine()).toBe('checkout: local\n')
  })

  test('a target on a host that is not GitHub is never asked about or cloned', async () => {
    const r = await run('update', '--repo', 'git.example.com/acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(r.err).toContain('there is no managed clone for git.example.com')
    expect(clonesMade()).toEqual([])
  })
})

describe('the first-run question', () => {
  test('names the repository, its size, the roots searched and the clone directory; Enter clones and writes checkout: mirror', async () => {
    const { seams, asked } = answering('')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    const q = asked()
    expect(q).toContain('github.com/acme/api  (about 2 MB)')
    expect(q).toContain(`no checkout under ${join(scratch, 'dev')}`)
    expect(q).toContain('repositories.yaml')
    expect(q).toContain(`Clone into ${repos}`)
    expect(q).toContain('Your working trees are never touched')
    expect(readMachine()).toBe('checkout: mirror\n')
    expect(r.err).toContain(`wrote checkout: mirror to ${machinePath()}`)
    expect(JSON.parse(r.out).results).toMatchObject([{ number: 7, status: 'updated' }])
    expect(existsSync(cloneOf(repos))).toBe(true)
    // gh was asked for the size on the target's host.
    expect(ghCalls().find((c) => c.argv[1] === 'view')).toMatchObject({
      host: 'github.com',
      argv: ['repo', 'view', 'acme/api', '--json', 'diskUsage'],
    })
  })

  test('a typed directory is resolved against the run directory; inside a git checkout it is refused with exit 2, and nothing is written', async () => {
    const { seams } = answering('2', 'my-clones')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply')
    expect(r.code).toBe(EXIT.usage)
    expect(r.err).toContain(
      `the clone directory ${join(project, 'my-clones')} is inside a git repository`,
    )
    expect(readMachine()).toBeNull()
    expect(existsSync(join(project, 'my-clones'))).toBe(false)
  })

  test('another directory, typed under ~/, is written as mirror_dir and cloned into', async () => {
    const { seams } = answering('2', '~/clones')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    const dir = join(env.HOME!, 'clones')
    expect(readMachine()).toBe(`checkout: mirror\nmirror_dir: ${dir}\n`)
    expect(JSON.parse(r.out).repos[0].checkout.path, r.err).toBe(cloneOf(dir))
  })

  test('no writes checkout: local, and the PR is skipped', async () => {
    const { seams } = answering('3')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(readMachine()).toBe('checkout: local\n')
    expect(clonesMade()).toEqual([])
    expect(JSON.parse(r.out).skipped[0].reason).toContain('checkout: local')
  })

  /**
   * A terminal answering with `lines` that, when the question is shown, has another run save
   * `elsewhere` to the machine file through the same locked write, as if it answered first, or
   * runs `elsewhere` when it is a function.
   */
  function racing(
    elsewhere: MirrorAnswer | (() => void),
    ...lines: string[]
  ): { seams: CliSeams; raced: () => boolean } {
    let raced = false
    const { seams } = answering(...lines)
    const terminal = seams.terminal!
    return {
      seams: {
        terminal: {
          ...terminal,
          write: (text) => {
            terminal.write?.(text)
            if (!raced && text.includes('Choose')) {
              raced = true
              if (typeof elsewhere === 'function') elsewhere()
              else writeMirrorAnswer(machineFile({ env }), elsewhere, { yield: true })
            }
          },
        },
      },
      raced: () => raced,
    }
  }

  test('another run saved local while this one was answered yes: nothing is cloned, and the note says how to change it', async () => {
    const { seams, raced } = racing({ checkout: 'local' }, '1')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(raced()).toBe(true)
    expect(readMachine()).toBe('checkout: local\n')
    expect(clonesMade()).toEqual([])
    const reason = JSON.parse(r.out).skipped[0].reason
    expect(reason).toContain(
      `another run saved checkout: local to ${machinePath()} while this run asked`,
    )
    expect(reason).toContain('pr-update mirror enable')
  })

  test('two runs answer differently: the second, answered no, clones nothing though the first said yes', async () => {
    const { seams, raced } = racing({ checkout: 'mirror' }, '3')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(raced()).toBe(true)
    expect(readMachine()).toBe('checkout: mirror\n')
    expect(clonesMade()).toEqual([])
    const reason = JSON.parse(r.out).skipped[0].reason
    expect(reason).toContain('another run saved checkout: mirror (clones in ')
    expect(reason).toContain('not the answer given here (checkout: local)')
    expect(reason).toContain('pr-update mirror disable')
  })

  test('two runs give different directories: the second clones into neither', async () => {
    const theirs = join(scratch, 'theirs')
    const { seams, raced } = racing({ checkout: 'mirror', mirror_dir: theirs }, '2', '~/mine')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(raced()).toBe(true)
    expect(readMachine()).toBe(`checkout: mirror\nmirror_dir: ${theirs}\n`)
    expect(clonesMade()).toEqual([])
    expect(JSON.parse(r.out).skipped[0].reason).toContain(
      `not the answer given here (checkout: mirror (clones in ${join(env.HOME!, 'mine')}))`,
    )
  })

  test('an editor saves only a clone directory while this run asks: accepting the offered one clones into neither', async () => {
    const theirs = join(scratch, 'theirs')
    const { seams, raced } = racing(() => writeMachine(`mirror_dir: ${theirs}\n`), '1')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(raced()).toBe(true)
    // The answer is written beside the editor's directory, which is not the one accepted.
    expect(readMachine()).toBe(`mirror_dir: ${theirs}\ncheckout: mirror\n`)
    expect(clonesMade()).toEqual([])
    expect(existsSync(theirs)).toBe(false)
    const reason = JSON.parse(r.out).skipped[0].reason as string
    expect(reason).toContain(`says checkout: mirror (clones in ${theirs})`)
    expect(reason).toContain(`not the answer given here (checkout: mirror (clones in ${repos}))`)
    expect(reason).toContain('pr-update mirror enable [--mirror-dir <dir>]')
  })

  test('another run saved the same answer: this run follows it and clones', async () => {
    const { seams, raced } = racing({ checkout: 'mirror' }, '1')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(raced()).toBe(true)
    expect(r.err).toContain('another run saved the same answer first')
    expect(clonesMade()).toHaveLength(1)
  })

  test('a shallow checkout of it is named in a note and in the question', async () => {
    const shallow = join(scratch, 'dev', 'api')
    git(scratch, 'clone', '-q', '--depth', '1', `file://${remote}`, shallow)
    git(shallow, 'remote', 'set-url', 'origin', 'https://github.com/acme/api.git')
    const { seams, asked } = answering('3')
    const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply')
    expect(r.code).toBe(EXIT.ok)
    expect(r.err).toContain(`github.com/acme/api: ${shallow} is shallow, so it is not used`)
    expect(asked()).toContain(`${shallow} is shallow, so it is not used`)
  })
})

describe('the clone steps', () => {
  test('step 1: a clone directory inside a git working tree exits 2 and writes nothing', async () => {
    const dir = join(project, 'clones')
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')
    expect(r.code).toBe(EXIT.usage)
    expect(r.err).toContain(`the clone directory ${dir} is inside a git repository`)
    expect(existsSync(dir)).toBe(false)
    expect(clonesMade()).toEqual([])
  })

  test('step 1: a clone directory holding files pr-update did not put there exits 2', async () => {
    const dir = join(scratch, 'busy-dir')
    mkdirSync(dir)
    writeFileSync(join(dir, 'notes.txt'), 'mine')
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')
    expect(r.code).toBe(EXIT.usage)
    expect(r.err).toContain(`the clone directory ${dir} holds files pr-update did not put there`)
    expect(readdirSync(dir)).toEqual(['notes.txt'])
  })

  test('step 1: a clone directory under a file exits 2; survey reads it as no clone yet', async () => {
    const file = join(scratch, 'notes.txt')
    writeFileSync(file, 'mine')
    const dir = join(file, 'clones')
    // survey makes no clone, so, as for any clone directory step 1 refuses, it reports none.
    const survey = await run('survey', '--repo', 'acme/api', '--mirror-dir', dir)
    expect(survey.code).toBe(EXIT.ok)
    expect(survey.err).toContain('`update --apply` will clone it')
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')
    expect(r.code).toBe(EXIT.usage)
    expect(r.err).toContain(`the clone directory ${dir} cannot be made: ${file} is not a directory`)
    expect(`${survey.err}${r.err}`).not.toContain('ENOTDIR')
    expect(clonesMade()).toEqual([])
  })

  test.runIf(canDenyAccess)(
    'step 1: a clone directory under a folder that cannot be searched exits 2; survey reads it as no clone yet',
    async () => {
      const locked = join(scratch, 'locked')
      mkdirSync(locked)
      const dir = join(locked, 'sub', 'clones')
      chmodSync(locked, 0o000)
      try {
        const survey = await run('survey', '--repo', 'acme/api', '--mirror-dir', dir)
        expect(survey.code, survey.err).toBe(EXIT.ok)
        const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')
        expect(r.code, r.err).toBe(EXIT.usage)
        expect(r.err).toContain(
          `the clone directory ${dir} cannot be checked: ${locked} cannot be searched`,
        )
        expect(`${survey.err}${r.err}`).not.toContain('EACCES')
      } finally {
        chmodSync(locked, 0o755)
      }
      expect(clonesMade()).toEqual([])
    },
  )

  test.runIf(canDenyAccess).each(['owner folder', 'clone directory'])(
    'a clone whose %s can be listed but not searched: update exits 2, survey reads it as not used',
    async (what) => {
      const dir = join(scratch, 'clones')
      const owner = dirname(cloneOf(dir))
      mkdirSync(owner, { recursive: true, mode: 0o755 })
      writeFileSync(join(dir, '.pr-update-mirror'), '')
      const shut = what === 'owner folder' ? owner : dir
      chmodSync(shut, 0o600)
      try {
        const survey = await run('survey', '--repo', 'acme/api', '--mirror-dir', dir)
        const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')
        const clone = cloneOf(dir)
        expect(survey.code, survey.err).toBe(EXIT.ok)
        expect(survey.err).toContain(
          what === 'owner folder'
            ? `${clone} cannot be read, so it is not used`
            : `${join(dir, 'github.com')} cannot be read, so ${clone} is not used`,
        )
        expect(r.code, r.err).toBe(EXIT.usage)
        expect(r.err).toContain(
          what === 'owner folder'
            ? `github.com/acme/api: ${clone} cannot be read, so it is not used`
            : `the clone directory ${dir} cannot be searched`,
        )
        expect(`${survey.err}${r.err}`).not.toContain('EACCES')
      } finally {
        chmodSync(shut, 0o755)
      }
      expect(clonesMade()).toEqual([])
    },
  )

  test.runIf(canDenyAccess)(
    'a clone under a host folder that cannot be searched skips only its target; the others run',
    async () => {
      // acme/api has a checkout beside the project, found by its origin; fetch and push go to
      // the local bare repository.
      const url = 'https://github.com/acme/api.git'
      const located = join(scratch, 'dev', 'api')
      git(scratch, 'clone', '-q', remote, located)
      git(located, 'remote', 'set-url', 'origin', url)
      const real = spawnRunner('git')
      const viaBare: CommandRunner = {
        run: (argv, opts) =>
          real.run(
            argv[0] === 'fetch' || argv[0] === 'push'
              ? ['-c', `url.file://${remote}.insteadOf=${url}`, ...argv]
              : argv,
            opts,
          ),
      }
      // acme/web has none, and its clone would go under a host folder that cannot be searched.
      const dir = join(scratch, 'clones')
      const host = join(dir, 'github.com')
      mkdirSync(host, { recursive: true, mode: 0o755 })
      writeFileSync(join(dir, '.pr-update-mirror'), '')
      chmodSync(host, 0o600)
      let r
      try {
        r = await runWith(
          { ...noTerminal, git: viaBare },
          {},
          'update',
          '--repo',
          'acme/web',
          '--repo',
          'acme/api',
          '--mirror-dir',
          dir,
          '--apply',
          '--json',
        )
      } finally {
        chmodSync(host, 0o755)
      }
      expect(r.code, r.err).toBe(EXIT.ok)
      expect(JSON.parse(r.out).results).toMatchObject([
        { repo: 'acme/api', number: 7, status: 'updated' },
      ])
      // Only a notice for acme/web, as for any other folder problem: no clone is made.
      expect(r.err).toContain(`github.com/acme/web: ${join(host, 'acme')} cannot be read`)
      expect(r.err).toContain(`cannot make ${join(host, 'acme')}`)
      expect(clonesMade()).toEqual([])
    },
  )

  test('step 2: a clone another run holds is skipped as mirror busy, after the wait', async () => {
    const dir = join(scratch, 'clones')
    mkdirSync(dirname(cloneOf(dir)), { recursive: true, mode: 0o755 })
    writeFileSync(join(dir, '.pr-update-mirror'), '')
    const token = claimCloneLock(cloneLockPath(cloneOf(dir)), 0)!
    try {
      const r = await runWith(
        { ...noTerminal, mirrorWaitMs: 0 },
        {},
        'update',
        '--repo',
        'acme/api',
        '--mirror-dir',
        dir,
        '--apply',
        '--json',
      )
      expect(r.code).toBe(EXIT.ok)
      expect(JSON.parse(r.out).skipped).toMatchObject([
        { repo: 'acme/api', number: 7, reason: expect.stringMatching(/^mirror busy: /) },
      ])
      expect(clonesMade()).toEqual([])
    } finally {
      releaseLock(cloneLockPath(cloneOf(dir)), token)
    }
  })

  test('step 3: a gh clone that fails removes the temporary directory and skips the target with the error', async () => {
    vi.stubEnv('FAKE_GH_FAIL_CLONE', 'HTTP 401: Bad credentials')
    const dir = join(scratch, 'clones')
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(JSON.parse(r.out).skipped[0].reason).toBe(
      'the clone failed at gh repo clone: HTTP 401: Bad credentials',
    )
    expect(readdirSync(dirname(cloneOf(dir)))).toEqual([])
  })

  test('step 7: a rename that fails removes the temporary directory and leaves what is in the way', async () => {
    const dir = join(scratch, 'clones')
    vi.stubEnv('FAKE_GH_SQUAT', cloneOf(dir))
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(JSON.parse(r.out).skipped[0].reason).toMatch(
      /^the clone failed at put the clone in place: /,
    )
    expect(readdirSync(dirname(cloneOf(dir)))).toEqual(['api.git'])
    expect(readdirSync(cloneOf(dir))).toEqual(['squatter'])
  })

  test('a folder in the clone path that pr-update did not make is not used', async () => {
    const dir = join(scratch, 'clones')
    mkdirSync(cloneOf(dir), { recursive: true, mode: 0o755 })
    writeFileSync(join(dir, '.pr-update-mirror'), '')
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply', '--json')
    expect(JSON.parse(r.out).skipped[0].reason).toContain(
      'is in the way: pr-update did not make it',
    )
    expect(clonesMade()).toEqual([])
  })
})

describe('the trust gate for a clone', () => {
  /** A run that starts a command in each target's worktree, so a target needs trust. */
  const gated = () =>
    writeFileSync(
      join(project, 'pr-update.local.yaml'),
      "pr_update:\n  verify: test\n  test_command: 'true'\n",
    )
  const KEY = 'github.com/acme/api'
  const trusted = () => prUpdateTrustStore(env).isTrusted({ repo: KEY })

  test('is keyed by host/owner/name: untrusted is skipped before any clone, `pr-update trust github.com/acme/api` lets it run', async () => {
    gated()
    const dir = join(scratch, 'clones')
    const refused = await run(
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--json',
    )
    expect(refused.code).toBe(EXIT.ok)
    const [skip] = JSON.parse(refused.out).skipped
    expect(skip.reason).toMatch(/^untrusted: /)
    expect(skip.reason).toContain('run `pr-update trust github.com/acme/api`')
    // Asked before the clone: nothing was downloaded.
    expect(clonesMade()).toEqual([])
    expect(existsSync(cloneOf(dir))).toBe(false)
    expect(await run('trust', KEY)).toMatchObject({ code: EXIT.ok })
    const allowed = await run(
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--json',
    )
    expect(JSON.parse(allowed.out).results).toMatchObject([{ number: 7, status: 'updated' }])
  })

  test('with no terminal, skips it before the question about cloning, which would have ended the run', async () => {
    gated()
    // Nothing says whether to clone: an allowed target would exit 2 here.
    const r = await run('update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(JSON.parse(r.out).skipped[0].reason).toMatch(/^untrusted: /)
    expect(clonesMade()).toEqual([])
    expect(readMachine()).toBeNull()
    expect(existsSync(repos)).toBe(false)
  })

  test('in a terminal, asks before the clone; yes saves the grant, then clones and updates', async () => {
    gated()
    const dir = join(scratch, 'clones')
    const t = answering('2')
    const r = await runWith(
      t.seams,
      {},
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--json',
    )
    expect(r.code).toBe(EXIT.ok)
    expect(t.asked()).toContain(`${KEY} is not trusted to run verify: test`)
    expect(t.asked()).toContain('before it is cloned')
    expect(await trusted()).toBe(true)
    expect(clonesMade()).toHaveLength(1)
    expect(JSON.parse(r.out).results).toMatchObject([{ number: 7, status: 'updated' }])
  })

  test('in a terminal, no skips it, downloads nothing and saves nothing', async () => {
    gated()
    const dir = join(scratch, 'clones')
    const t = answering('1')
    const r = await runWith(
      t.seams,
      {},
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--json',
    )
    expect(r.code).toBe(EXIT.ok)
    expect(t.asked()).toContain('is not trusted')
    expect(JSON.parse(r.out).skipped[0].reason).toMatch(/^untrusted: /)
    expect(clonesMade()).toEqual([])
    expect(existsSync(cloneOf(dir))).toBe(false)
    expect(await trusted()).toBe(false)
  })

  test('asks about trust before the question about cloning', async () => {
    gated()
    const t = answering('2', '')
    const r = await runWith(t.seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    const asked = t.asked()
    expect(asked.indexOf('is not trusted')).toBeGreaterThanOrEqual(0)
    expect(asked.indexOf('no checkout on this machine')).toBeGreaterThan(
      asked.indexOf('is not trusted'),
    )
    expect(clonesMade()).toHaveLength(1)
  })

  test('no to trust asks nothing about cloning, and writes no machine file', async () => {
    gated()
    const t = answering('1')
    const r = await runWith(t.seams, {}, 'update', '--repo', 'acme/api', '--apply')
    expect(r.code).toBe(EXIT.ok)
    expect(t.asked()).toContain('is not trusted')
    expect(t.asked()).not.toContain('no checkout on this machine')
    expect(readMachine()).toBeNull()
    expect(clonesMade()).toEqual([])
  })

  test('under checkout: local, a target with no checkout is not asked about: it is skipped as never cloned', async () => {
    gated()
    writeMachine('checkout: local\n')
    const t = answering('2')
    const r = await runWith(t.seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(t.asked()).toBe('')
    expect(JSON.parse(r.out).skipped[0].reason).toBe(
      `no checkout on this machine, and checkout: local in ${machinePath()} makes no clone`,
    )
    expect(clonesMade()).toEqual([])
    expect(await trusted()).toBe(false)
  })

  test('--trust answers for the run: nothing is asked or saved, and it is served', async () => {
    gated()
    const dir = join(scratch, 'clones')
    const t = answering()
    const r = await runWith(
      t.seams,
      {},
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--trust',
      '--json',
    )
    expect(r.code).toBe(EXIT.ok)
    expect(t.asked()).toBe('')
    expect(JSON.parse(r.out).results).toMatchObject([{ number: 7, status: 'updated' }])
    expect(await trusted()).toBe(false)
  })

  test('--no-trust answers no ahead: nothing is asked, and it is skipped before any clone', async () => {
    gated()
    const dir = join(scratch, 'clones')
    const t = answering('2')
    const r = await runWith(
      t.seams,
      {},
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--no-trust',
      '--json',
    )
    expect(r.code).toBe(EXIT.ok)
    expect(t.asked()).toBe('')
    expect(JSON.parse(r.out).skipped[0].reason).toMatch(/^untrusted: /)
    expect(clonesMade()).toEqual([])
    expect(await trusted()).toBe(false)
  })

  test('a rehearsal asks nothing, reports the target untrusted, and does not fetch its clone', async () => {
    const dir = join(scratch, 'clones')
    // The clone exists, made by a run that needed no trust.
    expect((await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')).code).toBe(
      EXIT.ok,
    )
    const before = git(cloneOf(dir), 'rev-parse', 'refs/remotes/origin/main')
    // main moves on the remote; only a fetch would show it.
    const work = join(scratch, 'work')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'main again')
    git(work, 'push', '-q', remote, 'main')
    gated()
    const t = answering('2')
    const r = await runWith(
      t.seams,
      {},
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--json',
    )
    expect(r.code).toBe(EXIT.ok)
    expect(t.asked()).toBe('')
    expect(JSON.parse(r.out).skipped[0].reason).toMatch(/^untrusted: /)
    expect(git(cloneOf(dir), 'rev-parse', 'refs/remotes/origin/main')).toBe(before)
    expect(await trusted()).toBe(false)
  })
})

describe('survey and a rehearsal', () => {
  test('with no clone, report the target not measured, name mirror enable, and clone nothing', async () => {
    for (const argv of [['survey'], ['update']]) {
      const r = await run(...argv, '--repo', 'acme/api', '--json')
      expect(r.code).toBe(EXIT.ok)
      expect(JSON.parse(r.out).repos[0]).toMatchObject({ measurable: false, checkout: null })
      expect(r.err).toContain('run `pr-update mirror enable` so `update --apply` can clone it')
    }
    expect(clonesMade()).toEqual([])
    expect(existsSync(repos)).toBe(false)
  })

  test('with no clone, the note follows what the machine file says (final gate)', async () => {
    writeMachine('checkout: mirror\n')
    const allowed = await run('survey', '--repo', 'acme/api', '--json')
    expect(allowed.code).toBe(EXIT.ok)
    expect(allowed.err).toContain('; `update --apply` will clone it')
    expect(allowed.err).not.toContain('mirror enable')

    writeMachine('checkout: local\n')
    const refused = await run('survey', '--repo', 'acme/api', '--json')
    expect(refused.err).toContain(
      `; checkout: local in ${machinePath()} makes no clone (\`pr-update mirror enable\` changes it)`,
    )
    expect(clonesMade()).toEqual([])
  })

  test('use a clone that exists: fetch it under its lock, pruned, stamp it, and measure it there', async () => {
    writeMachine('checkout: mirror\n')
    expect((await run('update', '--repo', 'acme/api', '--apply')).code).toBe(EXIT.ok)
    const clone = cloneOf(repos)
    writeFileSync(join(clone, CLONE_STAMP), 'old\n')
    // The PR's head is where the update pushed it.
    const prs = join(scratch, 'gh', 'prs.json')
    writeFileSync(prs, readFileSync(prs, 'utf8').replace(topic, git(remote, 'rev-parse', 'topic')))
    // main moves on the remote; only a fetch shows it.
    const work = join(scratch, 'work')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'main again')
    git(work, 'push', '-q', remote, 'main')
    // A branch deleted on the remote: the clone's fetch prunes it.
    git(remote, 'branch', '-q', 'gone', 'main')
    git(clone, 'fetch', '-q', 'origin')
    expect(git(clone, 'branch', '-r', '--list', 'origin/gone')).not.toBe('')
    git(remote, 'branch', '-q', '-D', 'gone')
    for (const argv of [['survey'], ['update']]) {
      const r = await run(...argv, '--repo', 'acme/api', '--json')
      expect(r.code).toBe(EXIT.ok)
      expect(r.err).toContain(`; using the clone ${clone}`)
      expect(JSON.parse(r.out).repos[0]).toMatchObject({
        measurable: true,
        fetched: true,
        checkout: { path: clone, source: 'clone' },
      })
      expect(readFileSync(join(clone, CLONE_STAMP), 'utf8')).not.toBe('old\n')
      writeFileSync(join(clone, CLONE_STAMP), 'old\n')
    }
    expect(git(clone, 'rev-parse', 'origin/main')).toBe(git(work, 'rev-parse', 'main'))
    expect(git(clone, 'branch', '-r', '--list', 'origin/gone')).toBe('')
    expect(existsSync(cloneLockPath(clone))).toBe(false)
  })

  test('read a clone another run holds as it is, with a note, and without waiting', async () => {
    writeMachine('checkout: mirror\n')
    expect((await run('update', '--repo', 'acme/api', '--apply')).code).toBe(EXIT.ok)
    const clone = cloneOf(repos)
    writeFileSync(join(clone, CLONE_STAMP), 'old\n')
    const token = claimCloneLock(cloneLockPath(clone), 0)!
    try {
      const r = await run('survey', '--repo', 'acme/api', '--json')
      expect(r.code).toBe(EXIT.ok)
      expect(r.err).toContain(`${clone}: another pr-update run holds ${cloneLockPath(clone)}`)
      expect(JSON.parse(r.out).repos[0]).toMatchObject({ measurable: true, fetched: false })
      expect(readFileSync(join(clone, CLONE_STAMP), 'utf8')).toBe('old\n')
    } finally {
      releaseLock(cloneLockPath(clone), token)
    }
  })

  test('checkout: local leaves a clone that exists unused', async () => {
    const dir = join(scratch, 'clones')
    expect((await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')).code).toBe(
      EXIT.ok,
    )
    writeMachine(`checkout: local\nmirror_dir: ${dir}\n`)
    const r = await run('survey', '--repo', 'acme/api', '--json')
    expect(JSON.parse(r.out).repos[0]).toMatchObject({ measurable: false, checkout: null })
  })
})

describe('pr-update mirror', () => {
  test('enable writes checkout: mirror and keeps the rest of the file', async () => {
    writeMachine('# mine\nmirror_max_age_days: 10\n')
    const r = await run('mirror', 'enable', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(JSON.parse(r.out)).toMatchObject({
      file: machinePath(),
      checkout: 'mirror',
      mirrorDir: null,
    })
    expect(readMachine()).toBe('# mine\nmirror_max_age_days: 10\ncheckout: mirror\n')
  })

  test('enable --mirror-dir writes mirror_dir too, after checking it; disable writes checkout: local', async () => {
    const dir = join(scratch, 'clones')
    expect((await run('mirror', 'enable', '--mirror-dir', dir)).code).toBe(EXIT.ok)
    expect(readMachine()).toBe(`checkout: mirror\nmirror_dir: ${dir}\n`)
    expect(existsSync(dir)).toBe(false)
    expect((await run('mirror', 'disable')).code).toBe(EXIT.ok)
    expect(readMachine()).toBe(`checkout: local\nmirror_dir: ${dir}\n`)
  })

  test('enable refuses a relative directory, or one inside a checkout, with exit 2', async () => {
    const relative = await run('mirror', 'enable', '--mirror-dir', 'clones')
    expect(relative.code).toBe(EXIT.usage)
    const inside = await run('mirror', 'enable', '--mirror-dir', join(project, 'clones'))
    expect(inside.code).toBe(EXIT.usage)
    expect(inside.err).toContain('is inside a git repository')
    expect(readMachine()).toBeNull()
  })
})

describe('a run served from clones', () => {
  /** A second repository on the fake github.com, acme/<name>, with no PRs. */
  function idleRepo(name: string): void {
    git(
      scratch,
      'clone',
      '-q',
      '--bare',
      remote,
      join(scratch, 'gh', 'github.com', 'acme', `${name}.git`),
    )
  }

  test('a clone with nothing to do is let go before the next target’s work starts', async () => {
    idleRepo('web')
    const dir = join(scratch, 'clones')
    const webLock = cloneLockPath(join(dir, 'github.com', 'acme', 'web.git'))
    const apiLock = cloneLockPath(cloneOf(dir))
    const seen = join(scratch, 'seen')
    // The verify step of acme/api's PR records whether either lock is held while it runs.
    // The paths are quoted for sh, which would read a Windows path's backslashes as escapes.
    const probe =
      `node -e "const fs = require('fs'); fs.writeFileSync(process.argv[1], ` +
      `[process.argv[2], process.argv[3]].map((l) => fs.existsSync(l) ? 'held' : 'free').join(' '))" ` +
      `'${seen}' '${webLock}' '${apiLock}'`
    writeFileSync(
      join(project, 'pr-update.local.yaml'),
      `pr_update:\n  verify: test\n  test_command: ${JSON.stringify(probe)}\n`,
    )
    const r = await run(
      'update',
      '--repo',
      'acme/web',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--trust',
      '--json',
    )
    expect(r.code).toBe(EXIT.ok)
    expect(JSON.parse(r.out).results).toMatchObject([
      { repo: 'acme/api', number: 7, status: 'updated' },
    ])
    // web, idle, was let go before api's work; api was let go once its worktree was added.
    expect(readFileSync(seen, 'utf8')).toBe('free free')
    expect(existsSync(webLock)).toBe(false)
  })

  // `servedTargets` resolves a clone's path through symlinks; the lock must be held under that
  // spelling too, or the run lets go of it before it adds its worktree, or not until it ends.
  test('a clone directory behind a symlink keeps the clone’s lock until the worktree is added, then lets go', async () => {
    const real = join(scratch, 'clones-real')
    mkdirSync(real)
    const dir = join(scratch, 'clones-link')
    // A junction on Windows, which needs no privilege; the type is ignored elsewhere.
    symlinkSync(real, dir, 'junction')
    const lock = cloneLockPath(cloneOf(dir))
    const git = spawnRunner('git')
    const lockedAt: boolean[] = []
    const watching: CommandRunner = {
      run: (argv, opts) => {
        const at = argv.indexOf('worktree')
        if (at >= 0 && argv[at + 1] === 'add') lockedAt.push(existsSync(lock))
        return git.run(argv, opts)
      },
    }
    // The verify step, after the worktree is added, records whether the lock is still held.
    const seen = join(scratch, 'seen')
    const probe =
      `node -e "require('fs').writeFileSync(process.argv[1], ` +
      `require('fs').existsSync(process.argv[2]) ? 'held' : 'free')" '${seen}' '${lock}'`
    writeFileSync(
      join(project, 'pr-update.local.yaml'),
      `pr_update:\n  verify: test\n  test_command: ${JSON.stringify(probe)}\n`,
    )
    const r = await runWith(
      { ...noTerminal, git: watching },
      {},
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--trust',
      '--json',
    )
    expect(r.code, r.err).toBe(EXIT.ok)
    expect(JSON.parse(r.out).results).toMatchObject([{ repo: 'acme/api', status: 'updated' }])
    expect(lockedAt).toEqual([true])
    expect(readFileSync(seen, 'utf8')).toBe('free')
    expect(existsSync(lock)).toBe(false)
  })

  test('a clone whose only PR has a current kept worktree is let go before the next target’s work starts', async () => {
    const dir = join(scratch, 'clones')
    const apiLock = cloneLockPath(cloneOf(dir))
    const config = join(project, 'pr-update.local.yaml')
    writeFileSync(config, "pr_update:\n  verify: test\n  test_command: 'false'\n")
    const failed = await run(
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--trust',
      '--keep-failed',
      '--json',
    )
    expect(JSON.parse(failed.out).results).toMatchObject([
      { repo: 'acme/api', number: 7, status: 'failed', keptWorktree: expect.any(String) },
    ])
    // acme/web gets a PR of its own, whose verify step records whether acme/api's lock is held.
    idleRepo('web')
    const prs = join(scratch, 'gh', 'prs.json')
    const rows = JSON.parse(readFileSync(prs, 'utf8')) as Record<string, { url: string }[]>
    rows['acme/web'] = rows['acme/api']!.map((row) => ({
      ...row,
      url: 'https://github.com/acme/web/pull/7',
    }))
    writeFileSync(prs, JSON.stringify(rows))
    const seen = join(scratch, 'seen')
    const probe =
      `node -e "require('fs').writeFileSync(process.argv[1], ` +
      `require('fs').existsSync(process.argv[2]) ? 'held' : 'free')" '${seen}' '${apiLock}'`
    // No failed-attempt skip, so acme/api's PR reaches the kept-worktree check.
    writeFileSync(
      config,
      `pr_update:\n  max_failed_attempts: 0\n  verify: test\n  test_command: ${JSON.stringify(probe)}\n`,
    )
    const r = await run(
      'update',
      '--repo',
      'acme/api',
      '--repo',
      'acme/web',
      '--mirror-dir',
      dir,
      '--apply',
      '--trust',
      '--json',
    )
    expect(r.code, r.err).toBe(EXIT.ok)
    const out = JSON.parse(r.out)
    expect(out.results).toMatchObject([{ repo: 'acme/web', number: 7, status: 'updated' }])
    expect(out.skipped).toMatchObject([
      { repo: 'acme/api', number: 7, reason: expect.stringContaining('failed worktree kept at') },
    ])
    expect(readFileSync(seen, 'utf8')).toBe('free')
    expect(existsSync(apiLock)).toBe(false)
  })

  test.each([
    ['checkout: maybe\n', 'checkout: '],
    ['mirror_dir: clones\n', 'mirror_dir: '],
    ['checkout: [mirror\n', ''],
  ])('a machine file holding %j is reported with its path, and ignored', async (text, key) => {
    writeMachine(text)
    const r = await run('survey', '--repo', 'acme/api', '--json')
    expect(r.code).toBe(EXIT.ok)
    const note = r.err.split('\n').find((l) => l.includes(machinePath()))
    expect(note).toBeDefined()
    expect(note).toContain(`${machinePath()}: ${key}`)
    expect(note).toMatch(/; it is ignored$/)
  })

  test.each([
    ['not valid YAML', 'checkout: [mirror\n', 'not valid YAML'],
    ['a list, not a map', '- checkout\n- mirror\n', 'its top level is not a map of keys'],
  ])(
    'a machine file that is %s exits 14 before the question, and in mirror enable, and is left as it is',
    async (_what, text, why) => {
      writeMachine(text)
      const { seams, asked } = answering('')
      const r = await runWith(seams, {}, 'update', '--repo', 'acme/api', '--apply', '--json')
      expect(r.code).toBe(CONFIG_INVALID_EXIT)
      expect(r.err).toContain(machinePath())
      expect(r.err).toContain(why)
      expect(asked()).toBe('')
      expect(clonesMade()).toEqual([])
      for (const argv of [
        ['mirror', 'enable'],
        ['mirror', 'disable'],
      ]) {
        const m = await run(...argv)
        expect(m.code).toBe(CONFIG_INVALID_EXIT)
        expect(m.err).toContain(machinePath())
        expect(m.err).toContain(why)
      }
      expect(readMachine()).toBe(text)
    },
  )

  describe('a port is part of the host a clone serves', () => {
    /** The project root on an Enterprise host on port 8443, and `gh repo clone`'s source for it. */
    function enterpriseOn8443(): string {
      git(project, 'remote', 'set-url', 'origin', 'https://ghe.example:8443/o/r.git')
      writeFileSync(join(project, 'pr-update.yaml'), 'code_host:\n  override: github\n')
      for (const port of ['8443', '9443']) {
        const source = join(scratch, 'gh', `ghe.example_${port}`, 'acme', 'api.git')
        mkdirSync(dirname(source), { recursive: true, mode: 0o755 })
        git(scratch, 'clone', '-q', '--bare', remote, source)
      }
      return join(scratch, 'clones')
    }

    test('a bare owner/name on such a root is cloned from that port', async () => {
      const dir = enterpriseOn8443()
      const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')
      expect(r.code, r.err).toBe(EXIT.ok)
      expect(clonesMade()).toMatchObject([{ host: 'ghe.example:8443' }])
    })

    test('the clone of one port does not serve another, in a survey or an update', async () => {
      const dir = enterpriseOn8443()
      const clone = join(dir, 'ghe.example', 'acme', 'api.git')
      const made = await run(
        'update',
        '--repo',
        'ghe.example:8443/acme/api',
        '--mirror-dir',
        dir,
        '--apply',
      )
      expect(made.code, made.err).toBe(EXIT.ok)
      const why = `the clone ${clone} is of ghe.example:8443, not ghe.example:9443`

      const survey = await run(
        'survey',
        '--repo',
        'ghe.example:9443/acme/api',
        '--mirror-dir',
        dir,
        '--json',
      )
      expect(survey.err).toContain(why)
      expect(JSON.parse(survey.out).repos[0].checkout).toBeNull()

      const update = await run(
        'update',
        '--repo',
        'ghe.example:9443/acme/api',
        '--mirror-dir',
        dir,
        '--apply',
        '--json',
      )
      expect(update.err).toContain(why)
      expect(JSON.parse(update.out).results).toEqual([])
      expect(clonesMade()).toHaveLength(1)
    })
  })

  test('an Enterprise host on a port: GH_HOST keeps the port, and so does the credential key', async () => {
    git(project, 'remote', 'set-url', 'origin', 'https://ghe.example:8443/o/r.git')
    writeFileSync(join(project, 'pr-update.yaml'), 'code_host:\n  override: github\n')
    const enterprise = join(scratch, 'gh', 'ghe.example_8443', 'acme', 'api.git')
    mkdirSync(dirname(enterprise), { recursive: true, mode: 0o755 })
    git(scratch, 'clone', '-q', '--bare', remote, enterprise)
    const dir = join(scratch, 'clones')
    const r = await run(
      'update',
      '--repo',
      'ghe.example:8443/acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--json',
    )
    expect(r.code).toBe(EXIT.ok)
    // The path has the host without its port.
    const clone = join(dir, 'ghe.example', 'acme', 'api.git')
    expect(JSON.parse(r.out).repos[0].checkout, r.err).toMatchObject({
      path: clone,
      source: 'clone',
    })
    expect(clonesMade()).toMatchObject([{ host: 'ghe.example:8443' }])
    expect(JSON.parse(r.out).results).toMatchObject([{ number: 7, status: 'updated' }])
    expect(git(clone, 'config', '--get-all', 'credential.https://ghe.example:8443.helper')).toBe(
      ghHelper(),
    )
  })

  test('a symbolic link at the clone path is not used, and nothing is cloned', async () => {
    const dir = join(scratch, 'clones')
    const real = join(scratch, 'planted.git')
    mkdirSync(real, { recursive: true, mode: 0o755 })
    writeFileSync(join(real, CLONE_MARKER), '{}\n')
    mkdirSync(dirname(cloneOf(dir)), { recursive: true, mode: 0o755 })
    writeFileSync(join(dir, '.pr-update-mirror'), '')
    symlinkSync(real, cloneOf(dir), 'dir')
    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply', '--json')
    expect(r.code).toBe(EXIT.ok)
    expect(JSON.parse(r.out).skipped[0].reason).toBe(
      `${cloneOf(dir)} is a symbolic link, so it is not used`,
    )
    expect(clonesMade()).toEqual([])
    // survey says so too, and does not read it.
    const s = await run('survey', '--repo', 'acme/api', '--mirror-dir', dir, '--json')
    expect(s.err).toContain(
      `github.com/acme/api: ${cloneOf(dir)} is a symbolic link, so it is not used`,
    )
    expect(JSON.parse(s.out).repos[0].checkout ?? null).toBeNull()
  })

  test('a rehearsal skips a clone another run holds as mirror busy, without waiting', async () => {
    writeMachine('checkout: mirror\n')
    expect((await run('update', '--repo', 'acme/api', '--apply')).code).toBe(EXIT.ok)
    const clone = cloneOf(repos)
    const token = claimCloneLock(cloneLockPath(clone), 0)!
    try {
      const started = Date.now()
      // The default wait (`MIRROR_LOCK_WAIT_MS`, src/mirror.ts) would outlast this test's timeout.
      const r = await runWith(
        { terminal: { canPrompt: () => false } },
        {},
        'update',
        '--repo',
        'acme/api',
        '--json',
      )
      expect(Date.now() - started).toBeLessThan(30_000)
      expect(r.code).toBe(EXIT.ok)
      expect(r.err).toContain(
        `github.com/acme/api: mirror busy: another pr-update run holds ${cloneLockPath(clone)}`,
      )
      expect(JSON.parse(r.out).skipped).toMatchObject([
        {
          repo: 'acme/api',
          number: 7,
          reason: `mirror busy: another pr-update run holds ${cloneLockPath(clone)}`,
        },
      ])
      expect(git(clone, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1)
    } finally {
      releaseLock(cloneLockPath(clone), token)
    }
  })
})

describe('pruning at the end of update --apply', () => {
  /** A managed clone of acme/old in `dir`, last used `daysAgo` days ago. */
  function oldClone(dir: string, daysAgo: number): string {
    markMirrorDir(dir)
    const path = join(dir, 'github.com', 'acme', 'old.git')
    mkdirSync(dirname(path), { recursive: true })
    git(scratch, 'clone', '-q', '--bare', remote, path)
    writeFileSync(join(path, CLONE_MARKER), '{"tool":"pr-update","repo":"github.com/acme/old"}\n')
    writeFileSync(
      join(path, CLONE_STAMP),
      `${new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString()}\n`,
    )
    return path
  }

  test('a run served from a clone removes clones past mirror_max_age_days, and says what it freed', async () => {
    const dir = join(scratch, 'clones')
    const old = oldClone(dir, 40)
    const fresh = join(dir, 'github.com', 'acme', 'fresh.git')
    cpSync(old, fresh, { recursive: true })
    writeFileSync(join(fresh, CLONE_STAMP), `${new Date().toISOString()}\n`)

    const file = join(scratch, 'out.json')
    const args = ['--repo', 'acme/api', '--mirror-dir', dir, '--apply', '--json', '--report', file]
    const r = await run('update', ...args)

    expect(r.code).toBe(EXIT.ok)
    expect(r.err).toMatch(new RegExp(`pruned the clone ${literal(old)} \\(`))
    expect(r.err).toMatch(/pruning freed /)
    // And in what a program reads (known problem 4).
    for (const json of [r.out, readFileSync(file, 'utf8')]) {
      const { pruned } = JSON.parse(json)
      expect(pruned.removed).toEqual([expect.objectContaining({ kind: 'clone', path: old })])
      expect(pruned.freedBytes).toBeGreaterThan(0)
      expect(pruned.failed).toEqual([])
    }
    expect(existsSync(old)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
    // The clone the run just used is not old.
    expect(existsSync(cloneOf(dir))).toBe(true)
  })

  test('a run that never touches the cache, and a rehearsal, remove nothing', async () => {
    writeMachine('checkout: mirror\n')
    const old = oldClone(repos, 400)
    const older = join(dirname(old), 'older.git')
    cpSync(old, older, { recursive: true })

    const root = await run('update', '--apply')
    expect(root.code).toBe(EXIT.ok)
    expect(root.err).not.toContain('pruned')
    expect(existsSync(old)).toBe(true)

    // A rehearsal served from one old clone leaves the other.
    const rehearsal = await run('update', '--repo', 'acme/old', '--json')
    expect(JSON.parse(rehearsal.out).repos[0].checkout, rehearsal.err).toEqual({
      path: old,
      source: 'clone',
    })
    expect(rehearsal.err).not.toContain('pruned')
    expect(JSON.parse(rehearsal.out)).not.toHaveProperty('pruned')
    expect(existsSync(older)).toBe(true)
  })

  test('a run that updated a located checkout under the cache prunes too', async () => {
    const old = oldClone(repos, 400)
    // A checkout of acme/api beside the project, found by its origin; fetch and push go to the
    // local bare repository.
    const url = 'https://github.com/acme/api.git'
    const located = join(scratch, 'dev', 'api')
    git(scratch, 'clone', '-q', remote, located)
    git(located, 'remote', 'set-url', 'origin', url)
    const real = spawnRunner('git')
    const viaBare: CommandRunner = {
      run: (argv, opts) =>
        real.run(
          argv[0] === 'fetch' || argv[0] === 'push'
            ? ['-c', `url.file://${remote}.insteadOf=${url}`, ...argv]
            : argv,
          opts,
        ),
    }

    const r = await runWith(
      { ...noTerminal, git: viaBare },
      {},
      'update',
      '--repo',
      'acme/api',
      '--apply',
      '--json',
    )

    expect(r.code).toBe(EXIT.ok)
    expect(JSON.parse(r.out).repos[0].checkout, r.err).toEqual({ path: located, source: 'located' })
    expect(r.err).toMatch(new RegExp(`pruned the clone ${literal(old)} \\(`))
    expect(existsSync(old)).toBe(false)
  })

  test('never waits for a clone another run holds: it is left, and the run ends at once', async () => {
    const dir = join(scratch, 'clones')
    const old = oldClone(dir, 40)
    const token = claimCloneLock(cloneLockPath(old), 0)!
    try {
      const started = Date.now()
      // The default wait (`MIRROR_LOCK_WAIT_MS`, src/mirror.ts) would outlast this test's timeout.
      const r = await runWith(
        { terminal: { canPrompt: () => false } },
        {},
        'update',
        '--repo',
        'acme/api',
        '--mirror-dir',
        dir,
        '--apply',
      )
      expect(Date.now() - started).toBeLessThan(30_000)
      expect(r.code).toBe(EXIT.ok)
      expect(existsSync(old)).toBe(true)
    } finally {
      releaseLock(cloneLockPath(old), token)
    }
  })
})

describe('--discard-kept in a clone', () => {
  test('--discard-kept removes a clone’s kept worktree only under the clone’s lock', async () => {
    const dir = join(scratch, 'clones')
    const clone = cloneOf(dir)
    writeFileSync(
      join(project, 'pr-update.local.yaml'),
      "pr_update:\n  verify: test\n  test_command: 'false'\n",
    )
    const failed = await run(
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--trust',
      '--keep-failed',
      '--json',
    )
    expect(failed.code).not.toBe(EXIT.usage)
    const trees = () => worktreePaths(git(clone, 'worktree', 'list', '--porcelain'))
    const [kept, ...more] = trees().filter((p) => p !== clone)
    expect(more).toEqual([])
    expect(kept).toBeDefined()
    // acme/api has nothing to update now, so the run lets go of its clone before it discards.
    writeFileSync(join(scratch, 'gh', 'prs.json'), '{}')

    // Another run takes the lock between this run's survey and its discard.
    const lock = cloneLockPath(clone)
    let claims = 0
    const busy: CliSeams = {
      ...noTerminal,
      mirrorClaim: (path, wait) =>
        path === lock && ++claims > 1 ? null : claimCloneLock(path, wait),
    }
    // With --trust, as the first run: an untrusted target is left before the run takes its
    // clone, and its kept worktrees with it.
    const left = await runWith(
      busy,
      {},
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--trust',
      '--discard-kept',
      '--json',
    )
    expect(left.code).toBe(EXIT.ok)
    expect(left.err).toContain(
      `the kept worktree ${kept} is left in place, because another run holds its clone (${lock}); run with --discard-kept again to remove it`,
    )
    expect(trees()).toContain(kept)
    expect(existsSync(kept!)).toBe(true)

    const gone = await run(
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--trust',
      '--discard-kept',
      '--json',
    )
    expect(gone.code).toBe(EXIT.ok)
    expect(trees()).toEqual([clone])
    expect(existsSync(kept!)).toBe(false)
    expect(existsSync(lock)).toBe(false)
  })
})

describe('keeping a failed worktree in a clone', () => {
  test('happens under the clone’s lock, so a prune between the keep and the worktree added back finds the clone busy', async () => {
    const dir = join(scratch, 'clones')
    const clone = cloneOf(dir)
    writeFileSync(
      join(project, 'pr-update.local.yaml'),
      "pr_update:\n  verify: test\n  test_command: 'false'\n",
    )
    // A `mirror prune --all-clones --discard-kept` run at the worst moment: the failed PR's
    // worktree has been kept where it is, on its PR's branch, and the run's next worktree is not
    // added yet.
    const real = spawnRunner('git', { absolutePathOnly: true })
    let moved = false
    let pruned: ReturnType<typeof pruneMirror> | undefined
    const racing: CommandRunner = {
      binary: 'git',
      run: (argv, opts) => {
        const at = argv.indexOf('worktree')
        if (argv.some((a) => a.startsWith('pr-update/failed-'))) moved = true
        else if (at !== -1 && argv[at + 1] === 'add' && moved && pruned === undefined) {
          pruned = pruneMirror({ env, dir, allClones: true, discardKept: true })
        }
        return real.run(argv, opts)
      },
    }
    const r = await runWith(
      { ...noTerminal, git: racing },
      {},
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
      '--trust',
      '--keep-failed',
      '--json',
    )
    expect(pruned?.removed).toEqual([])
    expect(pruned?.skipped.map((e) => [e.kind, e.path, e.skip])).toEqual([['clone', clone, 'busy']])
    expect(JSON.parse(r.out).results).toMatchObject([
      { number: 7, status: 'failed', keptWorktree: expect.any(String) },
    ])
    expect(existsSync(clone)).toBe(true)
    expect(existsSync(JSON.parse(r.out).results[0].keptWorktree)).toBe(true)
  })
})

describe('mirror prune and a run worktree a run left in its clone', () => {
  test('a run that cannot take its clone’s lock back leaves its worktree; prune removes it under the lock once the run is gone', async () => {
    const dir = join(scratch, 'clones')
    const clone = cloneOf(dir)
    const lock = cloneLockPath(clone)
    // Another run takes the lock after this run's worktree is added.
    let claims = 0
    const busy: CliSeams = {
      ...noTerminal,
      mirrorClaim: (path, wait) =>
        path === lock && ++claims > 1 ? null : claimCloneLock(path, wait),
    }
    const r = await runWith(
      busy,
      {},
      'update',
      '--repo',
      'acme/api',
      '--mirror-dir',
      dir,
      '--apply',
    )
    expect(r.code).toBe(EXIT.ok)
    const trees = () =>
      worktreePaths(git(clone, 'worktree', 'list', '--porcelain')).filter((p) => p !== clone)
    const [left, ...more] = trees()
    expect(more).toEqual([])
    expect(r.err).toContain(
      `${left} is left, because another run holds its clone (${lock}); the next run in this clone, or \`pr-update mirror prune\`, removes it`,
    )

    // While the run that made it could still be alive, it stays.
    expect(pruneMirror({ env, dir }).removed).toEqual([])
    const order: string[] = []
    const report = pruneMirror({
      env,
      dir,
      // The run has ended.
      alive: () => false,
      claim: (path, wait) => {
        order.push(`claim ${path} ${wait} ${existsSync(left!)}`)
        return claimCloneLock(path, wait)
      },
    })
    expect(order).toEqual([`claim ${lock} 0 true`])
    expect(report.removed.map((e) => [e.kind, e.path])).toEqual([['worktree', left]])
    expect(trees()).toEqual([])
    expect(existsSync(left!)).toBe(false)
    expect(git(clone, 'for-each-ref', 'refs/heads/')).toBe('')
    expect(existsSync(lock)).toBe(false)
  })
})

describe('mirror prune review round 1', () => {
  const paths = () => prUpdatePaths(osdlcDirs({ env }))
  /** A managed clone of acme/old in `dir`, last used `daysAgo` days ago. */
  function oldClone(dir: string, daysAgo: number): string {
    markMirrorDir(dir)
    const path = join(dir, 'github.com', 'acme', 'old.git')
    mkdirSync(dirname(path), { recursive: true })
    git(scratch, 'clone', '-q', '--bare', remote, path)
    writeFileSync(join(path, CLONE_MARKER), '{"tool":"pr-update","repo":"github.com/acme/old"}\n')
    writeFileSync(
      join(path, CLONE_STAMP),
      `${new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString()}\n`,
    )
    return path
  }

  test.skipIf(process.platform === 'win32')(
    'under umask 002, the folders a run makes for its worktree and its kept worktree are 0755',
    async () => {
      writeFileSync(
        join(project, 'pr-update.local.yaml'),
        "pr_update:\n  verify: test\n  test_command: 'false'\n",
      )
      const old = process.umask(0o002)
      let r: Awaited<ReturnType<typeof run>>
      try {
        r = await run(
          'update',
          '--repo',
          'acme/api',
          '--mirror-dir',
          join(scratch, 'clones'),
          '--apply',
          '--trust',
          '--keep-failed',
          '--json',
        )
      } finally {
        process.umask(old)
      }
      expect(JSON.parse(r.out).results).toMatchObject([{ number: 7, status: 'failed' }])
      const { worktrees, kept } = paths()
      for (const dir of [
        worktrees,
        join(worktrees, 'github.com'),
        join(worktrees, 'github.com', 'acme'),
        join(worktrees, 'github.com', 'acme', 'api'),
        join(kept, 'github.com', 'acme', 'api'),
      ]) {
        expect([dir, statSync(dir).mode & 0o777]).toEqual([dir, 0o755])
      }
      // So the next prune finds nothing to refuse.
      const pruned = pruneMirror({ env, dir: join(scratch, 'clones') })
      expect(pruned.skipped.filter((e) => e.skip === 'folder')).toEqual([])
    },
  )

  test.skipIf(process.platform === 'win32')(
    'under umask 000, nothing git writes after the clone can be written by others',
    async () => {
      writeFileSync(
        join(project, 'pr-update.local.yaml'),
        "pr_update:\n  verify: test\n  test_command: 'false'\n",
      )
      const clones = join(scratch, 'clones')
      const old = process.umask(0)
      let r: Awaited<ReturnType<typeof run>>
      try {
        r = await run(
          'update',
          '--repo',
          'acme/api',
          '--mirror-dir',
          clones,
          '--apply',
          '--trust',
          '--keep-failed',
          '--json',
        )
      } finally {
        process.umask(old)
      }
      expect(JSON.parse(r.out).results, r.err).toMatchObject([{ number: 7, status: 'failed' }])
      const clone = cloneOf(clones)
      const record = join(paths().kept, 'github.com', 'acme', 'api', '7.json')
      const keptTree = (JSON.parse(readFileSync(record, 'utf8')) as { path: string }).path
      // The kept tree's admin folder in the clone, written by `git worktree add` after the clone.
      const [admin, ...others] = readdirSync(join(clone, 'worktrees'))
      expect(others).toEqual([])
      const written = [
        join(clone, 'worktrees', admin!, 'commondir'),
        join(clone, 'worktrees', admin!, 'gitdir'),
        join(clone, 'worktrees', admin!, 'HEAD'),
      ]
      for (const file of written) expect(existsSync(file), file).toBe(true)
      const writable: string[] = []
      const walk = (dir: string): void => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const path = join(dir, e.name)
          if (e.isSymbolicLink()) continue
          if ((statSync(path).mode & 0o022) !== 0) writable.push(path)
          if (e.isDirectory()) walk(path)
        }
      }
      walk(clone)
      walk(keptTree)
      expect(writable).toEqual([])
    },
  )

  test.skipIf(process.platform === 'win32')(
    'the end-of-run prune notes a run worktree it left for a folder anyone can write to',
    async () => {
      const { worktrees } = paths()
      const dead = join(worktrees, 'github.com', 'acme', 'web', '2147483646.1')
      mkdirSync(dead, { recursive: true, mode: 0o755 })
      chmodSync(join(worktrees, 'github.com'), 0o777)

      const r = await run(
        'update',
        '--repo',
        'acme/api',
        '--mirror-dir',
        join(scratch, 'clones'),
        '--apply',
      )

      expect(r.code).toBe(EXIT.ok)
      expect(r.err).toContain(
        `did not prune the run worktree ${dead}: ${join(worktrees, 'github.com')} can be written by anyone; run \`chmod -R go-w ${worktrees}\``,
      )
      expect(existsSync(dead)).toBe(true)
    },
  )

  test('an end-of-run prune that fails is noted, and the run still exits 0', async () => {
    const dir = join(scratch, 'clones')
    const broken = oldClone(dir, 400)
    rmSync(join(broken, 'HEAD'))

    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')

    expect(r.code).toBe(EXIT.ok)
    expect(r.err).toMatch(new RegExp(`could not prune ${literal(broken)}: `))
    expect(existsSync(broken)).toBe(true)
  })

  test('a run a signal stopped prunes nothing', async () => {
    const dir = join(scratch, 'clones')
    const old = oldClone(dir, 400)
    forwarded.signal = 'SIGTERM'

    const r = await run('update', '--repo', 'acme/api', '--mirror-dir', dir, '--apply')

    expect(r.code).toBe(128 + 15)
    expect(r.err).not.toContain('prune')
    expect(existsSync(old)).toBe(true)
  })

  test('survey holds a clone’s lock while it reads the clone, not only while it fetches', async () => {
    writeMachine('checkout: mirror\n')
    expect((await run('update', '--repo', 'acme/api', '--apply')).code).toBe(EXIT.ok)
    const clone = cloneOf(repos)
    const real = spawnRunner('git')
    const lockedAt: Record<string, boolean> = {}
    const watching: CommandRunner = {
      run: (argv, opts) => {
        if (
          opts?.cwd !== undefined &&
          realpathSync.native(opts.cwd) === realpathSync.native(clone)
        ) {
          lockedAt[argv.slice(0, 2).join(' ')] = existsSync(cloneLockPath(clone))
        }
        return real.run(argv, opts)
      },
    }

    const r = await runWith({ ...noTerminal, git: watching }, {}, 'survey', '--repo', 'acme/api')

    expect(r.code).toBe(EXIT.ok)
    expect(lockedAt).toMatchObject({ 'fetch --prune': true, 'worktree list': true })
    expect(Object.values(lockedAt).every(Boolean)).toBe(true)
    expect(existsSync(cloneLockPath(clone))).toBe(false)
  })

  test('after a clone is fetched, git maintenance runs in the foreground under its lock', async () => {
    writeMachine('checkout: mirror\n')
    expect((await run('update', '--repo', 'acme/api', '--apply')).code).toBe(EXIT.ok)
    const clone = cloneOf(repos)
    const real = spawnRunner('git')
    const calls: { argv: string[]; locked: boolean }[] = []
    const watching: CommandRunner = {
      run: (argv, opts) => {
        if (
          opts?.cwd !== undefined &&
          realpathSync.native(opts.cwd) === realpathSync.native(clone)
        ) {
          calls.push({ argv: [...argv], locked: existsSync(cloneLockPath(clone)) })
        }
        return real.run(argv, opts)
      },
    }

    const r = await runWith({ ...noTerminal, git: watching }, {}, 'survey', '--repo', 'acme/api')

    expect(r.code, r.err).toBe(EXIT.ok)
    const fetchAt = calls.findIndex((c) => c.argv.includes('fetch'))
    const maintainAt = calls.findIndex((c) => c.argv.includes('maintenance'))
    expect(fetchAt).toBeGreaterThanOrEqual(0)
    expect(maintainAt).toBeGreaterThan(fetchAt)
    expect(calls[maintainAt]).toEqual({
      argv: [
        '-c',
        'gc.auto=6700',
        '-c',
        'gc.autoDetach=false',
        '-c',
        'maintenance.autoDetach=false',
        'maintenance',
        'run',
        '--auto',
        '--quiet',
      ],
      locked: true,
    })
    // The clone's own config still keeps every other git from starting one in the background.
    expect(git(clone, 'config', '--get', 'maintenance.auto')).toBe('false')
    expect(git(clone, 'config', '--get', 'gc.auto')).toBe('0')
  })

  test('a survey that reads a busy clone without its lock, while a prune removes it, reports the target not measured', async () => {
    writeMachine('checkout: mirror\n')
    expect((await run('update', '--repo', 'acme/api', '--apply')).code).toBe(EXIT.ok)
    const clone = cloneOf(repos)
    const seams: CliSeams = {
      ...noTerminal,
      // A prune holds the lock, and removes the clone while the survey reads it.
      mirrorClaim: (path, wait) => {
        if (path !== cloneLockPath(clone)) return claimCloneLock(path, wait)
        rmSync(clone, { recursive: true, force: true })
        return null
      },
    }

    const r = await runWith(seams, {}, 'survey', '--repo', 'acme/api', '--json')

    expect(r.code).toBe(EXIT.ok)
    expect(r.err).toContain(
      `${clone} was removed (by a prune) while this run read it without its lock`,
    )
    const out = JSON.parse(r.out)
    expect(out.repos[0]).toMatchObject({ measurable: false, checkout: null, fetched: false })
    // The PR is listed, unmeasured: nothing read from the clone half gone.
    expect(out.prs).toMatchObject([{ number: 7, status: 'unknown', behind: null, baseOid: null }])
  })

  test('a survey whose clone a prune removed just before it took the lock reports the target not measured', async () => {
    writeMachine('checkout: mirror\n')
    expect((await run('update', '--repo', 'acme/api', '--apply')).code).toBe(EXIT.ok)
    const clone = cloneOf(repos)
    const seams: CliSeams = {
      ...noTerminal,
      // A prune removes the clone and lets go of the lock as this run asks for it.
      mirrorClaim: (path, wait) => {
        if (path === cloneLockPath(clone)) rmSync(clone, { recursive: true, force: true })
        return claimCloneLock(path, wait)
      },
    }

    const r = await runWith(seams, {}, 'survey', '--repo', 'acme/api', '--json')

    expect(r.code).toBe(EXIT.ok)
    expect(r.err).toContain(`${clone} was removed (by a prune) before this run took its lock`)
    const out = JSON.parse(r.out)
    expect(out.repos[0]).toMatchObject({ measurable: false, checkout: null, fetched: false })
    expect(existsSync(clone)).toBe(false)
    expect(existsSync(cloneLockPath(clone))).toBe(false)
  })

  describe('a clone removed while the run waits for its lock', () => {
    /** A clone of acme/api in `dir` that `locate` finds, and a claim that removes it first. */
    function removedOnClaim(dir: string): { clone: string; seams: CliSeams } {
      markMirrorDir(dir)
      const clone = cloneOf(dir)
      mkdirSync(dirname(clone), { recursive: true, mode: 0o755 })
      git(scratch, 'clone', '-q', '--bare', remote, clone)
      writeFileSync(
        join(clone, CLONE_MARKER),
        '{"tool":"pr-update","repo":"github.com/acme/api"}\n',
      )
      let removed = false
      return {
        clone,
        seams: {
          ...noTerminal,
          // As a prune would: it held the lock, removed the clone, and let go.
          mirrorClaim: (path, wait) => {
            if (!removed && path === cloneLockPath(clone)) {
              removed = true
              rmSync(clone, { recursive: true, force: true })
            }
            return claimCloneLock(path, wait)
          },
        },
      }
    }

    test('update --apply with consent makes it again under the lock it holds', async () => {
      const dir = join(scratch, 'clones')
      const { clone, seams } = removedOnClaim(dir)

      const r = await runWith(
        seams,
        {},
        'update',
        '--repo',
        'acme/api',
        '--mirror-dir',
        dir,
        '--apply',
        '--json',
      )

      expect(r.code).toBe(EXIT.ok)
      expect(r.err).toContain(
        `github.com/acme/api: ${clone} was removed (by a prune) before this run took its lock`,
      )
      expect(clonesMade()).toHaveLength(1)
      expect(JSON.parse(r.out).results).toMatchObject([{ number: 7, status: 'updated' }])
      expect(existsSync(join(clone, CLONE_MARKER))).toBe(true)
    })

    test('a rehearsal reports the target unserved, and does not throw', async () => {
      const dir = join(scratch, 'clones')
      const { clone, seams } = removedOnClaim(dir)

      const r = await runWith(
        seams,
        {},
        'update',
        '--repo',
        'acme/api',
        '--mirror-dir',
        dir,
        '--json',
      )

      expect(r.code).toBe(EXIT.ok)
      expect(r.err).toContain(
        `github.com/acme/api: ${clone} was removed (by \`pr-update mirror prune\`, say) before this run could use it`,
      )
      expect(clonesMade()).toEqual([])
      expect(existsSync(clone)).toBe(false)
      expect(existsSync(cloneLockPath(clone))).toBe(false)
    })
  })
})
