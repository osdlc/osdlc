/**
 * The managed clone's parts on their own: where clones go and who consents, the directory
 * check, the clone steps with git and gh as seams, the lock, and the machine-file write race.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  chmodSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { delimiter, dirname, join, resolve } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { osdlcDirs } from '@osdlc/ecosystem'
import { claimLock, LockTimeoutError, releaseLock } from '@osdlc/file-lock'
import { makeGitFixture } from '@osdlc/typed-git/testing'

import { machineConfigSchema, machineFile, prUpdatePaths } from '../src/machine.ts'
import {
  CLONE_MARKER,
  CLONE_STAMP,
  CloneError,
  MIRROR_MARKER,
  checkClone,
  MACHINE_LOCK_STALE_MS,
  MirrorDirError,
  checkMirrorDir,
  claimCloneLock,
  clonePath,
  cloneLockPath,
  credentialHelper,
  makeClone,
  managedClones,
  markMirrorDir,
  mirrorSetting,
  treeOwnerProblem,
  writeMirrorAnswer,
} from '../src/mirror.ts'
import { lstatOrNull, ownedByMe, placeProblem } from '../src/folders.ts'
import { canDenyAccess, isolatedEnv, literal, ownedAllBut } from './support.ts'

const run = promisify(execFile)
const CHILD = join(import.meta.dirname, 'write-answer.child.ts')

let scratch: string
let source: string

beforeEach(() => {
  scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'pr-update-mirror-')))
  const work = makeGitFixture({ dir: join(scratch, 'work') })
  work.commit('base', { 'a.txt': 'a' })
  work.git.rawChecked(['branch', 'topic'])
  source = join(scratch, 'source.git')
  spawnRunner('git').run(['clone', '-q', '--bare', work.dir, source], { cwd: scratch })
})
afterEach(() => rmSync(scratch, { recursive: true, force: true }))

const machine = (raw: Record<string, unknown> = {}) => machineConfigSchema.parse(raw)

describe('mirrorSetting', () => {
  // Absolute on this platform: on Windows `/osdlc` has no drive, and tiered-dirs refuses it.
  const home = resolve('/home/me')
  const env = { OSDLC_ROOT: resolve('/osdlc'), HOME: home, USERPROFILE: home }

  test('with nothing set there is no consent, and clones go to repos/ in the cache directory', () => {
    // OSDLC_ROOT and the home variables move the directory; they are not consent.
    expect(mirrorSetting({ env, machine: machine(), home })).toEqual({
      consent: null,
      dir: prUpdatePaths(osdlcDirs({ env, home })).repos,
      from: 'default',
    })
  })

  test('the machine file gives consent and the directory, ~/ expanded', () => {
    expect(
      mirrorSetting({ env, machine: machine({ checkout: 'mirror', mirror_dir: '~/c' }), home }),
    ).toEqual({ consent: 'mirror', dir: join(home, 'c'), from: 'machine' })
  })

  test('PR_UPDATE_MIRROR_DIR beats mirror_dir and checkout: local', () => {
    const local = machine({ checkout: 'local', mirror_dir: resolve('/m') })
    expect(
      mirrorSetting({ env: { ...env, PR_UPDATE_MIRROR_DIR: resolve('/e') }, machine: local, home }),
    ).toEqual({ consent: 'mirror', dir: resolve('/e'), from: 'env' })
  })

  test('--mirror-dir beats the variable, mirror_dir and checkout: local', () => {
    const local = machine({ checkout: 'local', mirror_dir: resolve('/m') })
    expect(
      mirrorSetting({
        flag: resolve('/f'),
        env: { ...env, PR_UPDATE_MIRROR_DIR: resolve('/e') },
        machine: local,
        home,
      }),
    ).toEqual({ consent: 'mirror', dir: resolve('/f'), from: 'flag' })
  })

  test('an empty PR_UPDATE_MIRROR_DIR is unset; a relative one is refused', () => {
    expect(
      mirrorSetting({ env: { ...env, PR_UPDATE_MIRROR_DIR: ' ' }, machine: machine(), home })
        .consent,
    ).toBeNull()
    expect(() =>
      mirrorSetting({ env: { ...env, PR_UPDATE_MIRROR_DIR: 'rel' }, machine: machine(), home }),
    ).toThrow(MirrorDirError)
  })
})

describe('checkMirrorDir and markMirrorDir', () => {
  test('a missing, an empty and a marked directory pass; marking twice is fine', () => {
    const dir = join(scratch, 'clones')
    checkMirrorDir(dir)
    mkdirSync(dir)
    checkMirrorDir(dir)
    markMirrorDir(dir)
    markMirrorDir(dir)
    writeFileSync(join(dir, 'other'), '')
    checkMirrorDir(dir)
    expect(readdirSync(dir).sort()).toEqual([MIRROR_MARKER, 'other'])
  })

  test('a file, one under a file, a directory with others’ files, and one inside a git checkout are refused', () => {
    writeFileSync(join(scratch, 'file'), '')
    expect(() => checkMirrorDir(join(scratch, 'file'))).toThrow('is not a directory')
    expect(() => checkMirrorDir(join(scratch, 'file', 'a', 'clones'))).toThrow(
      `cannot be made: ${join(scratch, 'file')} is not a directory`,
    )
    mkdirSync(join(scratch, 'full'))
    writeFileSync(join(scratch, 'full', 'x'), '')
    expect(() => checkMirrorDir(join(scratch, 'full'))).toThrow('did not put there')
    expect(() => checkMirrorDir(join(scratch, 'work', 'deep', 'clones'))).toThrow(
      'is inside a git repository',
    )
    expect(() => checkMirrorDir(join(source, 'clones'))).toThrow('is inside a git repository')
    expect(existsSync(join(scratch, 'work', 'deep'))).toBe(false)
  })
})

/** Where the fake gh says its binary is: the credential helper names it. */
const GH_BINARY = resolve('/opt/fake/gh')
const GH_HELPER = `!${GH_BINARY.replaceAll('\\', '/')} auth git-credential`

/** A gh whose `repo clone` makes a bare clone of `source`. */
const gh: CommandRunner = {
  binary: GH_BINARY,
  run: (argv, opts) => {
    if (argv[0] !== 'repo' || argv[1] !== 'clone') return { exitCode: 1, stdout: '', stderr: '?' }
    return spawnRunner('git').run(['clone', '-q', '--bare', source, argv[3]!], opts)
  },
}

/** git that fails any call whose argv holds `word`, and otherwise runs with `env` added. */
function gitFailing(word: string | null, env: Record<string, string> = {}): CommandRunner {
  const real = spawnRunner('git')
  return {
    run: (argv, opts) =>
      word !== null && (argv[0] === word || argv.some((a) => a.startsWith(word)))
        ? { exitCode: 1, stdout: '', stderr: `fatal: no ${word} today` }
        : real.run(argv, { ...opts, env: { ...env, ...opts?.env } }),
  }
}

const req = { host: 'github.com', owner: 'acme', name: 'api', ghHost: 'github.com' }

describe('with GIT_DIR set to another repository, as a git hook sets it', () => {
  /** A checkout that is not the clone's, and everything git keeps in it. */
  function other() {
    const fx = makeGitFixture({ dir: join(scratch, 'other') })
    fx.commit('other', { 'o.txt': 'o' })
    const state = () =>
      [
        spawnRunner('git').run(['for-each-ref'], { cwd: fx.dir }).stdout,
        readFileSync(join(fx.dir, '.git', 'config'), 'utf8'),
      ].join('\n')
    return { dir: fx.dir, state }
  }

  test("makeClone's gh repo clone and git calls make the clone, and leave that repository alone", () => {
    const hook = other()
    const before = hook.state()
    const final = clonePath(join(scratch, 'clones'), req)
    mkdirSync(dirname(final), { recursive: true })
    vi.stubEnv('GIT_DIR', join(hook.dir, '.git'))
    try {
      makeClone(final, req, { gh })
    } finally {
      vi.unstubAllEnvs()
    }
    const refs = spawnRunner('git').run(['for-each-ref', '--format=%(refname)'], { cwd: final })
    expect(refs.stdout).toContain('refs/remotes/origin/topic')
    expect(existsSync(join(final, CLONE_MARKER))).toBe(true)
    expect(hook.state()).toBe(before)
  })

  test('checkMirrorDir does not read a directory outside every checkout as inside one', () => {
    const hook = other()
    vi.stubEnv('GIT_DIR', join(hook.dir, '.git'))
    try {
      expect(() => checkMirrorDir(join(scratch, 'clones'))).not.toThrow()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('makeClone', () => {
  test("writes the credential helper in the clone's own config only: global and system config are untouched", () => {
    const global = join(scratch, 'global.gitconfig')
    const system = join(scratch, 'system.gitconfig')
    writeFileSync(global, '[user]\n\tname = Someone\n')
    writeFileSync(system, '[core]\n\tautocrlf = false\n')
    const isolation = {
      GIT_CONFIG_GLOBAL: global,
      GIT_CONFIG_SYSTEM: system,
      GIT_CONFIG_NOSYSTEM: '0',
    }
    const final = clonePath(join(scratch, 'clones'), req)
    mkdirSync(dirname(final), { recursive: true })
    makeClone(final, req, { gh, git: gitFailing(null, isolation) })

    expect(readFileSync(global, 'utf8')).toBe('[user]\n\tname = Someone\n')
    expect(readFileSync(system, 'utf8')).toBe('[core]\n\tautocrlf = false\n')
    const own = spawnRunner('git').run(
      [
        'config',
        '--file',
        join(final, 'config'),
        '--get-all',
        'credential.https://github.com.helper',
      ],
      { cwd: scratch },
    )
    expect(own.stdout).toBe(`\n${GH_HELPER}\n`)
    // The helper is seen only in the clone.
    const outside = spawnRunner('git').run(
      ['config', '--get-all', 'credential.https://github.com.helper'],
      { cwd: scratch, env: isolation },
    )
    expect(outside.exitCode).toBe(1)
    expect(existsSync(join(final, CLONE_MARKER))).toBe(true)
    expect(existsSync(join(final, CLONE_STAMP))).toBe(true)
    const refs = spawnRunner('git').run(['for-each-ref', '--format=%(refname)'], { cwd: final })
    // No branch of its own: only origin/*, with origin/HEAD when this git writes one.
    expect(
      refs.stdout
        .trim()
        .split('\n')
        .filter((r) => r !== 'refs/remotes/origin/HEAD')
        .sort(),
    ).toEqual(['refs/remotes/origin/main', 'refs/remotes/origin/topic'])
  })

  test.each([
    ['credential.', 'set the credential helper'],
    ['core.longpaths', 'set core.longpaths'],
    ['fetch', 'fetch into origin/*'],
    ['update-ref', 'fetch into origin/*'],
  ])(
    'a step whose git call (%s) fails names the step and removes the temporary directory',
    (word, step) => {
      const final = clonePath(join(scratch, 'clones'), req)
      mkdirSync(dirname(final), { recursive: true })
      let thrown: unknown
      try {
        makeClone(final, req, { gh, git: gitFailing(word) })
      } catch (e) {
        thrown = e
      }
      expect(thrown).toBeInstanceOf(CloneError)
      expect((thrown as Error).message.startsWith(`${step}: `)).toBe(true)
      expect((thrown as Error).message).toContain(`fatal: no ${word} today`)
      expect(readdirSync(dirname(final))).toEqual([])
    },
  )

  test('a credential key keeps the port of a host that has one', () => {
    const ported = { ...req, ghHost: 'ghe.example:8443' }
    const final = clonePath(join(scratch, 'clones'), ported)
    mkdirSync(dirname(final), { recursive: true })
    makeClone(final, ported, { gh })
    const own = spawnRunner('git').run(
      [
        'config',
        '--file',
        join(final, 'config'),
        '--get-all',
        'credential.https://ghe.example:8443.helper',
      ],
      { cwd: scratch },
    )
    expect(own.stdout).toBe(`\n${GH_HELPER}\n`)
  })
})

describe('credentialHelper', () => {
  test('names gh by an absolute path found on the absolute PATH entries only, shell-quoted', () => {
    const bin = join(scratch, 'my bin')
    mkdirSync(bin)
    const name = process.platform === 'win32' ? 'gh.exe' : 'gh'
    writeFileSync(join(bin, name), '#!/bin/sh\n')
    chmodSync(join(bin, name), 0o755)
    // On Windows the lookup appends each `PATHEXT` extension as `PATHEXT` spells it, and finds
    // `gh.exe` as `gh.EXE`, since Windows file names compare in any case. `PATHEXT` is set here,
    // as a lookup with no `PATHEXT` in `env` reads the runner's.
    const found = process.platform === 'win32' ? join(bin, 'gh.EXE') : join(bin, name)
    const path = found.replaceAll('\\', '/')
    const env = { PATH: bin, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
    expect(credentialHelper({ binary: 'gh' }, env)).toBe(`!'${path}' auth git-credential`)
    // A relative entry is never searched: the one a push runs in could hold a `gh` a PR commits.
    // Both are planted where they resolve from, the folder the lookup runs in.
    const planted = join(scratch, 'planted')
    mkdirSync(planted)
    for (const dir of [scratch, planted]) {
      writeFileSync(join(dir, name), '#!/bin/sh\n')
      chmodSync(join(dir, name), 0o755)
    }
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(scratch)
    try {
      const relative = { PATH: `.${delimiter}planted`, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
      expect(credentialHelper({ binary: 'gh' }, relative)).toBeNull()
    } finally {
      cwd.mockRestore()
    }
  })

  test('makeClone sets no helper, with a note, when gh is not found on an absolute PATH entry', () => {
    const final = clonePath(join(scratch, 'clones'), req)
    mkdirSync(dirname(final), { recursive: true })
    const notes: string[] = []
    const missing = { binary: 'pr-update-no-such-gh', run: gh.run }
    makeClone(final, req, { gh: missing, notice: (l) => notes.push(l) })
    const own = spawnRunner('git').run(
      [
        'config',
        '--file',
        join(final, 'config'),
        '--get-all',
        'credential.https://github.com.helper',
      ],
      { cwd: scratch },
    )
    expect(own.stdout).toBe('')
    expect(notes).toEqual([
      `${final}: no credential helper set, since \`pr-update-no-such-gh\` is not on an absolute PATH entry; fetches and pushes there use your git config's helper`,
    ])
  })
})

describe('lstatOrNull', () => {
  test('null for a missing path and for one through a file; any other error is thrown', () => {
    expect(lstatOrNull(join(scratch, 'missing'))).toBeNull()
    writeFileSync(join(scratch, 'file'), '')
    expect(lstatOrNull(join(scratch, 'file', 'below'))).toBeNull()
    expect(lstatOrNull(join(scratch, 'file'))?.isFile()).toBe(true)
  })

  test.runIf(canDenyAccess)(
    'a path under a folder that cannot be searched is not taken for a missing one',
    () => {
      const shut = join(scratch, 'shut')
      mkdirSync(shut)
      writeFileSync(join(shut, 'inside'), '')
      chmodSync(shut, 0o600)
      try {
        expect(() => lstatOrNull(join(shut, 'inside'))).toThrow(/EACCES/)
      } finally {
        chmodSync(shut, 0o700)
      }
    },
  )
})

describe('placeProblem', () => {
  test.runIf(canDenyAccess)(
    'a folder between that cannot be read throws, as reading it would, and is not a refusal',
    () => {
      const root = join(scratch, 'root')
      const shut = join(root, 'a', 'shut')
      mkdirSync(join(shut, 'below'), { recursive: true, mode: 0o755 })
      chmodSync(shut, 0o600)
      try {
        expect(() => placeProblem(root, join(shut, 'below', 'tree'), ownedByMe, {})).toThrow(
          /EACCES/,
        )
      } finally {
        chmodSync(shut, 0o755)
      }
    },
  )
})

describe('claimCloneLock', () => {
  test('a lock another live run holds is not taken, after waiting; a dead holder’s is', () => {
    const lock = join(scratch, 'api.git.lock')
    const live = claimLock(lock, { holder: { pid: process.pid } }, { isStale: () => false })
    expect(live.ok).toBe(true)
    const started = Date.now()
    expect(claimCloneLock(lock, 300)).toBeNull()
    expect(Date.now() - started).toBeGreaterThanOrEqual(280)
    releaseLock(lock, (live as { token: string }).token)

    // A pid no process has: the holder is gone.
    claimLock(lock, { holder: { pid: 2 ** 22 + 7 } }, { isStale: () => false })
    const token = claimCloneLock(lock, 0)
    expect(token).not.toBeNull()
    releaseLock(lock, token!)
  })
})

describe('managedClones: the locks update holds', () => {
  const repos = () => join(scratch, 'repos')
  /** A clone of acme/<name> that pr-update made, as a target the survey found. */
  const existing = (name: string) => {
    const clone = clonePath(repos(), { host: 'github.com', owner: 'acme', name })
    mkdirSync(clone, { recursive: true })
    writeFileSync(join(clone, CLONE_MARKER), '{}\n')
    return {
      repo: `acme/${name}`,
      host: 'github.com',
      path: clone,
      source: 'clone' as const,
      remote: 'origin',
      found: null,
      github: true,
    }
  }
  const gh: CommandRunner = {
    run: () => {
      throw new Error('gh is not called for a clone that exists')
    },
  }
  const run = (extra: Partial<Parameters<typeof managedClones>[0]> = {}) =>
    managedClones({
      env: isolatedEnv(scratch),
      cwd: scratch,
      apply: true,
      gh,
      notice: () => {},
      ask: { canPrompt: () => false, choose: () => 0, text: () => '' },
      waitMs: 0,
      ...extra,
    })

  test('provide holds it, release lets go, removing takes it again around the removal, close lets go', () => {
    const target = existing('api')
    const clone = target.path
    const lock = cloneLockPath(clone)
    const clones = run()
    expect(clones.provide([target], { apply: true })).toEqual([target])
    expect(existsSync(lock)).toBe(true)
    expect(existsSync(join(clone, CLONE_STAMP))).toBe(true)
    clones.release(clone)
    expect(existsSync(lock)).toBe(false)
    let during: boolean | undefined
    const removed = clones.removing(clone, { path: join(scratch, 'wt'), kind: 'run' }, () => {
      during = existsSync(lock)
    })
    expect(removed).toBe(true)
    expect(during).toBe(true)
    expect(existsSync(lock)).toBe(false)
    // A clone whose group never reached `worktree add` is let go at the end of the run.
    clones.provide([target], { apply: true })
    expect(existsSync(lock)).toBe(true)
    clones.close()
    expect(existsSync(lock)).toBe(false)
  })

  test('locks are taken in sorted path order, whatever order the targets come in', () => {
    const api = existing('api')
    const web = existing('web')
    for (const order of [
      [web, api],
      [api, web],
    ]) {
      const claimed: string[] = []
      const clones = run({
        claim: (path, wait) => {
          claimed.push(path)
          return claimCloneLock(path, wait)
        },
      })
      clones.provide(order, { apply: true })
      expect(claimed).toEqual([cloneLockPath(api.path), cloneLockPath(web.path)])
      clones.close()
    }
  })

  test('given the same clones in opposite orders, neither run is kept busy by the other’s idle one', () => {
    const api = existing('api')
    const web = existing('web')
    // Run one updates api and has nothing to do in web; run two the other way round.
    const one = run()
    expect(one.provide([api, web], { apply: true }).every((t) => t.unserved === undefined)).toBe(
      true,
    )
    one.release(web.path) // idle: let go as soon as update knows
    one.release(api.path) // its worktree is added
    // While run one works in api, run two takes both.
    const two = run()
    const served = two.provide([web, api], { apply: true })
    expect(served.map((t) => t.unserved)).toEqual([undefined, undefined])
    two.close()
    one.close()
  })

  test('a rehearsal holds the lock too, without waiting: a busy clone is skipped as mirror busy', () => {
    const api = existing('api')
    const lock = cloneLockPath(api.path)
    const other = claimLock(lock, { holder: { pid: process.pid } }, { isStale: () => false })
    expect(other.ok).toBe(true)
    const waits: number[] = []
    const notes: string[] = []
    const clones = run({
      waitMs: 60_000,
      notice: (line) => notes.push(line),
      claim: (path, wait) => {
        waits.push(wait)
        return claimCloneLock(path, wait)
      },
    })
    const [busy] = clones.provide([api], { apply: false })
    expect(waits).toEqual([0])
    expect(busy).toMatchObject({
      path: null,
      source: null,
      unserved: expect.stringMatching(/^mirror busy: /),
    })
    expect(notes).toEqual([`github.com/acme/api: mirror busy: another pr-update run holds ${lock}`])
    releaseLock(lock, (other as { token: string }).token)

    // Free, it is held through the rehearsal's worktree add, and taken again, without waiting,
    // to remove it.
    const [held] = clones.provide([api], { apply: false })
    expect(held).toEqual(api)
    expect(existsSync(lock)).toBe(true)
    clones.release(api.path)
    expect(clones.removing(api.path, { path: join(scratch, 'wt'), kind: 'run' }, () => {})).toBe(
      true,
    )
    expect(waits).toEqual([0, 0, 0])
    expect(existsSync(lock)).toBe(false)
  })
})

describe('managedClones: taking a lock back to remove a worktree', () => {
  const repos = () => join(scratch, 'repos')
  const existing = (name: string) => {
    const clone = clonePath(repos(), { host: 'github.com', owner: 'acme', name })
    mkdirSync(clone, { recursive: true, mode: 0o755 })
    writeFileSync(join(clone, CLONE_MARKER), '{}\n')
    return {
      repo: `acme/${name}`,
      host: 'github.com',
      path: clone,
      source: 'clone' as const,
      remote: 'origin',
      found: null,
      github: true,
    }
  }
  const setup = (waitMs: number) => {
    const waits: number[] = []
    const notes: string[] = []
    const clones = managedClones({
      env: isolatedEnv(scratch),
      cwd: scratch,
      apply: true,
      gh: { run: () => ({ exitCode: 1, stdout: '', stderr: 'no gh here' }) } as CommandRunner,
      notice: (line) => notes.push(line),
      ask: { canPrompt: () => false, choose: () => 0, text: () => '' },
      waitMs,
      claim: (path, wait) => {
        waits.push(wait)
        return claimCloneLock(path, wait)
      },
    })
    return { clones, waits, notes }
  }
  /** Another run takes `clone`'s lock; the token releases it. */
  const otherRun = (clone: string): string => {
    const got = claimLock(
      cloneLockPath(clone),
      { holder: { pid: process.pid } },
      { isStale: () => false },
    )
    expect(got.ok).toBe(true)
    return (got as { token: string }).token
  }

  test('holding another clone, a busy retake does not wait, and leaves the worktree with a note', () => {
    const api = existing('api')
    const web = existing('web')
    const { clones, waits, notes } = setup(60_000)
    clones.provide([api, web], { apply: true })
    clones.release(api.path) // api's worktree is added; web's turn has not come
    const token = otherRun(api.path)
    waits.length = 0
    let ran = false
    const worktree = join(scratch, 'worktrees', 'run')
    const started = Date.now()
    expect(clones.removing(api.path, { path: worktree, kind: 'run' }, () => (ran = true))).toBe(
      false,
    )
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(waits).toEqual([0])
    expect(ran).toBe(false)
    expect(notes).toEqual([
      `${worktree} is left, because another run holds its clone (${cloneLockPath(api.path)}); the next run in this clone, or \`pr-update mirror prune\`, removes it`,
    ])
    releaseLock(cloneLockPath(api.path), token)
    clones.close()
  })

  test('keeping a failed worktree takes the lock back; when it is busy nothing is kept, with a note', () => {
    const api = existing('api')
    const { clones, waits, notes } = setup(300)
    clones.provide([api], { apply: true })
    clones.release(api.path)
    const worktree = join(scratch, 'worktrees', 'run')
    // Free: the keep runs holding the lock, which is let go after.
    let heldDuring = false
    expect(
      clones.keeping(api.path, worktree, () => (heldDuring = existsSync(cloneLockPath(api.path)))),
    ).toBe(true)
    expect(heldDuring).toBe(true)
    expect(existsSync(cloneLockPath(api.path))).toBe(false)
    // Busy: it waits, as `removing` does, then gives up without running the keep.
    const token = otherRun(api.path)
    waits.length = 0
    let ran = false
    expect(clones.keeping(api.path, worktree, () => (ran = true))).toBe(false)
    expect(waits).toEqual([300])
    expect(ran).toBe(false)
    expect(notes).toEqual([
      `${worktree} is not kept, because another run holds its clone (${cloneLockPath(api.path)}); the run goes on in it`,
    ])
    releaseLock(cloneLockPath(api.path), token)
    clones.close()
  })

  test('holding no other clone, a retake waits; when the wait times out the worktree is left too', () => {
    const api = existing('api')
    const { clones, waits, notes } = setup(300)
    clones.provide([api], { apply: true })
    clones.release(api.path)
    const token = otherRun(api.path)
    waits.length = 0
    let ran = false
    const started = Date.now()
    expect(
      clones.removing(api.path, { path: join(scratch, 'wt'), kind: 'run' }, () => (ran = true)),
    ).toBe(false)
    expect(Date.now() - started).toBeGreaterThanOrEqual(280)
    expect(waits).toEqual([300])
    expect(ran).toBe(false)
    expect(notes[0]).toContain(
      'the next run in this clone, or `pr-update mirror prune`, removes it',
    )
    releaseLock(cloneLockPath(api.path), token)

    // Free again, it is taken back, the removal runs, and it is let go.
    expect(
      clones.removing(api.path, { path: join(scratch, 'wt'), kind: 'run' }, () => (ran = true)),
    ).toBe(true)
    expect(ran).toBe(true)
    expect(existsSync(cloneLockPath(api.path))).toBe(false)
  })

  test('a kept worktree left behind is named as kept, with --discard-kept as the way to remove it', () => {
    const api = existing('api')
    const { clones, notes } = setup(60_000)
    const token = otherRun(api.path)
    const kept = join(scratch, 'kept', 'github.com', 'acme', 'api', '7')
    let ran = false
    expect(clones.removing(api.path, { path: kept, kind: 'kept' }, () => (ran = true))).toBe(false)
    expect(ran).toBe(false)
    expect(notes).toEqual([
      `the kept worktree ${kept} is left in place, because another run holds its clone (${cloneLockPath(api.path)}); run with --discard-kept again to remove it`,
    ])
    releaseLock(cloneLockPath(api.path), token)
  })

  test('a lock the run still holds is used as it is, and kept', () => {
    const api = existing('api')
    const { clones, waits } = setup(60_000)
    clones.provide([api], { apply: true })
    waits.length = 0
    let during = false
    expect(
      clones.removing(
        api.path,
        { path: join(scratch, 'kept'), kind: 'kept' },
        () => (during = existsSync(cloneLockPath(api.path))),
      ),
    ).toBe(true)
    expect(during).toBe(true)
    expect(waits).toEqual([])
    // Still held, for the worktree add to come.
    expect(existsSync(cloneLockPath(api.path))).toBe(true)
    clones.close()
    expect(existsSync(cloneLockPath(api.path))).toBe(false)
  })
})

describe('the folders between the clone directory and a clone', () => {
  const root = () => join(scratch, 'repos')
  const made = () => {
    markMirrorDir(root())
    const clone = clonePath(root(), { host: 'github.com', owner: 'acme', name: 'api' })
    mkdirSync(clone, { recursive: true, mode: 0o755 })
    writeFileSync(join(clone, CLONE_MARKER), '{}\n')
    return clone
  }
  const posix = process.platform !== 'win32'
  const fix = (dir: string) =>
    `run \`chmod go-w ${dir}\`, or choose a clone directory on a filesystem with Unix permissions ` +
    '(--mirror-dir, PR_UPDATE_MIRROR_DIR or `pr-update mirror enable --mirror-dir`)'

  test.skipIf(!posix)(
    'a clone directory, host or owner folder others can write to is refused, naming the chmod',
    () => {
      const clone = made()
      const host = join(root(), 'github.com')
      const owner = join(host, 'acme')
      for (const dir of [root(), host, owner]) {
        chmodSync(dir, 0o777)
        expect(checkClone(root(), clone)).toEqual({
          foreign: `${dir} can be written by anyone, so ${clone} is not used; ${fix(dir)}`,
        })
        // Writable by its group, when the group is not the person's private one.
        chmodSync(dir, 0o775)
        const g = statSync(dir).gid
        const groupRefusal = {
          foreign: `${dir} can be written by its group, which is not a private group of yours, so ${clone} is not used; ${fix(dir)}`,
        }
        expect(
          checkClone(root(), clone, undefined, { platform: 'linux', uid: g, gid: g + 1 }),
        ).toEqual(groupRefusal)
        // Sticky or not, writable by anyone is refused.
        chmodSync(dir, 0o1777)
        expect(statSync(dir).mode & 0o1000).toBe(0o1000)
        expect(checkClone(root(), clone)).toEqual({
          foreign: `${dir} can be written by anyone, so ${clone} is not used; ${fix(dir)}`,
        })
        chmodSync(dir, 0o755)
      }
      expect(checkClone(root(), clone)).toBe('clone')
      // Before a clone is made too.
      chmodSync(owner, 0o777)
      const missing = join(owner, 'web.git')
      expect(checkClone(root(), missing)).toEqual({
        foreign: `${owner} can be written by anyone, so ${missing} is not used; ${fix(owner)}`,
      })
      chmodSync(owner, 0o755)
      chmodSync(root(), 0o777)
      expect(() => checkMirrorDir(root())).toThrow(
        `the clone directory ${root()} can be written by anyone; ${fix(root())}`,
      )
      chmodSync(root(), 0o755)
    },
  )

  test.skipIf(!posix)(
    'a group-writable folder is accepted only for a user private group, never on macOS',
    () => {
      const clone = made()
      const owner = join(root(), 'github.com', 'acme')
      chmodSync(owner, 0o775)
      const g = statSync(owner).gid
      const refused = expect.objectContaining({
        foreign: expect.stringContaining(
          `${owner} can be written by its group, which is not a private group of yours`,
        ),
      })
      // A user private group: the folder's group, the primary group and the uid are one number.
      expect(checkClone(root(), clone, undefined, { platform: 'linux', uid: g, gid: g })).toBe(
        'clone',
      )
      // macOS: every user's primary group is the shared `staff`, whatever its number.
      expect(checkClone(root(), clone, undefined, { platform: 'darwin', uid: g, gid: g })).toEqual(
        refused,
      )
      // A primary group shared with others (its number is not the uid).
      expect(
        checkClone(root(), clone, undefined, { platform: 'linux', uid: g + 1, gid: g }),
      ).toEqual(refused)
      // The folder's group is not the primary group.
      expect(
        checkClone(root(), clone, undefined, { platform: 'linux', uid: g + 1, gid: g + 1 }),
      ).toEqual(refused)
      // On Windows the mode says nothing: the access list does.
      const access = (grants: { sid: string; mask: number }[]) => () => ({
        me: 'S-1-5-21-1-2-3-1001',
        admin: false,
        owner: 'S-1-5-21-1-2-3-1001',
        grants,
      })
      expect(checkClone(root(), clone, undefined, { platform: 'win32', access: access([]) })).toBe(
        'clone',
      )
      expect(
        checkClone(root(), clone, undefined, {
          platform: 'win32',
          access: access([{ sid: 'S-1-5-32-545', mask: 0x1301bf }]),
        }),
      ).toEqual({
        foreign: expect.stringContaining(
          `${root()} can be written by Users, so ${clone} is not used`,
        ),
      })
      chmodSync(owner, 0o755)
    },
  )

  test.skipIf(!posix)('a clone others can write to, or whose config they can, is refused', () => {
    const clone = made()
    const config = join(clone, 'config')
    writeFileSync(config, '[core]\n\tbare = true\n')
    chmodSync(config, 0o644)
    expect(checkClone(root(), clone)).toBe('clone')
    chmodSync(clone, 0o777)
    expect(checkClone(root(), clone)).toEqual({
      foreign: `${clone} can be written by anyone, so ${clone} is not used; ${fix(clone)}`,
    })
    chmodSync(clone, 0o755)
    chmodSync(config, 0o666)
    expect(checkClone(root(), clone)).toEqual({
      foreign: `${config} can be written by anyone, so ${clone} is not used; ${fix(config)}`,
    })
    // A config that is a link could point at a file anyone can write.
    rmSync(config)
    const elsewhere = join(scratch, 'their.gitconfig')
    writeFileSync(elsewhere, '')
    symlinkSync(elsewhere, config)
    expect(checkClone(root(), clone)).toEqual({
      foreign: `${config} is a symbolic link, so ${clone} is not used`,
    })
  })

  test.skipIf(!posix)(
    'a clone made under umask 000 is writable by no one else, and passes the check',
    () => {
      const final = clonePath(root(), req)
      mkdirSync(dirname(final), { recursive: true, mode: 0o755 })
      const old = process.umask(0)
      try {
        makeClone(final, req, { gh })
      } finally {
        process.umask(old)
      }
      expect(checkClone(root(), final)).toBe('clone')
      const writable: string[] = []
      const walk = (dir: string): void => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const path = join(dir, e.name)
          if (e.isSymbolicLink()) continue
          if ((statSync(path).mode & 0o022) !== 0) writable.push(path)
          if (e.isDirectory()) walk(path)
        }
      }
      if ((statSync(final).mode & 0o022) !== 0) writable.push(final)
      walk(final)
      expect(writable).toEqual([])
    },
  )

  test.skipIf(!posix)(
    'gh clones into a staging folder only this user can reach, which is gone afterwards',
    () => {
      const final = clonePath(root(), req)
      mkdirSync(dirname(final), { recursive: true, mode: 0o755 })
      const seen: { into: string; mode: number }[] = []
      const recording: CommandRunner = {
        run: (argv, opts) => {
          const into = argv[3]!
          seen.push({ into, mode: statSync(dirname(into)).mode & 0o777 })
          return gh.run(argv, opts)
        },
      }
      const old = process.umask(0)
      try {
        makeClone(final, req, { gh: recording })
      } finally {
        process.umask(old)
      }
      expect(seen).toEqual([
        {
          into: expect.stringMatching(
            new RegExp(
              `^${literal(dirname(final))}/\\.tmp-api\\.git-${process.pid}-[A-Za-z0-9]{6}/api\\.git$`,
            ),
          ),
          mode: 0o700,
        },
      ])
      expect(existsSync(dirname(seen[0]!.into))).toBe(false)
      expect(checkClone(root(), final)).toBe('clone')
    },
  )

  test('the clone turns off background maintenance before its first fetch, which is given it too', () => {
    const final = clonePath(root(), req)
    mkdirSync(dirname(final), { recursive: true, mode: 0o755 })
    const calls: string[][] = []
    const real = spawnRunner('git')
    const git: CommandRunner = {
      run: (argv, opts) => {
        calls.push([...argv])
        return real.run(argv, opts)
      },
    }
    makeClone(final, req, { gh, git })
    const fetchAt = calls.findIndex((a) => a.includes('fetch'))
    // The two settings go on the fetch itself, before the verb, and the fetch prunes.
    expect(calls[fetchAt]!.slice(0, 5)).toEqual([
      '-c',
      'maintenance.auto=false',
      '-c',
      'gc.auto=0',
      'fetch',
    ])
    expect(calls[fetchAt]).toContain('--prune')
    expect(calls[fetchAt]!.at(-1)).toBe('origin')
    const setBefore = calls
      .slice(0, fetchAt)
      .filter((a) => a.includes('maintenance.auto') || a.includes('gc.auto'))
    expect(setBefore).toHaveLength(2)
    const config = (key: string) => real.run(['config', '--get', key], { cwd: final }).stdout.trim()
    expect([config('maintenance.auto'), config('gc.auto')]).toEqual(['false', '0'])
  })

  test('a host or owner folder another user owns, or that is a symbolic link, is refused', () => {
    const clone = made()
    const host = join(root(), 'github.com')
    const owner = join(host, 'acme')
    for (const theirs of [host, owner]) {
      expect(checkClone(root(), clone, ownedAllBut(theirs))).toEqual({
        foreign: `${theirs} belongs to another user, so ${clone} is not used`,
      })
    }
    // A host folder planted as a link to somewhere else.
    const elsewhere = join(scratch, 'elsewhere')
    mkdirSync(join(elsewhere, 'acme'), { recursive: true, mode: 0o755 })
    const gl = join(root(), 'gitlab.com')
    symlinkSync(elsewhere, gl, 'dir')
    const planted = join(gl, 'acme', 'api.git')
    expect(checkClone(root(), planted)).toEqual({
      foreign: `${gl} is a symbolic link, so ${planted} is not used`,
    })
  })

  test.skipIf(!posix)(
    'the folders pr-update makes pass its own check, even under a umask that would let the group write',
    () => {
      const old = process.umask(0o002)
      try {
        const clones = managedClones({
          env: isolatedEnv(scratch),
          cwd: scratch,
          flag: root(),
          apply: true,
          gh: { run: () => ({ exitCode: 1, stdout: '', stderr: 'offline' }) } as CommandRunner,
          notice: () => {},
          ask: { canPrompt: () => false, choose: () => 0, text: () => '' },
          waitMs: 0,
        })
        const [t] = clones.provide(
          [
            {
              repo: 'acme/api',
              host: 'github.com',
              path: null,
              source: null,
              remote: 'origin',
              found: null,
              github: true,
            },
          ],
          { apply: true },
        )
        // It got as far as gh, which is offline here: no folder was refused.
        expect(t?.unserved).toMatch(/^the clone failed at gh repo clone: offline/)
        for (const dir of [
          root(),
          join(root(), 'github.com'),
          join(root(), 'github.com', 'acme'),
        ]) {
          expect(statSync(dir).mode & 0o022).toBe(0)
        }
        clones.close()
      } finally {
        process.umask(old)
      }
    },
  )
})

describe('the folders above a clone are checked before any is made', () => {
  const root = () => join(scratch, 'repos')
  const posix = process.platform !== 'win32'
  const target = {
    repo: 'acme/api',
    host: 'github.com',
    path: null,
    source: null,
    remote: 'origin',
    found: null,
    github: true,
  } as const
  function provide(notes: string[]) {
    const clones = managedClones({
      env: isolatedEnv(scratch),
      cwd: scratch,
      flag: root(),
      apply: true,
      gh,
      notice: (line) => void notes.push(line),
      ask: { canPrompt: () => false, choose: () => 0, text: () => '' },
      waitMs: 0,
    })
    try {
      return clones.provide([target], { apply: true })[0]!
    } finally {
      clones.close()
    }
  }

  test('a host folder that is a symbolic link: nothing is made where it points', () => {
    markMirrorDir(root())
    const foreign = join(scratch, 'foreign')
    mkdirSync(foreign, { mode: 0o755 })
    symlinkSync(foreign, join(root(), 'github.com'), 'dir')
    const notes: string[] = []
    const t = provide(notes)
    expect(t.unserved).toBe(
      `${join(root(), 'github.com')} is a symbolic link, so ${clonePath(root(), req)} is not used`,
    )
    expect(readdirSync(foreign)).toEqual([])
    expect(notes.join('\n')).toContain('is a symbolic link')
  })

  test.skipIf(!posix)(
    'a host or owner folder that cannot be written skips the target, without a throw',
    () => {
      markMirrorDir(root())
      const host = join(root(), 'github.com')
      mkdirSync(host, { mode: 0o555 })
      try {
        const t = provide([])
        expect(t.unserved).toContain(`cannot make ${join(host, 'acme')}: EACCES`)
        expect(readdirSync(host)).toEqual([])
      } finally {
        chmodSync(host, 0o755)
      }
      // An owner folder that cannot be written: the lock cannot be made in it.
      const owner = join(host, 'acme')
      mkdirSync(owner, { mode: 0o555 })
      try {
        const t = provide([])
        expect(t.unserved).toContain(`cannot take ${clonePath(root(), req)}.lock: EACCES`)
      } finally {
        chmodSync(owner, 0o755)
      }
    },
  )
})

describe('treeOwnerProblem', () => {
  /** A checkout beside the clone directory `clones`, with a clone marker copied into its `.git`. */
  function setup() {
    const clones = join(scratch, 'clones')
    mkdirSync(clones, { mode: 0o755 })
    const proj = makeGitFixture({ dir: join(scratch, 'proj') }).dir
    const gitDir = join(realpathSync.native(proj), '.git')
    writeFileSync(join(gitDir, CLONE_MARKER), '{}\n')
    return { clones, gitDir }
  }

  test('a checkout outside the clone directory is refused, with no hint for a checkout’s .git', () => {
    const { clones, gitDir } = setup()
    expect(treeOwnerProblem(gitDir, { dir: clones, plain: true })).toEqual({
      reason: `${gitDir} is not a clone pr-update may change: ${gitDir} is not in the clone directory ${clones}, so it is not used`,
    })
  })

  test('a path spelled through `..` into the clone directory is refused before anything else', () => {
    const { clones, gitDir } = setup()
    // Three levels under the clone directory, as `<host>/<owner>/<name>.git` is.
    const spelled = `${clones}/../proj/.git`
    expect(resolve(spelled)).toBe(gitDir)
    expect(treeOwnerProblem(spelled, { dir: clones, plain: true })).toEqual({
      reason: `${spelled} is not used: it is not written as a plain path (${gitDir})`,
    })
  })

  test('a clone named as a clone, in another clone directory, is told how to name it', () => {
    const real = join(scratch, 'realclones')
    const clone = clonePath(real, { host: 'github.com', owner: 'acme', name: 'api' })
    mkdirSync(clone, { recursive: true })
    writeFileSync(join(clone, CLONE_MARKER), '{}\n')
    const other = join(scratch, 'other')
    expect(treeOwnerProblem(clone, { dir: other, plain: true })?.reason).toBe(
      `${clone} is not a clone pr-update may change: ${clone} is not in the clone directory ${other}, so it is not used; if pr-update made it in ${real}, name that directory with --mirror-dir, PR_UPDATE_MIRROR_DIR or the machine file's mirror_dir`,
    )
    // Through a link to the clone directory, or with a trailing slash, it is the same directory.
    symlinkSync(real, join(scratch, 'linkclones'), 'dir')
    expect(treeOwnerProblem(clone, { dir: join(scratch, 'linkclones'), plain: true })).toBeNull()
    expect(treeOwnerProblem(clone, { dir: `${real}/`, plain: true })).toBeNull()
  })

  test('with no clone directory a claim is refused; without a claim, plain decides', () => {
    const { gitDir } = setup()
    expect(treeOwnerProblem(gitDir, { dir: undefined, plain: false })?.reason).toBe(
      `${gitDir} claims to be a managed clone (it holds ${CLONE_MARKER}), and there is no clone directory to check it against`,
    )
    rmSync(join(gitDir, CLONE_MARKER))
    expect(treeOwnerProblem(gitDir, { dir: undefined, plain: true })).toBeNull()
    expect(
      treeOwnerProblem(gitDir, { dir: undefined, plain: true, owned: () => false })?.reason,
    ).toBe(`${gitDir} is not used: ${gitDir} belongs to another user`)
    expect(
      treeOwnerProblem(gitDir, { dir: undefined, plain: false, owned: () => false }),
    ).toBeNull()
  })
})

describe('a clone pr-update did not make, or that is not yours, is not used', () => {
  test('a symbolic link at the clone path, or a marker that is not a plain file, is foreign', () => {
    const root = join(scratch, 'repos')
    const real = clonePath(root, { host: 'github.com', owner: 'acme', name: 'real' })
    mkdirSync(real, { recursive: true })
    writeFileSync(join(real, CLONE_MARKER), '{}\n')
    expect(checkClone(root, real)).toBe('clone')
    const link = clonePath(root, { host: 'github.com', owner: 'acme', name: 'api' })
    symlinkSync(real, link, 'dir')
    expect(checkClone(root, link)).toEqual({
      foreign: `${link} is a symbolic link, so it is not used`,
    })

    const odd = clonePath(root, { host: 'github.com', owner: 'acme', name: 'odd' })
    mkdirSync(join(odd, CLONE_MARKER), { recursive: true })
    expect(checkClone(root, odd)).toEqual({
      foreign: `${join(odd, CLONE_MARKER)} is not a plain file, so ${odd} is not used`,
    })
    expect(checkClone(root, join(root, 'github.com', 'acme', 'none.git'))).toBe('missing')
  })

  test('a clone, a clone directory or a marker another user owns is refused', () => {
    const root = join(scratch, 'repos')
    markMirrorDir(root)
    const clone = clonePath(root, { host: 'github.com', owner: 'acme', name: 'api' })
    mkdirSync(clone, { recursive: true })
    writeFileSync(join(clone, CLONE_MARKER), '{}\n')
    for (const theirs of [root, clone, join(clone, CLONE_MARKER)]) {
      expect(checkClone(root, clone, ownedAllBut(theirs))).toEqual({
        foreign: `${theirs} belongs to another user, so ${clone} is not used`,
      })
    }
    const notMine = () => false
    expect(() => checkMirrorDir(root, undefined, notMine)).toThrow(
      `the clone directory ${root} belongs to another user`,
    )
    const marker = join(root, MIRROR_MARKER)
    expect(() => checkMirrorDir(root, undefined, ownedAllBut(marker))).toThrow(
      `${marker} belongs to another user, so ${root} is not used`,
    )
  })

  test('an owner that cannot be read is told as that, not as another user', () => {
    const root = join(scratch, 'repos')
    markMirrorDir(root)
    const clone = clonePath(root, { host: 'github.com', owner: 'acme', name: 'api' })
    mkdirSync(clone, { recursive: true })
    writeFileSync(join(clone, CLONE_MARKER), '{}\n')
    const marker = join(root, MIRROR_MARKER)
    const fails =
      (at: string) =>
      (_: unknown, path: string): boolean => {
        if (path === at) throw new Error(`the access list of ${path} cannot be read (blocked)`)
        return true
      }
    expect(checkClone(root, clone, fails(clone))).toEqual({
      foreign: `the access list of ${clone} cannot be read (blocked), so ${clone} is not used`,
      readError: new Error(`the access list of ${clone} cannot be read (blocked)`),
    })
    expect(() => checkMirrorDir(root, undefined, fails(marker))).toThrow(
      `the clone directory ${root} cannot be checked: the access list of ${marker} cannot be read (blocked)`,
    )
  })

  test('a marker of the clone directory that is a symbolic link is refused', () => {
    const root = join(scratch, 'repos')
    mkdirSync(root, { recursive: true })
    const elsewhere = join(scratch, 'elsewhere')
    writeFileSync(elsewhere, 'x\n')
    symlinkSync(elsewhere, join(root, MIRROR_MARKER))
    expect(() => checkMirrorDir(root)).toThrow(
      `${join(root, MIRROR_MARKER)} is not a plain file, so ${root} is not used`,
    )
  })
})

describe('writeMirrorAnswer', () => {
  const fileFor = () => machineFile({ env: isolatedEnv(join(scratch, 'env')) })

  test('keeps the comments and keys already there', () => {
    const file = fileFor()
    mkdirSync(dirname(file.path()), { recursive: true })
    writeFileSync(file.path(), '# my machine\nmirror_max_age_days: 5\n')
    expect(writeMirrorAnswer(file, { checkout: 'mirror', mirror_dir: '/c' })).toMatchObject({
      wrote: true,
      config: { checkout: 'mirror', mirror_dir: '/c', mirror_max_age_days: 5 },
    })
    expect(readFileSync(file.path(), 'utf8')).toBe(
      '# my machine\nmirror_max_age_days: 5\ncheckout: mirror\nmirror_dir: /c\n',
    )
  })

  test('with yield, a file that already holds a checkout is returned, and nothing is written', () => {
    const file = fileFor()
    mkdirSync(dirname(file.path()), { recursive: true })
    writeFileSync(file.path(), 'checkout: local\n')
    expect(writeMirrorAnswer(file, { checkout: 'mirror' }, { yield: true })).toMatchObject({
      wrote: false,
      config: { checkout: 'local' },
    })
    expect(readFileSync(file.path(), 'utf8')).toBe('checkout: local\n')
  })

  test('two processes answering over no file: the first answer wins, the other yields to it', async () => {
    const env = isolatedEnv(join(scratch, 'env'))
    const at = String(Date.now() + 1500)
    const child = (checkout: string) =>
      run(process.execPath, [CHILD, JSON.stringify(env), checkout, at], { timeout: 30_000 })
    const outs = await Promise.all([child('mirror'), child('local')])
    expect(outs.map((r) => r.stdout).sort()).toEqual(['wrote', 'yielded'])
    const winner = outs[0]!.stdout === 'wrote' ? 'mirror' : 'local'
    expect(readFileSync(machineFile({ env }).path(), 'utf8')).toBe(`checkout: ${winner}\n`)
  })

  test('the read and the write wait for a lock another live process holds', () => {
    const file = fileFor()
    mkdirSync(dirname(file.path()), { recursive: true })
    const lock = `${file.path()}.lock`
    // This process holds it, as another run would while it writes its answer.
    expect(claimLock(lock, { pid: process.pid }, { isStale: () => false }).ok).toBe(true)
    // Each look at the clock is a second later, so the 30 s wait ends at once.
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000))
    try {
      expect(() => writeMirrorAnswer(file, { checkout: 'mirror' }, { yield: true })).toThrow(
        LockTimeoutError,
      )
    } finally {
      vi.restoreAllMocks()
    }
    expect(existsSync(file.path())).toBe(false)
  })

  test('a lock past the bound is taken over, though its pid is alive', () => {
    const file = fileFor()
    mkdirSync(dirname(file.path()), { recursive: true })
    const lock = `${file.path()}.lock`
    // A killed writer's lock, whose pid a live process (this one) now has, past the bound.
    expect(claimLock(lock, { pid: process.pid }, { isStale: () => false }).ok).toBe(true)
    const past = new Date(Date.now() - MACHINE_LOCK_STALE_MS - 60_000)
    utimesSync(lock, past, past)
    expect(writeMirrorAnswer(file, { checkout: 'mirror' }).wrote).toBe(true)
    expect(existsSync(lock)).toBe(false)
  })

  test('with yield, a file with no checkout is written, its keys kept; without, a checkout is replaced', () => {
    const file = fileFor()
    mkdirSync(dirname(file.path()), { recursive: true })
    writeFileSync(file.path(), 'mirror_max_age_days: 3\n')
    expect(writeMirrorAnswer(file, { checkout: 'mirror' }, { yield: true })).toMatchObject({
      wrote: true,
      config: { checkout: 'mirror', mirror_max_age_days: 3 },
    })
    writeFileSync(file.path(), 'checkout: local\n')
    expect(writeMirrorAnswer(file, { checkout: 'mirror' })).toMatchObject({
      wrote: true,
      config: { checkout: 'mirror' },
    })
  })
})
